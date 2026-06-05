/**
 * Pure, dependency-free traffic-density grid + colour-ramp helpers for the
 * Traffic Heatmap overlay.
 *
 * Nothing here imports Cesium or touches the DOM, so the binning, log
 * normalization, colour ramp, and zoom→cell-size heuristic are all unit-testable
 * in the Node test environment. The Cesium-aware glue (turning cells into
 * ground-clamped rectangle primitives) lives in
 * {@link ../../components/heatmap/HeatmapLayer}.
 *
 * The binning is intentionally the SAME lat/lon grid math used by the cluster
 * grid ({@link ../cluster/grid}.clusterByGrid) — `col = floor((lon+180)/cell)`,
 * `row = floor((lat+90)/cell)` — so the heatmap cells line up exactly with the
 * cluster cells at any given cell size. The cell-size LOD heuristic reuses the
 * cluster {@link ../cluster/grid.LOD_BANDS} via {@link ../cluster/grid.cellSizeForHeight}.
 *
 * Longitude convention: degrees in `[-180, 180)`; inputs are normalized
 * internally. Latitudes are clamped to `[-90, 90]`. Out-of-range cell indices
 * are clamped to the valid grid so every emitted cell is a well-formed,
 * non-degenerate rectangle.
 */

import { cellSizeForHeight } from '@/lib/cluster/grid';

/** Minimal shape the density grid needs from any entity. */
export interface DensityPoint {
  /** Latitude in degrees. Clamped to `[-90, 90]` when binning. */
  lat: number;
  /** Longitude in degrees. Normalized to `[-180, 180)` when binning. */
  lon: number;
}

/** One occupied grid cell: its integer indices, count, and geographic bounds. */
export interface DensityCell {
  /** Column index (longitude axis), `0 .. cols-1`. */
  col: number;
  /** Row index (latitude axis), `0 .. rows-1`. */
  row: number;
  /** Number of entities binned into this cell (always `>= 1`). */
  count: number;
  /** West edge longitude (degrees). */
  west: number;
  /** South edge latitude (degrees). */
  south: number;
  /** East edge longitude (degrees), `west + cellSizeDeg`, clamped to `<= 180`. */
  east: number;
  /** North edge latitude (degrees), `south + cellSizeDeg`, clamped to `<= 90`. */
  north: number;
}

/** Result of a density binning pass. */
export interface DensityGrid {
  /** Occupied cells only (cells with at least one entity). */
  cells: DensityCell[];
  /** Highest per-cell count in the grid (`0` when there are no points). */
  maxCount: number;
  /** Cell size (degrees) the grid was binned at (`0` for a degenerate size). */
  cellSizeDeg: number;
}

/**
 * Detail-zoom fallback cell size (degrees).
 *
 * {@link ../cluster/grid.cellSizeForHeight} returns `null` below the clustering
 * threshold (city/port zoom) because individual markers are rendered there. The
 * heatmap, however, is an aggregate overlay that stays useful when zoomed in, so
 * it falls back to this fine cell size instead of disabling itself.
 */
export const HEATMAP_DETAIL_CELL_DEG = 0.5;

/**
 * Resolve the heatmap grid cell size (degrees) for a camera height, reusing the
 * cluster LOD bands. Unlike {@link ../cluster/grid.cellSizeForHeight} this never
 * returns `null`: at detail zoom it falls back to {@link HEATMAP_DETAIL_CELL_DEG}
 * so the overlay keeps resolving finer hotspots as the user zooms in.
 *
 * @param heightM - Camera altitude above the ellipsoid, in metres.
 * @returns A positive cell size in degrees.
 */
export function heatmapCellSizeForHeight(heightM: number): number {
  return cellSizeForHeight(heightM) ?? HEATMAP_DETAIL_CELL_DEG;
}

/** Normalize a longitude into `[-180, 180)`. */
function normLon(lon: number): number {
  return ((lon + 180) % 360 + 360) % 360 - 180;
}

/** Clamp a latitude into `[-90, 90]`. */
function clampLat(lat: number): number {
  return lat < -90 ? -90 : lat > 90 ? 90 : lat;
}

/** Clamp an integer index into `[0, max-1]`. */
function clampIndex(i: number, count: number): number {
  if (i < 0) return 0;
  if (i >= count) return count - 1;
  return i;
}

/**
 * Bin entities into a lat/lon grid and count occupancy per cell.
 *
 * O(n) in the number of points: one pass to bin, then the occupied cells are
 * emitted. The output is bounded by the grid resolution (at most `cols × rows`
 * cells), not by the number of points, so it stays cheap at global zoom even
 * with tens of thousands of entities sharing a handful of coarse cells.
 *
 * Points with a non-finite latitude or longitude are skipped.
 *
 * @param points      - Entities to bin (e.g. `useShipsStore.ships.values()`).
 * @param cellSizeDeg - Grid cell size in degrees. Must be `> 0`; a non-positive
 *                      size yields an empty grid (the caller renders nothing).
 * @returns `{ cells, maxCount, cellSizeDeg }`.
 */
