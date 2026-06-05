import { describe, it, expect } from 'vitest';
import {
  computeDensityGrid,
  normalizeDensity,
  densityColorStop,
  densityAlpha,
  heatmapCellSizeForHeight,
  HEATMAP_DETAIL_CELL_DEG,
  type DensityPoint,
} from '../density';
import { cellSizeForHeight } from '@/lib/cluster/grid';

// Convenience factory for test points.
function pt(lat: number, lon: number): DensityPoint {
  return { lat, lon };
}

// ---------------------------------------------------------------------------
// computeDensityGrid — binning + counts + bounds
// ---------------------------------------------------------------------------

describe('computeDensityGrid', () => {
  it('returns an empty grid for empty input', () => {
    const g = computeDensityGrid([], 10);
    expect(g.cells).toEqual([]);
    expect(g.maxCount).toBe(0);
    expect(g.cellSizeDeg).toBe(10);
  });

  it('returns an empty grid for a non-positive cell size', () => {
    const g = computeDensityGrid([pt(0, 0), pt(1, 1)], 0);
    expect(g.cells).toEqual([]);
    expect(g.maxCount).toBe(0);
    expect(g.cellSizeDeg).toBe(0);
  });

  it('counts multiple points in the same cell', () => {
    // Three points well within a single 10° cell.
    const g = computeDensityGrid([pt(1, 1), pt(2, 2), pt(3, 3)], 10);
    expect(g.cells).toHaveLength(1);
    expect(g.cells[0]!.count).toBe(3);
    expect(g.maxCount).toBe(3);
  });

  it('separates points in distinct cells', () => {
    const g = computeDensityGrid([pt(1, 1), pt(2, 2), pt(80, 170), pt(81, 171)], 10);
    expect(g.cells).toHaveLength(2);
    const counts = g.cells.map((c) => c.count).sort();
    expect(counts).toEqual([2, 2]);
    expect(g.maxCount).toBe(2);
  });

  it('tracks the maximum per-cell count', () => {
    // One dense cell (4 pts near origin) + one sparse cell (1 pt far away).
    const g = computeDensityGrid(
      [pt(1, 1), pt(2, 2), pt(3, 3), pt(4, 4), pt(-80, -170)],
      10,
    );
    expect(g.maxCount).toBe(4);
    expect(g.cells).toHaveLength(2);
  });

  it('emits well-formed cell bounds (east-west = cell size, within range)', () => {
    const g = computeDensityGrid([pt(12, 34)], 10);
    expect(g.cells).toHaveLength(1);
    const c = g.cells[0]!;
    expect(c.east - c.west).toBeCloseTo(10, 9);
    expect(c.north - c.south).toBeCloseTo(10, 9);
    expect(c.west).toBeGreaterThanOrEqual(-180);
    expect(c.east).toBeLessThanOrEqual(180);
    expect(c.south).toBeGreaterThanOrEqual(-90);
    expect(c.north).toBeLessThanOrEqual(90);
    // The point lands inside its own cell.
    expect(34).toBeGreaterThanOrEqual(c.west);
    expect(34).toBeLessThanOrEqual(c.east);
    expect(12).toBeGreaterThanOrEqual(c.south);
    expect(12).toBeLessThanOrEqual(c.north);
  });

  it('normalizes out-of-range longitude when binning', () => {
    // 190° normalizes to -170°; both land in the same cell.
    const g = computeDensityGrid([pt(0, 190), pt(0, -170)], 10);
    expect(g.cells).toHaveLength(1);
    expect(g.cells[0]!.count).toBe(2);
  });

  it('clamps out-of-range latitude into a valid, non-degenerate polar cell', () => {
    // 95° clamps to 90° and lands in the top row alongside 89.5°.
    const g = computeDensityGrid([pt(95, 0), pt(89.5, 0.4)], 10);
    expect(g.cells).toHaveLength(1);
    const c = g.cells[0]!;
    expect(c.count).toBe(2);
    // Bounds stay valid even at the pole (no zero-height rectangle).
    expect(c.north).toBeLessThanOrEqual(90);
    expect(c.north).toBeGreaterThan(c.south);
  });

  it('skips points with non-finite coordinates', () => {
    const g = computeDensityGrid(
      [pt(Number.NaN, 0), pt(0, Number.POSITIVE_INFINITY), pt(10, 10)],
      10,
    );
    expect(g.cells).toHaveLength(1);
    expect(g.cells[0]!.count).toBe(1);
  });

  it('is bounded by grid resolution, not point count (global zoom)', () => {
    // 10,000 points scattered across the globe at 10° cells: at most 36×18=648
    // cells regardless of how many points there are.
    const pts: DensityPoint[] = [];
    for (let i = 0; i < 10_000; i++) {
      pts.push(pt(((i * 7) % 180) - 90, ((i * 13) % 360) - 180));
    }
    const g = computeDensityGrid(pts, 10);
    expect(g.cells.length).toBeLessThanOrEqual(36 * 18);
    // Every point is accounted for exactly once across the cells.
    const total = g.cells.reduce((sum, c) => sum + c.count, 0);
    expect(total).toBe(10_000);
  });

  it('accepts an iterable (e.g. a Map of entities) directly', () => {
    const map = new Map<string, DensityPoint>([
      ['a', pt(1, 1)],
      ['b', pt(2, 2)],
    ]);
    const g = computeDensityGrid(map.values(), 10);
    expect(g.cells).toHaveLength(1);
    expect(g.cells[0]!.count).toBe(2);
  });

  it('uses the same bin formula as the cluster grid (col/row indices align)', () => {
    // Mirror of clusterByGrid: col = floor((lon+180)/cell), row = floor((lat+90)/cell).
    const cell = 10;
    const g = computeDensityGrid([pt(12, 34)], cell);
    const c = g.cells[0]!;
    expect(c.col).toBe(Math.floor((34 + 180) / cell)); // 21
    expect(c.row).toBe(Math.floor((12 + 90) / cell)); // 10
  });
});

