import { z } from 'zod';

/**
 * Coarse tectonic boundary classification used for polyline coloring.
 *
 * The PB2002 *boundaries* dataset only fills `Type` for subduction zones; every
 * other segment carries an empty `Type` (it is the unclassified plate-boundary
 * network). We still model the full set of boundary kinds so the color map is
 * meaningful if a richer source is ever swapped in.
 */
export type BoundaryType = 'subduction' | 'ridge' | 'transform' | 'divergent' | 'other';

/** Hex color per boundary type — tuned for the dark globe basemap. */
export const BOUNDARY_COLORS: Record<BoundaryType, string> = {
  subduction: '#ef4444', // red — convergent / subduction zones
  ridge: '#22d3ee', // cyan — mid-ocean ridges
  transform: '#22c55e', // green — transform faults
  divergent: '#f59e0b', // amber — divergent / spreading
  other: '#38bdf8', // sky — unclassified boundary network
};

/** Human label per boundary type for the legend / inspector. */
export const BOUNDARY_LABELS: Record<BoundaryType, string> = {
  subduction: 'Subduction',
  ridge: 'Ridge',
  transform: 'Transform',
  divergent: 'Divergent',
  other: 'Boundary',
};

/**
 * A single normalized plate-boundary segment (one GeoJSON LineString).
 * Derived from the PB2002 (Bird, 2003) boundaries dataset.
 */
export interface TectonicBoundary {
  /** Stable id: `<Name>-<featureIndex>` (Name alone is not unique). */
  id: string;
  /** Plate-pair name (e.g. "AF-AN"). */
  name: string;
  /** First plate code (e.g. "AF"). */
  plateA: string;
  /** Second plate code (e.g. "AN"). */
  plateB: string;
  /** Coarse boundary classification used for coloring. */
  type: BoundaryType;
  /** Source citation string from the dataset. */
  source: string;
  /** Ordered [longitude, latitude] vertices of the boundary line. */
  coordinates: [number, number][];
}

// ─── Raw GeoJSON schema ───────────────────────────────────────────────────────

const geometrySchema = z.object({
  type: z.string(),
  // LineString → [[lon,lat], …]; MultiLineString → [[[lon,lat], …], …].
  // Validated loosely then narrowed in extractSegments().
  coordinates: z.unknown(),
});

const featureSchema = z.object({
  type: z.literal('Feature'),
  properties: z
    .object({
      Name: z.string().nullable().optional(),
      PlateA: z.string().nullable().optional(),
      PlateB: z.string().nullable().optional(),
      Type: z.string().nullable().optional(),
      Source: z.string().nullable().optional(),
    })
    .passthrough()
    .nullable(),
  geometry: geometrySchema.nullable(),
});

export const tectonicResponseSchema = z.object({
  type: z.string(),
  features: z.array(featureSchema),
});

export type TectonicResponse = z.infer<typeof tectonicResponseSchema>;
type RawFeature = z.infer<typeof featureSchema>;

// ─── Classification ───────────────────────────────────────────────────────────

/**
 * Map a raw PB2002 `Type` string to a {@link BoundaryType}.
 * Empty / unknown values become `'other'` (the unclassified boundary network).
 */
export function classifyBoundaryType(raw: string | null | undefined): BoundaryType {
  const t = (raw ?? '').trim().toLowerCase();
  if (t === '') return 'other';
  if (t.includes('subduction') || t.includes('trench') || t.includes('convergent')) return 'subduction';
  if (t.includes('transform')) return 'transform';
  if (t.includes('ridge') || t.includes('spread')) return 'ridge';
  if (t.includes('divergent') || t.includes('rift')) return 'divergent';
  return 'other';
}

// ─── Coordinate extraction ─────────────────────────────────────────────────────

function isLonLat(pt: unknown): pt is [number, number] {
  return (
    Array.isArray(pt) &&
    pt.length >= 2 &&
    typeof pt[0] === 'number' &&
    typeof pt[1] === 'number' &&
    Number.isFinite(pt[0]) &&
    Number.isFinite(pt[1])
  );
}

/**
 * Normalize a GeoJSON geometry into an array of line segments.
 * Handles both LineString (single segment) and MultiLineString (many).
 * Invalid vertices are dropped; empty segments are omitted.
 */
export function extractSegments(geometry: RawFeature['geometry']): [number, number][][] {
  if (!geometry || !geometry.coordinates) return [];
  const coords = geometry.coordinates;

  if (geometry.type === 'LineString' && Array.isArray(coords)) {
    const seg = (coords as unknown[]).filter(isLonLat).map((p) => [p[0], p[1]] as [number, number]);
    return seg.length >= 2 ? [seg] : [];
  }

  if (geometry.type === 'MultiLineString' && Array.isArray(coords)) {
    const segments: [number, number][][] = [];
    for (const line of coords as unknown[]) {
      if (!Array.isArray(line)) continue;
      const seg = (line as unknown[]).filter(isLonLat).map((p) => [p[0], p[1]] as [number, number]);
      if (seg.length >= 2) segments.push(seg);
    }
    return segments;
  }

  return [];
}

// ─── Normalizer ─────────────────────────────────────────────────────────────

/**
 * Parse and normalize a raw PB2002 boundaries GeoJSON FeatureCollection.
 *
 * Each LineString feature becomes one {@link TectonicBoundary}; MultiLineString
 * features are split into one boundary per segment. Features with fewer than two
 * valid vertices are dropped.
 *
 * @param json - Unknown JSON body from the tectonicplates GitHub raw endpoint
 * @returns Array of normalized boundary segments
 * @throws {z.ZodError} If the FeatureCollection envelope is structurally invalid
 */
export function parseTectonicResponse(json: unknown): TectonicBoundary[] {
  const parsed = tectonicResponseSchema.parse(json);
  const out: TectonicBoundary[] = [];

  parsed.features.forEach((feature, i) => {
    const props = feature.properties ?? {};
    const name = props.Name ?? `${props.PlateA ?? '?'}-${props.PlateB ?? '?'}`;
    const type = classifyBoundaryType(props.Type);
    const segments = extractSegments(feature.geometry);

    segments.forEach((coordinates, segIdx) => {
      out.push({
        id: `${name}-${i}${segIdx > 0 ? `-${segIdx}` : ''}`,
        name,
        plateA: props.PlateA ?? '',
        plateB: props.PlateB ?? '',
        type,
        source: props.Source ?? '',
        coordinates,
      });
    });
  });

  return out;
}
