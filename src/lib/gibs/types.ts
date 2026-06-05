/**
 * NASA GIBS (Global Imagery Browse Services) WMTS imagery overlay definitions.
 *
 * GIBS serves browser-direct, CORS-enabled, no-auth WMTS tiles in EPSG:3857
 * (Web Mercator / GoogleMapsCompatible) — drop-in for Cesium's
 * `WebMapTileServiceImageryProvider`. Each layer below was verified live against
 * the `best` endpoint (HTTP 200 on a sample tile).
 *
 * @see https://nasa-gibs.github.io/gibs-api-docs/access-basics/
 */

/** Stable identifiers for the user-selectable GIBS layers. */
export type GibsLayerId = 'viirs-truecolor' | 'black-marble' | 'snow-cover' | 'sea-ice';

/**
 * How a layer's `{Time}` dimension is resolved:
 * - `'daily-recent'` → most recent generally-available day (today − 2, UTC).
 * - `'fixed'`        → a pinned date (sensor archive / static product).
 */
export type GibsDateStrategy = 'daily-recent' | 'fixed';

/** Full configuration for one GIBS WMTS layer. */
export interface GibsLayerConfig {
  id: GibsLayerId;
  /** Human label for the layer picker. */
  label: string;
  /** Short description shown under the picker. */
  description: string;
  /** GIBS WMTS layer identifier (the `{Layer}` path segment). */
  layerName: string;
  /** WMTS TileMatrixSet id, e.g. `GoogleMapsCompatible_Level9`. */
  tileMatrixSet: string;
  /** Tile image extension. */
  format: 'jpg' | 'png';
  /** Max zoom level served (matches the `_LevelN` suffix of the matrix set). */
  maxLevel: number;
  dateStrategy: GibsDateStrategy;
  /** Pinned `YYYY-MM-DD` date — required when `dateStrategy === 'fixed'`. */
  fixedDate?: string;
}

/** GIBS WMTS REST endpoint base (EPSG:3857 / Web Mercator, `best` quality). */
export const GIBS_WMTS_BASE = 'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best';

/**
 * Verified GIBS layer catalog. Layer names + matrix sets confirmed against the
 * live capabilities document; sample tiles returned HTTP 200.
 */
export const GIBS_LAYERS: Record<GibsLayerId, GibsLayerConfig> = {
  'viirs-truecolor': {
    id: 'viirs-truecolor',
    label: 'VIIRS True Color',
    description: 'Daily near-real-time true-color (VIIRS SNPP CorrectedReflectance).',
    layerName: 'VIIRS_SNPP_CorrectedReflectance_TrueColor',
    tileMatrixSet: 'GoogleMapsCompatible_Level9',
    format: 'jpg',
    maxLevel: 9,
    dateStrategy: 'daily-recent',
  },
  'black-marble': {
    id: 'black-marble',
    label: 'Black Marble',
    description: 'Earth at night — VIIRS nighttime city lights (2016 composite).',
    layerName: 'VIIRS_Black_Marble',
    tileMatrixSet: 'GoogleMapsCompatible_Level8',
    format: 'png',
    maxLevel: 8,
    dateStrategy: 'fixed',
    fixedDate: '2016-01-01',
  },
  'snow-cover': {
    id: 'snow-cover',
    label: 'Snow Cover',
    description: 'Daily normalized-difference snow index (MODIS Terra NDSI).',
    layerName: 'MODIS_Terra_NDSI_Snow_Cover',
    tileMatrixSet: 'GoogleMapsCompatible_Level8',
    format: 'png',
    maxLevel: 8,
    dateStrategy: 'daily-recent',
  },
  'sea-ice': {
    id: 'sea-ice',
    label: 'Sea Ice',
    description: 'Sea-ice concentration (AMSR2 25 km, archived 2025-09-01).',
    layerName: 'AMSRU2_Sea_Ice_Concentration_25km',
    tileMatrixSet: 'GoogleMapsCompatible_Level6',
    format: 'png',
    maxLevel: 6,
    dateStrategy: 'fixed',
    fixedDate: '2025-09-01',
  },
};

/** Ordered list for the picker UI. */
export const GIBS_LAYER_ORDER: readonly GibsLayerId[] = [
  'viirs-truecolor',
  'black-marble',
  'snow-cover',
  'sea-ice',
];

/** Default selected layer when the GIBS overlay is first enabled. */
export const DEFAULT_GIBS_LAYER: GibsLayerId = 'viirs-truecolor';

/** Format a Date as a UTC `YYYY-MM-DD` string. */
export function formatGibsDate(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Resolve the `{Time}` value for a layer.
 *
 * `'daily-recent'` returns today − `recentOffsetDays` (default 2, UTC) because
 * near-real-time products lag ~1–2 days; `'fixed'` returns the pinned date.
 *
 * @param config           - The layer configuration
 * @param recentOffsetDays - Days to subtract for daily layers (default 2)
 * @param now              - Reference instant (defaults to `Date.now()`; injectable for tests)
 */
export function resolveGibsTime(
  config: GibsLayerConfig,
  recentOffsetDays = 2,
  now: number = Date.now(),
): string {
  if (config.dateStrategy === 'fixed') {
    return config.fixedDate ?? formatGibsDate(new Date(now));
  }
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() - recentOffsetDays);
  return formatGibsDate(d);
}

/**
 * Build the Cesium WMTS REST URL template for a GIBS layer. The layer name,
 * time, and matrix set are baked in; Cesium substitutes the remaining
 * `{TileMatrix}/{TileRow}/{TileCol}` placeholders per tile request.
 *
 * @param config - The layer configuration
 * @param time   - Optional explicit `{Time}` (defaults to {@link resolveGibsTime})
 * @returns A URL with `{TileMatrix}`, `{TileRow}`, `{TileCol}` placeholders intact
 */
export function buildGibsUrlTemplate(config: GibsLayerConfig, time?: string): string {
  const t = time ?? resolveGibsTime(config);
  return `${GIBS_WMTS_BASE}/${config.layerName}/default/${t}/${config.tileMatrixSet}/{TileMatrix}/{TileRow}/{TileCol}.${config.format}`;
}

/** MIME type for a layer's tiles (Cesium `format` option). */
export function gibsMimeType(config: GibsLayerConfig): string {
  return config.format === 'jpg' ? 'image/jpeg' : 'image/png';
}