export function computeDensityGrid(
  points: Iterable<DensityPoint>,
  cellSizeDeg: number,
): DensityGrid {
  if (!(cellSizeDeg > 0)) {
    return { cells: [], maxCount: 0, cellSizeDeg: 0 };
  }

  const cols = Math.max(1, Math.round(360 / cellSizeDeg));
  const rows = Math.max(1, Math.round(180 / cellSizeDeg));

  const bins = new Map<number, DensityCell>();
  let maxCount = 0;

  for (const p of points) {
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;

    const lat = clampLat(p.lat);
    const nlon = normLon(p.lon);
    const col = clampIndex(Math.floor((nlon + 180) / cellSizeDeg), cols);
    const row = clampIndex(Math.floor((lat + 90) / cellSizeDeg), rows);
    const key = row * cols + col;

    let cell = bins.get(key);
    if (!cell) {
      const west = col * cellSizeDeg - 180;
      const south = row * cellSizeDeg - 90;
      cell = {
        col,
        row,
        count: 0,
        west,
        south,
        east: Math.min(west + cellSizeDeg, 180),
        north: Math.min(south + cellSizeDeg, 90),
      };
      bins.set(key, cell);
    }
    cell.count += 1;
    if (cell.count > maxCount) maxCount = cell.count;
  }

  return { cells: Array.from(bins.values()), maxCount, cellSizeDeg };
}

/**
 * Normalize a cell count to `[0, 1]` on a logarithmic scale.
 *
 * A log scale is used so a few very dense cells (e.g. a major port or hub
 * airport) don't wash out the rest of the map: `count = maxCount` maps to `1`,
 * but lower counts retain a meaningful, non-vanishing value. Returns `0` for a
 * non-positive count. When `maxCount <= 1` (a single occupied cell, or all
 * cells equal) any positive count maps to `1`.
 *
 * @param count    - This cell's entity count.
 * @param maxCount - The grid's highest per-cell count.
 * @returns A value in `[0, 1]`.
 */
export function normalizeDensity(count: number, maxCount: number): number {
  if (count <= 0) return 0;
  if (maxCount <= 1) return 1;
  const t = Math.log1p(count) / Math.log1p(maxCount);
  return t < 0 ? 0 : t > 1 ? 1 : t;
}

/** A normalized RGB triple, each channel `0..255`. */
export type Rgb = [number, number, number];

interface ColorStop {
  t: number;
  rgb: Rgb;
}

/**
 * Heatmap colour ramp stops: blue → cyan → amber → red. Low density reads cool
 * (blue/cyan), high density reads hot (amber/red) — the conventional heatmap
 * encoding. Values are sRGB `0..255`.
 */
const RAMP: readonly ColorStop[] = [
  { t: 0.0, rgb: [37, 99, 235] }, // blue  (#2563eb)
  { t: 0.34, rgb: [34, 211, 238] }, // cyan  (#22d3ee)
  { t: 0.67, rgb: [245, 158, 11] }, // amber (#f59e0b)
  { t: 1.0, rgb: [239, 68, 68] }, // red   (#ef4444)
];

/**
 * Sample the blue→cyan→amber→red density ramp at `t` (clamped to `[0, 1]`).
 *
 * @param t - Normalized density (see {@link normalizeDensity}).
 * @returns An `[r, g, b]` triple with each channel rounded to `0..255`.
 */
export function densityColorStop(t: number): Rgb {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;

  let lo: ColorStop = RAMP[0]!;
  let hi: ColorStop = RAMP[RAMP.length - 1]!;
  for (let i = 0; i < RAMP.length - 1; i++) {
    const a = RAMP[i]!;
    const b = RAMP[i + 1]!;
    if (x >= a.t && x <= b.t) {
      lo = a;
      hi = b;
      break;
    }
  }

  const span = hi.t - lo.t;
  const f = span > 0 ? (x - lo.t) / span : 0;
  return [
    Math.round(lo.rgb[0] + (hi.rgb[0] - lo.rgb[0]) * f),
    Math.round(lo.rgb[1] + (hi.rgb[1] - lo.rgb[1]) * f),
    Math.round(lo.rgb[2] + (hi.rgb[2] - lo.rgb[2]) * f),
  ];
}

/** Min/max per-cell alpha (before the user opacity multiplier). */
const ALPHA_MIN = 0.18;
const ALPHA_MAX = 0.85;

/**
 * Per-cell alpha for a normalized density, scaled by the user opacity.
 *
 * Sparser cells render fainter (down to {@link ALPHA_MIN}) and denser cells more
 * solid (up to {@link ALPHA_MAX}); the whole ramp is then multiplied by the
 * user-controlled `opacity`. This keeps low-traffic background cells from
 * cluttering the globe while letting corridors/lanes stand out.
 *
 * @param t       - Normalized density (see {@link normalizeDensity}).
 * @param opacity - User opacity in `[0, 1]`.
 * @returns An alpha value in `[0, ALPHA_MAX]`.
 */
export function densityAlpha(t: number, opacity: number): number {
  const x = t < 0 ? 0 : t > 1 ? 1 : t;
  const o = opacity < 0 ? 0 : opacity > 1 ? 1 : opacity;
  return o * (ALPHA_MIN + (ALPHA_MAX - ALPHA_MIN) * x);
}
