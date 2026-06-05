/**
 * Pure, dependency-free grid clustering + level-of-detail (LOD) helpers for the
 * high-count live layers (flights, ships).
 *
 * Nothing here imports Cesium or touches the DOM, so the logic is fully
 * unit-testable in the Node test environment. The Cesium-aware glue (reading
 * the camera height, rendering billboards) lives in the layer components; the
 * browser-only marker-icon generator lives in {@link ./markerIcon}.
 *
 * The clusterer bins entities into a fixed lat/lon grid (cell size in degrees)
 * in a single O(n) pass and emits, per occupied cell, either the individual
 * entities (sparse cells, below `minClusterSize`) or one aggregated cluster
 * marker (centroid + count + member ids). Entities listed in `keepIds` (e.g.
 * the selected entity) are never clustered — they are always returned as
 * individuals so selection halos and inspectors keep working.
 *
 * Longitude convention: degrees in `[-180, 180)`; inputs are normalized
 * internally. A grid cell never spans the antimeridian (binning is on
 * normalized longitude), so a cell's arithmetic-mean centroid is always valid.
 */

/** Minimal shape the clusterer needs from any entity. */
export interface ClusterInput {
  /** Stable unique id — the render/pick id (e.g. `icao24` or `ship:${mmsi}`). */
  id: string;
  /** Latitude in degrees. Clamped to `[-90, 90]` when binning. */
  lat: number;
  /** Longitude in degrees. Normalized to `[-180, 180)` when binning. */
  lon: number;
}

/** An aggregated grid cell holding two or more entities. */
export interface Cluster<E extends ClusterInput> {
  /** Stable cell id derived from cell size + grid indices (diff-friendly). */
  id: string;
  /** Centroid latitude (arithmetic mean of members). */
  lat: number;
  /** Centroid longitude (arithmetic mean of members, normalized). */
  lon: number;
  /** Number of members merged into this cluster (always `>= minClusterSize`). */
  count: number;
  /** Ids of every entity merged into this cluster. */
  memberIds: string[];
  /** First-seen member — carries display attrs for the marker (e.g. colour). */
  representative: E;
}

/** Result of a clustering pass: aggregated cells + individually-rendered entities. */
export interface ClusterResult<E extends ClusterInput> {
  /** Cells with `count >= minClusterSize`, rendered as count-badged markers. */
  clusters: Cluster<E>[];
  /** Entities rendered individually (sparse cells + always-kept ids). */
  singles: E[];
}

/** Options for {@link clusterByGrid}. */
export interface ClusterOptions {
  /** Grid cell size in degrees. Must be `> 0` (otherwise clustering is skipped). */
  cellSizeDeg: number;
  /** Cells with at least this many members become clusters. Default `2`. */
  minClusterSize?: number;
  /** Ids that must always render individually (never clustered), e.g. selection. */
  keepIds?: Iterable<string> | null;
}

const MIN_CLUSTER_SIZE_DEFAULT = 2;

