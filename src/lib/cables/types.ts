/**
 * Submarine cable record used throughout Omniscope.
 * Derived from TeleGeography's submarine cable map GeoJSON.
 */
export interface Cable {
  /** Unique slug identifier (e.g. "2africa") */
  id: string;
  /** Human-readable name (e.g. "2Africa") */
  name: string;
  /** Hex color from TeleGeography (e.g. "#939597") */
  color: string;
  /** Array of line segments; each segment is an array of [longitude, latitude] pairs */
  coordinates: number[][][];
  /** Total number of coordinate points across all segments */
  totalPoints: number;
}

/**
 * Raw GeoJSON Feature from the TeleGeography cable-geo.json endpoint.
 * Geometry may be MultiLineString (array of line segments) or LineString (single line).
 */
export interface CableGeoFeature {
  type: 'Feature';
  properties: {
    id?: string | null;
    name?: string | null;
    color?: string | null;
    feature_id?: string | null;
    coordinates?: [number, number] | null;
    [key: string]: unknown;
  };
  geometry: {
    type: string;
    coordinates: number[][] | number[][][];
  };
}

/**
 * Raw GeoJSON FeatureCollection response from TeleGeography.
 */
export interface CableGeoResponse {
  type: string;
  name?: string;
  features: CableGeoFeature[];
  [key: string]: unknown;
}

/**
 * Extract coordinate segments from a GeoJSON geometry.
 * Normalizes both LineString and MultiLineString into an array of segments.
 */
function extractSegments(geometry: CableGeoFeature['geometry']): number[][][] {
  if (geometry.type === 'MultiLineString') {
    return geometry.coordinates as number[][][];
  }
  if (geometry.type === 'LineString') {
    return [geometry.coordinates as number[][]];
  }
  return [];
}

/**
 * Deduplicate and merge cable features by id.
 * The API returns multiple features per cable (one per segment);
 * this merges them into a single Cable record with all coordinate segments.
 *
 * Skips features with missing id/name or empty geometry gracefully.
 */
export function normalizeFeatures(features: CableGeoFeature[]): Cable[] {
  const cableMap = new Map<string, Cable>();
  let skipped = 0;

  for (const feature of features) {
    const props = feature.properties;
    if (!props) { skipped++; continue; }

    const id = props.id ?? props.feature_id?.split('-').slice(0, -1).join('-') ?? null;
    if (!id) { skipped++; continue; }

    const name = props.name ?? id;
    const color = props.color ?? '#939597';

    const geom = feature.geometry;
    if (!geom || !geom.coordinates) { skipped++; continue; }

    const segments = extractSegments(geom);
    if (segments.length === 0) { skipped++; continue; }

    const existing = cableMap.get(id);
    if (existing) {
      existing.coordinates.push(...segments);
      existing.totalPoints += segments.reduce((sum, seg) => sum + seg.length, 0);
    } else {
      const totalPoints = segments.reduce((sum, seg) => sum + seg.length, 0);
      cableMap.set(id, { id, name, color, coordinates: [...segments], totalPoints });
    }
  }

  if (skipped > 0 && import.meta.env.DEV) {
    console.warn(`[cables] skipped ${skipped} features with missing data`);
  }

  return Array.from(cableMap.values());
}
