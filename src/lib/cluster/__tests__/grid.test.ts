import { describe, it, expect } from 'vitest';
import {
  clusterByGrid,
  bandForHeight,
  cellSizeForHeight,
  formatClusterCount,
  LOD_BANDS,
  type ClusterInput,
} from '../grid';

// Convenience factory for test entities.
function ent(id: string, lat: number, lon: number): ClusterInput {
  return { id, lat, lon };
}

// ---------------------------------------------------------------------------
// clusterByGrid — binning + aggregation
// ---------------------------------------------------------------------------

describe('clusterByGrid', () => {
  it('returns everything as singles for empty input', () => {
    const res = clusterByGrid([], { cellSizeDeg: 10 });
    expect(res.clusters).toEqual([]);
    expect(res.singles).toEqual([]);
  });

  it('renders all individually when cellSize is non-positive', () => {
    const input = [ent('a', 0, 0), ent('b', 0.1, 0.1), ent('c', 0.2, 0.2)];
    const res = clusterByGrid(input, { cellSizeDeg: 0 });
    expect(res.clusters).toEqual([]);
    expect(res.singles).toHaveLength(3);
  });

  it('merges entities in the same cell into one cluster', () => {
    // Three points well within a single 10° cell.
    const input = [ent('a', 1, 1), ent('b', 2, 2), ent('c', 3, 3)];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    expect(res.clusters).toHaveLength(1);
    expect(res.singles).toHaveLength(0);
    const c = res.clusters[0]!;
    expect(c.count).toBe(3);
    expect(c.memberIds.sort()).toEqual(['a', 'b', 'c']);
  });

  it('computes the centroid as the arithmetic mean of members', () => {
    const input = [ent('a', 0, 0), ent('b', 6, 6)];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    expect(res.clusters).toHaveLength(1);
    const c = res.clusters[0]!;
    expect(c.lat).toBeCloseTo(3, 6);
    expect(c.lon).toBeCloseTo(3, 6);
  });

  it('keeps entities in separate cells as separate clusters/singles', () => {
    // Two pairs in two distant cells (each cell 10°-wide).
    const input = [
      ent('a', 1, 1),
      ent('b', 2, 2),
      ent('c', 80, 170),
      ent('d', 81, 171),
    ];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    expect(res.clusters).toHaveLength(2);
    expect(res.singles).toHaveLength(0);
    for (const c of res.clusters) expect(c.count).toBe(2);
  });

  it('emits a lone entity in a sparse cell as a single, not a cluster', () => {
    const input = [ent('lonely', 45, 45)];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    expect(res.clusters).toHaveLength(0);
    expect(res.singles).toHaveLength(1);
    expect(res.singles[0]!.id).toBe('lonely');
  });

  it('honours a custom minClusterSize', () => {
    const input = [ent('a', 1, 1), ent('b', 2, 2)];
    // With minClusterSize 3, a pair is NOT enough to cluster.
    const res = clusterByGrid(input, { cellSizeDeg: 10, minClusterSize: 3 });
    expect(res.clusters).toHaveLength(0);
    expect(res.singles).toHaveLength(2);
  });

  it('never clusters ids listed in keepIds (selection exclusion)', () => {
    const input = [ent('sel', 1, 1), ent('b', 2, 2), ent('c', 3, 3)];
    const res = clusterByGrid(input, { cellSizeDeg: 10, keepIds: ['sel'] });
    // 'sel' is always a single; b+c still cluster together.
    expect(res.singles.map((s) => s.id)).toContain('sel');
    expect(res.clusters).toHaveLength(1);
    const c = res.clusters[0]!;
    expect(c.count).toBe(2);
    expect(c.memberIds).not.toContain('sel');
  });

  it('falls a kept id back to a single even if it would be the only cell member', () => {
    const input = [ent('sel', 10, 10), ent('a', 50, 50), ent('b', 51, 51)];
    const res = clusterByGrid(input, { cellSizeDeg: 10, keepIds: new Set(['sel']) });
    expect(res.singles.map((s) => s.id)).toContain('sel');
    expect(res.clusters).toHaveLength(1);
    expect(res.clusters[0]!.memberIds.sort()).toEqual(['a', 'b']);
  });

  it('partitions every entity into exactly one output (singles ∪ cluster members)', () => {
    const input = Array.from({ length: 100 }, (_, i) =>
      ent(`e${i}`, (i % 18) * 10 - 85, (i % 36) * 10 - 175),
    );
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    const fromClusters = res.clusters.flatMap((c) => c.memberIds);
    const fromSingles = res.singles.map((s) => s.id);
    const all = new Set([...fromClusters, ...fromSingles]);
    expect(all.size).toBe(100);
    // No id appears in both buckets.
    expect(fromClusters.length + fromSingles.length).toBe(100);
  });

  it('produces a stable, cell-derived cluster id', () => {
    const input = [ent('a', 1, 1), ent('b', 2, 2)];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    // id encodes cell size + grid indices so it is stable across recomputes.
    expect(res.clusters[0]!.id).toMatch(/^cl:10:\d+:\d+$/);
  });

  it('carries the first-seen member as the cluster representative', () => {
    const input = [ent('first', 1, 1), ent('second', 2, 2)];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    expect(res.clusters[0]!.representative.id).toBe('first');
  });

  it('normalizes out-of-range longitude when binning', () => {
    // 190° normalizes to -170°; both should land in the same cell as -170.
    const input = [ent('a', 0, 190), ent('b', 0, -170)];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    expect(res.clusters).toHaveLength(1);
    expect(res.clusters[0]!.count).toBe(2);
  });

  it('clamps out-of-range latitudes into the valid grid', () => {
    // 95° is invalid; it clamps to 90° and lands in the same polar cell as 90°.
    const input = [ent('np', 90, 0), ent('np2', 95, 0.5)];
    const res = clusterByGrid(input, { cellSizeDeg: 10 });
    expect(res.clusters).toHaveLength(1);
    expect(res.clusters[0]!.count).toBe(2);
    // Centroid latitude must stay within valid bounds after clamping.
    expect(res.clusters[0]!.lat).toBeLessThanOrEqual(90);
  });
});

