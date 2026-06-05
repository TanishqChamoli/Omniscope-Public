import { z } from 'zod';

/**
 * NWS alert severity, per the Common Alerting Protocol (CAP) `severity` field.
 * Any unrecognized value normalizes to `'Unknown'`.
 */
export type NwsSeverity = 'Extreme' | 'Severe' | 'Moderate' | 'Minor' | 'Unknown';

/** Ordinal rank used for the min-severity filter (higher = more severe). */
export const SEVERITY_RANK: Record<NwsSeverity, number> = {
  Extreme: 4,
  Severe: 3,
  Moderate: 2,
  Minor: 1,
  Unknown: 0,
};

/** Display metadata (label + accent color) per severity level. */
export const SEVERITY_META: Record<NwsSeverity, { label: string; color: string }> = {
  Extreme: { label: 'Extreme', color: '#ef4444' },
  Severe: { label: 'Severe', color: '#fb923c' },
  Moderate: { label: 'Moderate', color: '#fbbf24' },
  Minor: { label: 'Minor', color: '#34d399' },
  Unknown: { label: 'Unknown', color: '#9ca3af' },
};

/** Severity levels ordered most → least severe (for filter UIs). */
export const SEVERITY_ORDER: readonly NwsSeverity[] = ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown'];

/**
 * Normalized NWS active-alert record.
 *
 * Geometry is flattened into `rings`: one flat `[lon, lat, lon, lat, …]` array
 * per polygon outer-ring (a MultiPolygon yields several). Zone-based alerts
 * have no geometry and therefore an empty `rings` array — the layer skips
 * those for polygon rendering.
 */
export interface NwsAlert {
  /** Stable alert id (CAP urn, e.g. "urn:oid:2.49.0.1.840.0.…"). */
  id: string;
  /** Human-readable affected-area description. */
  areaDesc: string;
  /** Event type (e.g. "Tornado Warning", "Heat Advisory"). */
  event: string;
  /** Normalized CAP severity. */
  severity: NwsSeverity;
  /** Short headline summary, if provided. */
  headline: string | null;
  /** Full alert description, if provided. */
  description: string | null;
  /** When the alert becomes effective. */
  effective: Date | null;
  /** When the alert expires. */
  expires: Date | null;
  /** CAP status (e.g. "Actual", "Test"). */
  status: string;
  /** CAP urgency (e.g. "Immediate", "Expected"). */
  urgency: string;
  /** CAP certainty (e.g. "Observed", "Likely"). */
  certainty: string;
  /** Outer rings as flat `[lon, lat, …]` arrays — empty for zone-only alerts. */
  rings: number[][];
}

// ─── Raw API schema ─────────────────────────────────────────────────────────

const geometrySchema = z
  .object({
    type: z.string(),
    coordinates: z.unknown(),
  })
  .nullable();

const propertiesSchema = z.object({
  id: z.string().nullable().optional(),
  areaDesc: z.string().nullable().optional(),
  event: z.string().nullable().optional(),
  severity: z.string().nullable().optional(),
  headline: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  effective: z.string().nullable().optional(),
  expires: z.string().nullable().optional(),
  status: z.string().nullable().optional(),
  urgency: z.string().nullable().optional(),
  certainty: z.string().nullable().optional(),
});

const featureSchema = z.object({
  id: z.string().nullable().optional(),
  geometry: geometrySchema,
  properties: propertiesSchema,
});

export const nwsResponseSchema = z.object({
  features: z.array(featureSchema),
});

export type NwsResponse = z.infer<typeof nwsResponseSchema>;
type RawFeature = z.infer<typeof featureSchema>;

// ─── Coordinate extraction ──────────────────────────────────────────────────

