import { z } from 'zod';

/**
 * Transported product of a pipeline, coarsened to the two classes Omniscope
 * colors by. Real-world source data uses many synonyms ("crude", "petroleum
 * products", "natural gas", "LNG", …); {@link classifySubstance} folds them
 * into these two buckets.
 */
export type PipelineSubstance = 'oil' | 'gas';

/**
 * Lifecycle status of a pipeline. `unknown` is the fallback when the source
 * omits or uses an unrecognized status string.
 */
export type PipelineStatus = 'operating' | 'construction' | 'proposed' | 'idle' | 'unknown';

/** Hex color per substance — tuned for the dark globe basemap (warm oil / cool gas). */
export const SUBSTANCE_COLORS: Record<PipelineSubstance, string> = {
  oil: '#fb923c', // orange — crude oil / petroleum products
  gas: '#38bdf8', // sky blue — natural gas
};

/** Human label per substance for the legend / inspector. */
export const SUBSTANCE_LABELS: Record<PipelineSubstance, string> = {
  oil: 'Oil',
  gas: 'Gas',
};

/** Human label per lifecycle status for the inspector. */
export const STATUS_LABELS: Record<PipelineStatus, string> = {
  operating: 'Operating',
  construction: 'Under construction',
  proposed: 'Proposed',
  idle: 'Idle / inactive',
  unknown: 'Unknown',
};

/**
 * A single normalized oil/gas transmission pipeline (one source GeoJSON
 * feature). A pipeline may comprise several disjoint line segments (a
 * MultiLineString — e.g. the Druzhba network's northern and southern legs), all
 * grouped under one record so the layer renders and the inspector reports them
 * as a single pipeline.
 */
export interface Pipeline {
  /** Stable id — slugified name plus feature index (names are not guaranteed unique). */
  id: string;
  /** Human-readable pipeline name. */
  name: string;
  /** Operating company / consortium, or `null` when unknown. */
  operator: string | null;
  /** Coarse transported-product class used for polyline coloring. */
  substance: PipelineSubstance;
  /** Lifecycle status. */
  status: PipelineStatus;
  /** Reported route length in kilometres, or `null` when the source omits it. */
  lengthKm: number | null;
  /** Array of line segments; each segment is an array of `[longitude, latitude]` pairs. */
  coordinates: number[][][];
  /** Total number of coordinate vertices across all segments. */
  totalPoints: number;
}

// ─── Raw GeoJSON schema ───────────────────────────────────────────────────────

const geometrySchema = z.object({
  type: z.string(),
  // LineString → [[lon,lat], …]; MultiLineString → [[[lon,lat], …], …].
  // Validated loosely here, then narrowed in extractSegments().
  coordinates: z.unknown(),
});

const featureSchema = z.object({
  type: z.literal('Feature'),
  properties: z
    .object({
      name: z.string().nullable().optional(),
      operator: z.string().nullable().optional(),
      owner: z.string().nullable().optional(),
      substance: z.string().nullable().optional(),
      commodity: z.string().nullable().optional(),
      fuel: z.string().nullable().optional(),
      status: z.string().nullable().optional(),
      length_km: z.number().nullable().optional(),
      length: z.number().nullable().optional(),
    })
    .passthrough()
    .nullable(),
  geometry: geometrySchema.nullable(),
});

export const pipelinesResponseSchema = z.object({
  type: z.string(),
  features: z.array(featureSchema),
});

export type PipelinesResponse = z.infer<typeof pipelinesResponseSchema>;
type RawFeature = z.infer<typeof featureSchema>;

// ─── Classification ───────────────────────────────────────────────────────────

/**
 * Map a raw substance/commodity string to a {@link PipelineSubstance}.
 *
 * Oil-family keywords (crude, petroleum, products, NGL, condensate, diesel)
 * map to `'oil'`; everything else — including empty/unknown — falls back to
 * `'gas'`, since gas transmission lines dominate the global network and the
 * fallback keeps unlabeled segments visible rather than dropped.
 */
export function classifySubstance(raw: string | null | undefined): PipelineSubstance {
  const t = (raw ?? '').trim().toLowerCase();
  if (
    t.includes('oil') ||
    t.includes('crude') ||
    t.includes('petroleum') ||
    t.includes('product') ||
    t.includes('ngl') ||
    t.includes('condensate') ||
    t.includes('diesel') ||
    t.includes('liquid')
  ) {
    return 'oil';
  }
  return 'gas';
}