/** Normalize a longitude into `[-180, 180)`. */
function normLon(lon: number): number {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

/** Clamp a latitude into `[-90, 90]`. */
function clampLat(lat: number): number {
  return lat < -90 ? -90 : lat > 90 ? 90 : lat;
}

interface GridBin<E extends ClusterInput> {
  col: number;
  row: number;
  sumLat: number;
  sumLon: number;
  members: E[];
}

/**
 * Bin entities into a lat/lon grid and aggregate dense cells into clusters.
 *
 * O(n) in the number of entities: one pass to bin, one pass over the
 * (`<= n`) occupied cells to emit. Within any single cell the longitude span is
 * bounded by `cellSizeDeg`, so the mean-of-members centroid never suffers from
 * antimeridian wraparound.
 *
 * @param entities - Iterable of entities to cluster (already filtered/culled).
 * @param options  - Cell size, minimum cluster size, and always-keep ids.
 * @returns `{ clusters, singles }` — clusters to draw as badges, singles to
 *          draw as individual markers. Every input entity appears in exactly
 *          one of the two outputs (as a single, or as a cluster member).
 */
export function clusterByGrid<E extends ClusterInput>(
  entities: Iterable<E>,
  options: ClusterOptions,
): ClusterResult<E> {
  const { cellSizeDeg } = options;
  const minClusterSize = options.minClusterSize ?? MIN_CLUSTER_SIZE_DEFAULT;
  const keep = options.keepIds ? new Set(options.keepIds) : null;

  const singles: E[] = [];

  // Degenerate cell size ⇒ no clustering; everything renders individually.
  if (!(cellSizeDeg > 0)) {
    for (const e of entities) singles.push(e);
    return { clusters: [], singles };
  }

  const bins = new Map<string, GridBin<E>>();

  for (const e of entities) {
    if (keep && keep.has(e.id)) {
      singles.push(e);
      continue;
    }
    const lat = clampLat(e.lat);
    const nlon = normLon(e.lon);
    const col = Math.floor((nlon + 180) / cellSizeDeg);
    const row = Math.floor((lat + 90) / cellSizeDeg);
    const key = col + ':' + row;
    let bin = bins.get(key);
    if (!bin) {
      bin = { col, row, sumLat: 0, sumLon: 0, members: [] };
      bins.set(key, bin);
    }
    bin.sumLat += lat;
    bin.sumLon += nlon;
    bin.members.push(e);
  }

  const clusters: Cluster<E>[] = [];
  for (const bin of bins.values()) {
    const count = bin.members.length;
    if (count >= minClusterSize) {
      clusters.push({
        id: `cl:${cellSizeDeg}:${bin.col}:${bin.row}`,
        lat: bin.sumLat / count,
        lon: normLon(bin.sumLon / count),
        count,
        memberIds: bin.members.map((m) => m.id),
        representative: bin.members[0]!,
      });
    } else {
      for (const m of bin.members) singles.push(m);
    }
  }

  return { clusters, singles };
}

// ───────────────────────────────────────────────────────────────────────────
// LOD bands — camera height → cluster cell size
// ───────────────────────────────────────────────────────────────────────────

/** One level-of-detail band: the camera-height floor at which it applies. */
export interface LodBand {
  /** Inclusive lower bound of camera height (m) at which this band applies. */
  minHeightM: number;
  /** Grid cell size (deg) for this band; `null` ⇒ no clustering (individuals). */
  cellSizeDeg: number | null;
  /** Short label for debugging / telemetry. */
  label: string;
}

/**
 * Camera-height → clustering bands, ordered from most zoomed-out (highest
 * altitude, coarsest cells) to most zoomed-in (individuals). Heights are camera
 * altitude above the ellipsoid in metres (`camera.positionCartographic.height`).
 *
 * Rationale:
 *  - `global` (>= 5,000 km): a hemisphere is visible — heavy 10° clustering.
 *  - `continental` (>= 1,800 km): a continent fills the view — 4° cells.
 *  - `regional` (>= 500 km): a country/sea region — 1.5° cells.
 *  - `detail` (< 500 km): city/port zoom — clustering off, render individuals.
 */
export const LOD_BANDS: readonly LodBand[] = [
  { minHeightM: 5_000_000, cellSizeDeg: 10, label: 'global' },
  { minHeightM: 1_800_000, cellSizeDeg: 4, label: 'continental' },
  { minHeightM: 500_000, cellSizeDeg: 1.5, label: 'regional' },
  { minHeightM: 0, cellSizeDeg: null, label: 'detail' },
] as const;

/**
 * Resolve the LOD band for a camera height. A non-finite height (camera not
 * settled yet) is treated as fully zoomed-out (coarsest clustering) so the
 * layer never fails open into rendering thousands of individuals on the first
 * frame.
 *
 * @param heightM - Camera altitude above the ellipsoid, in metres.
 */
export function bandForHeight(heightM: number): LodBand {
  const h = Number.isFinite(heightM) ? heightM : Number.POSITIVE_INFINITY;
  for (const band of LOD_BANDS) {
    if (h >= band.minHeightM) return band;
  }
  return LOD_BANDS[LOD_BANDS.length - 1]!;
}

/**
 * Cell size (deg) for a camera height, or `null` when zoomed in past the
 * clustering threshold (render individuals).
 *
 * @param heightM - Camera altitude above the ellipsoid, in metres.
 */
export function cellSizeForHeight(heightM: number): number | null {
  return bandForHeight(heightM).cellSizeDeg;
}

// ───────────────────────────────────────────────────────────────────────────
// Count formatting (shared with the marker-icon generator)
// ───────────────────────────────────────────────────────────────────────────

/**
 * Compact cluster-count label: exact below 1,000, then `1.2k` / `12k` / `1.3M`
 * style. The abbreviation bounds the distinct strings the marker-icon texture
 * cache can produce, keeping the texture atlas small even as counts churn.
 *
 * @param n - Member count (assumed `>= 0`).
 */
export function formatClusterCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 10_000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
  if (n < 1_000_000) return Math.round(n / 1000) + 'k';
  return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M';
}