// ---------------------------------------------------------------------------
// bandForHeight / cellSizeForHeight — LOD thresholds
// ---------------------------------------------------------------------------

describe('bandForHeight', () => {
  it('selects the global band at very high altitude', () => {
    expect(bandForHeight(20_000_000).label).toBe('global');
    expect(bandForHeight(5_000_000).label).toBe('global');
  });

  it('selects continental in the mid-high range', () => {
    expect(bandForHeight(4_999_999).label).toBe('continental');
    expect(bandForHeight(1_800_000).label).toBe('continental');
  });

  it('selects regional just above the detail threshold', () => {
    expect(bandForHeight(1_799_999).label).toBe('regional');
    expect(bandForHeight(500_000).label).toBe('regional');
  });

  it('selects detail (no clustering) below 500km', () => {
    expect(bandForHeight(499_999).label).toBe('detail');
    expect(bandForHeight(10_000).label).toBe('detail');
    expect(bandForHeight(0).label).toBe('detail');
  });

  it('treats a non-finite height as fully zoomed-out (fail coarse)', () => {
    expect(bandForHeight(Number.NaN).label).toBe('global');
    expect(bandForHeight(Number.POSITIVE_INFINITY).label).toBe('global');
  });
});

describe('cellSizeForHeight', () => {
  it('returns the band cell size for each altitude tier', () => {
    expect(cellSizeForHeight(20_000_000)).toBe(10);
    expect(cellSizeForHeight(2_000_000)).toBe(4);
    expect(cellSizeForHeight(600_000)).toBe(1.5);
  });

  it('returns null (clustering off) at detail zoom', () => {
    expect(cellSizeForHeight(100_000)).toBeNull();
    expect(cellSizeForHeight(0)).toBeNull();
  });

  it('matches the exported LOD_BANDS table at each boundary', () => {
    for (const band of LOD_BANDS) {
      expect(cellSizeForHeight(band.minHeightM)).toBe(band.cellSizeDeg);
    }
  });
});

// ---------------------------------------------------------------------------
// formatClusterCount — compact count labels
// ---------------------------------------------------------------------------

describe('formatClusterCount', () => {
  it('shows exact counts below 1,000', () => {
    expect(formatClusterCount(0)).toBe('0');
    expect(formatClusterCount(7)).toBe('7');
    expect(formatClusterCount(999)).toBe('999');
  });

  it('abbreviates thousands with one decimal under 10k', () => {
    expect(formatClusterCount(1000)).toBe('1k');
    expect(formatClusterCount(1200)).toBe('1.2k');
    expect(formatClusterCount(9999)).toBe('10k');
  });

  it('rounds to whole-k between 10k and 1M', () => {
    expect(formatClusterCount(12_000)).toBe('12k');
    expect(formatClusterCount(12_499)).toBe('12k');
    expect(formatClusterCount(999_000)).toBe('999k');
  });

  it('abbreviates millions', () => {
    expect(formatClusterCount(1_000_000)).toBe('1M');
    expect(formatClusterCount(1_300_000)).toBe('1.3M');
  });

  it('keeps the produced label set small (bounded texture cache)', () => {
    // Many distinct counts should collapse to a handful of labels.
    const labels = new Set<string>();
    for (let n = 1000; n < 2000; n++) labels.add(formatClusterCount(n));
    // 1.0k–2.0k → at most ~11 distinct labels, not 1000.
    expect(labels.size).toBeLessThanOrEqual(11);
  });
});