/**
 * Map a raw status string to a {@link PipelineStatus}.
 * Empty / unrecognized values become `'unknown'`.
 */
export function classifyStatus(raw: string | null | undefined): PipelineStatus {
  const t = (raw ?? '').trim().toLowerCase();
  if (t === '') return 'unknown';
  if (t.includes('operat') || t.includes('in service') || t.includes('active')) return 'operating';
  if (t.includes('construc')) return 'construction';
  if (t.includes('propos') || t.includes('plan') || t.includes('announc') || t.includes('pre-con')) {
    return 'proposed';
  }
  if (
    t.includes('idle') ||
    t.includes('mothball') ||
    t.includes('shelv') ||
    t.includes('cancel') ||
    t.includes('retir') ||
    t.includes('closed') ||
    t.includes('inactive')
  ) {
    return 'idle';
  }
  return 'unknown';
}

// ─── Coordinate extraction ─────────────────────────────────────────────────────

function isLonLat(pt: unknown): pt is [number, number] {
  return (
    Array.isArray(pt) &&
    pt.length >= 2 &&
    typeof pt[0] === 'number' &&
    typeof pt[1] === 'number' &&
    Number.isFinite(pt[0]) &&
    Number.isFinite(pt[1]) &&
    pt[0] >= -180 &&
    pt[0] <= 180 &&
    pt[1] >= -90 &&
    pt[1] <= 90
  );
}

/**
 * Normalize a GeoJSON geometry into an array of line segments.
 * Handles both LineString (single segment) and MultiLineString (many).
 * Invalid / out-of-range vertices are dropped; segments with fewer than two
 * valid vertices are omitted.
 */
export function extractSegments(geometry: RawFeature['geometry']): number[][][] {
  if (!geometry || !geometry.coordinates) return [];
  const coords = geometry.coordinates;

  if (geometry.type === 'LineString' && Array.isArray(coords)) {
    const seg = (coords as unknown[]).filter(isLonLat).map((p) => [p[0], p[1]]);
    return seg.length >= 2 ? [seg] : [];
  }

  if (geometry.type === 'MultiLineString' && Array.isArray(coords)) {
    const segments: number[][][] = [];
    for (const line of coords as unknown[]) {
      if (!Array.isArray(line)) continue;
      const seg = (line as unknown[]).filter(isLonLat).map((p) => [p[0], p[1]]);
      if (seg.length >= 2) segments.push(seg);
    }
    return segments;
  }

  return [];
}

// ─── Normalizer ─────────────────────────────────────────────────────────────

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'pipeline'
  );
}

/**
 * Parse and normalize a raw oil/gas pipelines GeoJSON FeatureCollection into
 * typed {@link Pipeline} records.
 *
 * One feature becomes one pipeline; its LineString/MultiLineString geometry is
 * grouped into one or more coordinate segments. Features whose geometry yields
 * no valid segment (fewer than two valid vertices) are dropped. Substance and
 * status strings are folded into the coarse enums via {@link classifySubstance}
 * / {@link classifyStatus}. Property keys are read tolerantly (`operator` or
 * `owner`; `substance`, `commodity` or `fuel`; `length_km` or `length`).
 *
 * @param json - Unknown JSON body (committed static dataset or remote source)
 * @returns Array of normalized {@link Pipeline} records
 * @throws {z.ZodError} If the FeatureCollection envelope is structurally invalid
 */
export function parsePipelinesResponse(json: unknown): Pipeline[] {
  const parsed = pipelinesResponseSchema.parse(json);
  const out: Pipeline[] = [];

  parsed.features.forEach((feature, i) => {
    const props = feature.properties ?? {};
    const segments = extractSegments(feature.geometry);
    if (segments.length === 0) return;

    const name = (props.name ?? '').trim() || `Pipeline ${i + 1}`;
    const operator = (props.operator ?? props.owner ?? '').trim() || null;
    const substance = classifySubstance(props.substance ?? props.commodity ?? props.fuel);
    const status = classifyStatus(props.status);
    const rawLength = props.length_km ?? props.length;
    const lengthKm =
      typeof rawLength === 'number' && Number.isFinite(rawLength) && rawLength > 0
        ? rawLength
        : null;
    const totalPoints = segments.reduce((sum, seg) => sum + seg.length, 0);

    out.push({
      id: `${slugify(name)}-${i}`,
      name,
      operator,
      substance,
      status,
      lengthKm,
      coordinates: segments,
      totalPoints,
    });
  });

  return out;
}