// ---------------------------------------------------------------------------
// heatmapCellSizeForHeight — LOD reuse with a detail fallback
// ---------------------------------------------------------------------------

describe('heatmapCellSizeForHeight', () => {
  it('matches the cluster cell size when clustering is active', () => {
    expect(heatmapCellSizeForHeight(20_000_000)).toBe(cellSizeForHeight(20_000_000)); // 10
    expect(heatmapCellSizeForHeight(2_000_000)).toBe(cellSizeForHeight(2_000_000)); // 4
    expect(heatmapCellSizeForHeight(600_000)).toBe(cellSizeForHeight(600_000)); // 1.5
  });

  it('falls back to the detail cell size where the cluster grid returns null', () => {
    // Below the clustering threshold the cluster grid disables itself (null);
    // the heatmap keeps a fine, finite cell size.
    expect(cellSizeForHeight(100_000)).toBeNull();
    expect(heatmapCellSizeForHeight(100_000)).toBe(HEATMAP_DETAIL_CELL_DEG);
    expect(heatmapCellSizeForHeight(0)).toBe(HEATMAP_DETAIL_CELL_DEG);
  });

  it('always returns a positive cell size', () => {
    for (const h of [Number.NaN, 0, 1, 500_000, 1_800_000, 5_000_000, 1e9]) {
      expect(heatmapCellSizeForHeight(h)).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// normalizeDensity — log scale
// ---------------------------------------------------------------------------

describe('normalizeDensity', () => {
  it('returns 0 for a non-positive count', () => {
    expect(normalizeDensity(0, 100)).toBe(0);
    expect(normalizeDensity(-5, 100)).toBe(0);
  });

  it('maps count === maxCount to 1', () => {
    expect(normalizeDensity(100, 100)).toBeCloseTo(1, 9);
    expect(normalizeDensity(7, 7)).toBeCloseTo(1, 9);
  });

  it('maps any positive count to 1 when maxCount <= 1', () => {
    expect(normalizeDensity(1, 1)).toBe(1);
    expect(normalizeDensity(1, 0)).toBe(1);
  });

  it('is monotonically increasing in count', () => {
    const max = 1000;
    let prev = -1;
    for (const c of [1, 2, 5, 10, 50, 100, 500, 1000]) {
      const v = normalizeDensity(c, max);
      expect(v).toBeGreaterThan(prev);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      prev = v;
    }
  });

  it('compresses the high end (log) so a few dense cells do not wash out the rest', () => {
    // With max=1000, a mid count of 100 should already be well above the linear
    // ratio of 0.1 — that compression is the whole point of the log scale.
    const v = normalizeDensity(100, 1000);
    expect(v).toBeGreaterThan(0.6);
    expect(v).toBeLessThan(1);
  });
});

// ---------------------------------------------------------------------------
// densityColorStop — blue → cyan → amber → red ramp
// ---------------------------------------------------------------------------

describe('densityColorStop', () => {
  it('returns blue at t=0', () => {
    expect(densityColorStop(0)).toEqual([37, 99, 235]);
  });

  it('returns red at t=1', () => {
    expect(densityColorStop(1)).toEqual([239, 68, 68]);
  });

  it('passes through cyan and amber at the interior stops', () => {
    expect(densityColorStop(0.34)).toEqual([34, 211, 238]);
    expect(densityColorStop(0.67)).toEqual([245, 158, 11]);
  });

  it('clamps out-of-range t to the ramp endpoints', () => {
    expect(densityColorStop(-1)).toEqual([37, 99, 235]);
    expect(densityColorStop(2)).toEqual([239, 68, 68]);
  });

  it('interpolates between stops and stays within 0..255', () => {
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const [r, g, b] = densityColorStop(t);
      for (const ch of [r, g, b]) {
        expect(ch).toBeGreaterThanOrEqual(0);
        expect(ch).toBeLessThanOrEqual(255);
        expect(Number.isInteger(ch)).toBe(true);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// densityAlpha — opacity-scaled density ramp
// ---------------------------------------------------------------------------

describe('densityAlpha', () => {
  it('is 0 when opacity is 0 regardless of density', () => {
    expect(densityAlpha(0, 0)).toBe(0);
    expect(densityAlpha(1, 0)).toBe(0);
  });

  it('increases with density at a fixed opacity', () => {
    expect(densityAlpha(1, 1)).toBeGreaterThan(densityAlpha(0, 1));
  });

  it('scales linearly with opacity', () => {
    const full = densityAlpha(0.5, 1);
    const half = densityAlpha(0.5, 0.5);
    expect(half).toBeCloseTo(full * 0.5, 9);
  });

  it('clamps t and opacity into range', () => {
    const a = densityAlpha(5, 5);
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThanOrEqual(0.85);
    expect(densityAlpha(-1, 1)).toBeCloseTo(densityAlpha(0, 1), 9);
  });
});