/** Flatten a GeoJSON linear ring into `[lon, lat, …]`, or null if degenerate. */
function flattenRing(ring: unknown): number[] | null {
  if (!Array.isArray(ring)) return null;
  const flat: number[] = [];
  for (const pt of ring) {
    if (
      Array.isArray(pt) &&
      typeof pt[0] === 'number' &&
      typeof pt[1] === 'number' &&
      Number.isFinite(pt[0]) &&
      Number.isFinite(pt[1])
    ) {
      flat.push(pt[0], pt[1]);
    }
  }
  // A polygon needs at least 3 distinct vertices (6 numbers).
  return flat.length >= 6 ? flat : null;
}

/**
 * Extract polygon outer-rings from a GeoJSON geometry node.
 *
 * Handles `Polygon` (single outer ring) and `MultiPolygon` (one outer ring per
 * sub-polygon). Inner rings (holes) are ignored — NWS alert polygons are
 * effectively always hole-free. Returns an empty array for null/Point/other
 * geometries.
 */
export function extractRings(geometry: RawFeature['geometry']): number[][] {
  if (!geometry) return [];
  const coords = geometry.coordinates;
  const rings: number[][] = [];

  if (geometry.type === 'Polygon' && Array.isArray(coords)) {
    const flat = flattenRing(coords[0]);
    if (flat) rings.push(flat);
  } else if (geometry.type === 'MultiPolygon' && Array.isArray(coords)) {
    for (const polygon of coords) {
      if (Array.isArray(polygon)) {
        const flat = flattenRing(polygon[0]);
        if (flat) rings.push(flat);
      }
    }
  }
  return rings;
}

// ─── Normalizer ─────────────────────────────────────────────────────────────

function normalizeSeverity(value: string | null | undefined): NwsSeverity {
  switch (value) {
    case 'Extreme':
    case 'Severe':
    case 'Moderate':
    case 'Minor':
      return value;
    default:
      return 'Unknown';
  }
}

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function normalizeFeature(feature: RawFeature): NwsAlert | null {
  const props = feature.properties;
  const id = props.id ?? feature.id;
  if (!id) return null;

  return {
    id,
    areaDesc: props.areaDesc ?? '',
    event: props.event ?? 'Alert',
    severity: normalizeSeverity(props.severity),
    headline: props.headline ?? null,
    description: props.description ?? null,
    effective: parseDate(props.effective),
    expires: parseDate(props.expires),
    status: props.status ?? '',
    urgency: props.urgency ?? '',
    certainty: props.certainty ?? '',
    rings: extractRings(feature.geometry),
  };
}

/**
 * Parse and normalize a raw NWS `/alerts/active` GeoJSON response.
 *
 * Validates the FeatureCollection envelope with Zod, then maps each feature
 * into the flattened {@link NwsAlert} shape. Alerts without a usable id are
 * dropped; zone-based alerts (null geometry) are retained with empty `rings`.
 *
 * @param json - Unknown JSON body from the NWS API
 * @returns Array of validated, normalized alerts
 * @throws {z.ZodError} If the response envelope is structurally invalid
 */
export function parseNwsResponse(json: unknown): NwsAlert[] {
  const parsed = nwsResponseSchema.parse(json);
  return parsed.features
    .map(normalizeFeature)
    .filter((a): a is NwsAlert => a !== null);
}

// ─── Pure filter ────────────────────────────────────────────────────────────

/**
 * Filter alerts to those at or above a minimum severity.
 *
 * `'all'` returns everything (including Minor/Unknown). Otherwise only alerts
 * whose severity rank is >= the threshold are kept. Pure (no store/Cesium
 * deps) so it is unit-testable and reusable by the layer and controls panel.
 *
 * @param alerts - All normalized alerts
 * @param minSeverity - Minimum severity to include, or `'all'`
 */
export function filterBySeverity(
  alerts: NwsAlert[],
  minSeverity: NwsSeverity | 'all',
): NwsAlert[] {
  if (minSeverity === 'all') return alerts;
  const min = SEVERITY_RANK[minSeverity];
  return alerts.filter((a) => SEVERITY_RANK[a.severity] >= min);
}
