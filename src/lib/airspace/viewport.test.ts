import { describe, it, expect } from 'vitest';
import {
  airspaceBbox,
  bboxIntersects,
  buildAirspaceRenderIndex,
  selectVisibleAirspaces,
  AIRSPACE_RENDER_CAP,
  AIRSPACE_MAX_RING_VERTICES,
  type AirspaceRenderItem,
} from './viewport';
import type { Airspace, AirspaceCategory } from './types';
import type { Bbox } from '@/lib/viewport/bbox';

// ─── Fixtures ─────────────────────────────────────────────────────────────────

/** A unit square ring `[lon,lat]` from (lon,lat) to (lon+size,lat+size), closed. */
function squareRing(lon: number, lat: number, size = 1): number[][] {
  return [
    [lon, lat],
    [lon + size, lat],
    [lon + size, lat + size],
    [lon, lat + size],
    [lon, lat],
  ];
}

function airspace(
  id: string,
  ring: number[][],
  type = 'Restricted',
  holes: number[][][] = [],
): Airspace {
  return {
    id,
    name: id,
    type,
    typeCode: null,
    class: null,
    icaoClass: null,
    lowerAlt: null,
    upperAlt: null,
    country: null,
    geometry: { type: 'Polygon', coordinates: [ring, ...holes] },
  };
}

// ─── airspaceBbox ───────────────────────────────────────────────────────────────

describe('airspaceBbox', () => {
  it('computes the min/max lon/lat of the outer ring', () => {
    const bbox = airspaceBbox(airspace('a', squareRing(10, 50, 2)));
    expect(bbox).toEqual({ minLon: 10, maxLon: 12, minLat: 50, maxLat: 52 });
  });

  it('ignores non-finite vertices but still bounds the finite ones', () => {
    const ring = [
      [10, 50],
      [Number.NaN, 51],
      [12, 52],
      [11, 53],
      [10, 50],
    ];
    const bbox = airspaceBbox(airspace('a', ring));
    expect(bbox).toEqual({ minLon: 10, maxLon: 12, minLat: 50, maxLat: 53 });
  });

  it('returns null for a degenerate ring (< 3 valid vertices)', () => {
    expect(airspaceBbox(airspace('a', [[0, 0], [1, 1]]))).toBeNull();
  });
});

// ─── bboxIntersects ─────────────────────────────────────────────────────────────

describe('bboxIntersects', () => {
  const base: Bbox = { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 };

  it('detects overlapping boxes', () => {
    expect(bboxIntersects(base, { minLon: 5, maxLon: 15, minLat: 5, maxLat: 15 })).toBe(true);
  });

  it('detects fully-contained boxes', () => {
    expect(bboxIntersects(base, { minLon: 2, maxLon: 4, minLat: 2, maxLat: 4 })).toBe(true);
  });

  it('treats edge-touching boxes as intersecting (inclusive edges)', () => {
    expect(bboxIntersects(base, { minLon: 10, maxLon: 20, minLat: 0, maxLat: 5 })).toBe(true);
  });

  it('returns false when latitude bands are disjoint', () => {
    expect(bboxIntersects(base, { minLon: 0, maxLon: 10, minLat: 20, maxLat: 30 })).toBe(false);
  });

  it('returns false when longitude bands are disjoint', () => {
    expect(bboxIntersects(base, { minLon: 20, maxLon: 30, minLat: 0, maxLat: 10 })).toBe(false);
  });

  it('handles an antimeridian-crossing VIEW box (minLon > maxLon)', () => {
    // View band = [170,180] ∪ [-180,-170].
    const view: Bbox = { minLon: 170, maxLon: -170, minLat: -10, maxLat: 10 };
    // Airspace at lon 175 — inside the eastern lobe.
    expect(bboxIntersects(view, { minLon: 174, maxLon: 176, minLat: 0, maxLat: 5 })).toBe(true);
    // Airspace at lon -175 — inside the western lobe.
    expect(bboxIntersects(view, { minLon: -176, maxLon: -174, minLat: 0, maxLat: 5 })).toBe(true);
    // Airspace at lon 0 — in the gap, not visible.
    expect(bboxIntersects(view, { minLon: -1, maxLon: 1, minLat: 0, maxLat: 5 })).toBe(false);
  });
});

// ─── buildAirspaceRenderIndex ───────────────────────────────────────────────────

describe('buildAirspaceRenderIndex', () => {
  it('sorts by category rank desc (prohibited before control before other)', () => {
    const index = buildAirspaceRenderIndex([
      airspace('other', squareRing(0, 0), 'Gliding Sector'),
      airspace('ctrl', squareRing(0, 0), 'TMA'),
      airspace('prohib', squareRing(0, 0), 'Prohibited'),
    ]);
    expect(index.map((i) => i.airspace.id)).toEqual(['prohib', 'ctrl', 'other']);
  });

  it('drops degenerate geometry', () => {
    const index = buildAirspaceRenderIndex([
      airspace('good', squareRing(0, 0)),
      airspace('bad', [[0, 0], [1, 1]]),
    ]);
    expect(index.map((i) => i.airspace.id)).toEqual(['good']);
  });

  it('drops absurdly complex rings (> AIRSPACE_MAX_RING_VERTICES)', () => {
    const hugeRing: number[][] = [];
    for (let i = 0; i <= AIRSPACE_MAX_RING_VERTICES + 1; i++) hugeRing.push([i * 0.001, 0]);
    hugeRing.push([0, 0]);
    const index = buildAirspaceRenderIndex([
      airspace('huge', hugeRing),
      airspace('ok', squareRing(0, 0)),
    ]);
    expect(index.map((i) => i.airspace.id)).toEqual(['ok']);
  });

  it('records the outer-ring vertex count', () => {
    const index = buildAirspaceRenderIndex([airspace('a', squareRing(0, 0))]);
    expect(index[0]!.vertexCount).toBe(5);
  });
});

// ─── selectVisibleAirspaces ─────────────────────────────────────────────────────

describe('selectVisibleAirspaces', () => {
  const view: Bbox = { minLon: 0, maxLon: 10, minLat: 0, maxLat: 10 };

  function indexAt(...lonLats: [number, number][]): AirspaceRenderItem[] {
    return buildAirspaceRenderIndex(
      lonLats.map(([lon, lat], i) => airspace(`a${i}`, squareRing(lon, lat))),
    );
  }

  it('renders nothing and flags zoomedOut when whole-globe', () => {
    const index = indexAt([5, 5]);
    const sel = selectVisibleAirspaces(index, view, true);
    expect(sel.items).toHaveLength(0);
    expect(sel.zoomedOut).toBe(true);
  });

  it('renders nothing and flags zoomedOut when the view bbox is null/degenerate', () => {
    const index = indexAt([5, 5]);
    expect(selectVisibleAirspaces(index, null, false).zoomedOut).toBe(true);
    const degenerate: Bbox = { minLon: 5, maxLon: 5, minLat: 5, maxLat: 5 };
    expect(selectVisibleAirspaces(index, degenerate, false).zoomedOut).toBe(true);
  });

  it('keeps only airspaces whose bbox intersects the view when zoomed in', () => {
    const index = indexAt([5, 5], [50, 50], [8, 8]);
    const sel = selectVisibleAirspaces(index, view, false);
    expect(sel.zoomedOut).toBe(false);
    expect(sel.items.map((i) => i.airspace.id).sort()).toEqual(['a0', 'a2']);
  });

  it('enforces the count cap (highest-priority first)', () => {
    // 5 in-view airspaces, cap of 2 → only 2 returned.
    const index = indexAt([1, 1], [2, 2], [3, 3], [4, 4], [5, 5]);
    const sel = selectVisibleAirspaces(index, view, false, { cap: 2 });
    expect(sel.items).toHaveLength(2);
  });

  it('prioritizes by category rank under the cap', () => {
    const index = buildAirspaceRenderIndex([
      airspace('other', squareRing(1, 1), 'Gliding Sector'),
      airspace('prohib', squareRing(2, 2), 'Prohibited'),
      airspace('danger', squareRing(3, 3), 'Danger'),
    ]);
    const sel = selectVisibleAirspaces(index, view, false, { cap: 2 });
    expect(sel.items.map((i) => i.airspace.id)).toEqual(['prohib', 'danger']);
  });

  it('enforces the vertex budget but always admits at least one polygon', () => {
    // Two 5-vertex squares; a budget of 4 is below even one ring.
    const index = indexAt([1, 1], [2, 2]);
    const sel = selectVisibleAirspaces(index, view, false, { vertexBudget: 4 });
    // First always admitted; second would overflow → skipped.
    expect(sel.items).toHaveLength(1);
  });

  it('packs smaller polygons when a budget skip occurs', () => {
    // ranks equal (all restricted); within rank sorted by vertexCount asc.
    const small = airspace('small', squareRing(1, 1)); // 5 verts
    const bigRing: number[][] = [];
    for (let i = 0; i < 20; i++) bigRing.push([1 + i * 0.01, 1]);
    bigRing.push([1, 1]);
    const big = airspace('big', bigRing); // 21 verts
    const index = buildAirspaceRenderIndex([big, small]);
    // Budget admits the small (5) but not the big (21); small is first anyway.
    const sel = selectVisibleAirspaces(index, view, false, { vertexBudget: 10 });
    expect(sel.items.map((i) => i.airspace.id)).toEqual(['small']);
  });

  it('uses the module default cap when none is supplied', () => {
    const many: [number, number][] = [];
    for (let i = 0; i < AIRSPACE_RENDER_CAP + 50; i++) {
      // Spread tiny squares across the view box so all intersect.
      many.push([i % 9, Math.floor(i / 9) % 9]);
    }
    const index = indexAt(...many);
    const sel = selectVisibleAirspaces(index, view, false);
    expect(sel.items.length).toBeLessThanOrEqual(AIRSPACE_RENDER_CAP);
    expect(sel.items.length).toBe(AIRSPACE_RENDER_CAP);
  });

  it('keeps only airspaces whose category is in the enabled set', () => {
    const index = buildAirspaceRenderIndex([
      airspace('prohib', squareRing(1, 1), 'Prohibited'),
      airspace('ctrl', squareRing(2, 2), 'TMA'),
      airspace('danger', squareRing(3, 3), 'Danger'),
    ]);
    // Only "control" enabled → only the TMA survives.
    const enabledCategories = new Set<AirspaceCategory>(['control']);
    const sel = selectVisibleAirspaces(index, view, false, { enabledCategories });
    expect(sel.items.map((i) => i.airspace.id)).toEqual(['ctrl']);
  });

  it('passes ALL categories when no enabled set is supplied (backward-compatible)', () => {
    const index = buildAirspaceRenderIndex([
      airspace('prohib', squareRing(1, 1), 'Prohibited'),
      airspace('ctrl', squareRing(2, 2), 'TMA'),
    ]);
    expect(selectVisibleAirspaces(index, view, false).items).toHaveLength(2);
    expect(
      selectVisibleAirspaces(index, view, false, { enabledCategories: null }).items,
    ).toHaveLength(2);
  });

  it('treats an empty enabled set as "nothing passes"', () => {
    const index = buildAirspaceRenderIndex([airspace('a', squareRing(1, 1), 'Prohibited')]);
    const sel = selectVisibleAirspaces(index, view, false, {
      enabledCategories: new Set<AirspaceCategory>(),
    });
    expect(sel.items).toHaveLength(0);
  });

  it('applies the category filter BEFORE the cap (disabled higher-rank categories free their slots)', () => {
    // Many high-rank PROHIBITED (to be disabled) + a few low-rank OTHER
    // (enabled). The index is rank-sorted, so the prohibited sit AHEAD of the
    // "other" entries. If the filter ran AFTER the cap, the cap would be spent
    // on the prohibited and ZERO "other" would surface. Filtering BEFORE the cap
    // skips the disabled prohibited so the enabled "other" fill the 2 slots.
    const list: Airspace[] = [];
    for (let i = 0; i < 10; i++) {
      list.push(airspace(`prohib${i}`, squareRing(1 + (i % 5), 1, 0.1), 'Prohibited'));
    }
    list.push(airspace('o1', squareRing(2, 5, 0.1), 'Gliding Sector'));
    list.push(airspace('o2', squareRing(3, 5, 0.1), 'Gliding Sector'));
    const index = buildAirspaceRenderIndex(list);
    const enabledCategories = new Set<AirspaceCategory>(['other']);
    const sel = selectVisibleAirspaces(index, view, false, { cap: 2, enabledCategories });
    expect(sel.items.map((i) => i.airspace.id).sort()).toEqual(['o1', 'o2']);
  });

  it('combines the category filter with the viewport cull (off-view enabled items still excluded)', () => {
    const index = buildAirspaceRenderIndex([
      airspace('in', squareRing(2, 2), 'Prohibited'), // enabled + in view
      airspace('out', squareRing(50, 50), 'Prohibited'), // enabled but off view
      airspace('ctrl', squareRing(3, 3), 'TMA'), // in view but disabled
    ]);
    const enabledCategories = new Set<AirspaceCategory>(['prohibited']);
    const sel = selectVisibleAirspaces(index, view, false, { enabledCategories });
    expect(sel.items.map((i) => i.airspace.id)).toEqual(['in']);
  });
});

// ─── Dense-region sanity (regression guard for "0 in view" bug) ─────────────────
//
// The "0 in view · 27,474 total — zoom in to see" UI label is INTENDED behavior
// when whole-globe (zoomedOut=true). These tests guard against the *opposite*
// failure: airspaces NOT rendering when the user IS zoomed into a dense region
// (e.g. central Europe or CONUS). If selectVisibleAirspaces returned 0 here,
// the cull/bbox-intersection logic would be broken for ALL zoom levels.

describe('selectVisibleAirspaces — dense-region sanity', () => {
  it('bboxIntersects: an airspace inside a zoomed-in CONUS view is detected', () => {
    // Zoomed into CONUS: roughly Kansas → Indiana → Tennessee → Oklahoma.
    const conusView: Bbox = { minLon: -100, maxLon: -80, minLat: 35, maxLat: 45 };
    // An airspace bbox sitting inside that view (e.g., near St. Louis, MO).
    const inside: Bbox = { minLon: -91, maxLon: -89, minLat: 38, maxLat: 39 };
    expect(bboxIntersects(conusView, inside)).toBe(true);
  });

  it('bboxIntersects: an airspace inside a zoomed-in central-Europe view is detected', () => {
    // Zoomed into central Europe: roughly France → Poland, S to N Italy → S Sweden.
    const europeView: Bbox = { minLon: 5, maxLon: 25, minLat: 45, maxLat: 55 };
    // An airspace near Frankfurt, DE — well inside.
    const inside: Bbox = { minLon: 8.5, maxLon: 9, minLat: 50, maxLat: 50.5 };
    expect(bboxIntersects(europeView, inside)).toBe(true);
  });

  it('renders airspaces inside a zoomed-in CONUS view (not zero, not all)', () => {
    // 5 airspaces over CONUS + 2 well outside (Pacific + Indian Ocean).
    const conus: Airspace[] = [
      airspace('kc', squareRing(-94.5, 39, 0.2), 'Class B'), // Kansas City
      airspace('stl', squareRing(-90.2, 38.7, 0.2), 'Class B'), // St. Louis
      airspace('ind', squareRing(-86.3, 39.7, 0.2), 'Class C'), // Indianapolis
      airspace('mem', squareRing(-90, 35.1, 0.2), 'Class B'), // Memphis
      airspace('okc', squareRing(-97.6, 35.4, 0.2), 'Class C'), // Oklahoma City
      airspace('pacific', squareRing(-150, 20, 1), 'Restricted'), // Pacific
      airspace('indian', squareRing(75, -10, 1), 'Restricted'), // Indian Ocean
    ];
    const index = buildAirspaceRenderIndex(conus);
    const conusView: Bbox = { minLon: -100, maxLon: -80, minLat: 35, maxLat: 45 };
    const sel = selectVisibleAirspaces(index, conusView, false);
    expect(sel.zoomedOut).toBe(false);
    expect(sel.items.length).toBe(5);
    const ids = sel.items.map((i) => i.airspace.id).sort();
    expect(ids).toEqual(['ind', 'kc', 'mem', 'okc', 'stl']);
  });

  it('renders airspaces inside a zoomed-in central-Europe view (not zero)', () => {
    const europe: Airspace[] = [
      airspace('fra', squareRing(8.5, 50, 0.2), 'Class B'), // Frankfurt
      airspace('cdg', squareRing(2.5, 49, 0.2), 'Class A'), // Paris CDG  (lon 2.5 — outside view)
      airspace('muc', squareRing(11.5, 48.3, 0.2), 'Class B'), // Munich
      airspace('vie', squareRing(16.5, 48.1, 0.2), 'Class C'), // Vienna
      airspace('waw', squareRing(20.9, 52.1, 0.2), 'Class C'), // Warsaw
      airspace('atlantic', squareRing(-30, 40, 1), 'Restricted'), // Mid-Atlantic
    ];
    const index = buildAirspaceRenderIndex(europe);
    const europeView: Bbox = { minLon: 5, maxLon: 25, minLat: 45, maxLat: 55 };
    const sel = selectVisibleAirspaces(index, europeView, false);
    expect(sel.zoomedOut).toBe(false);
    // CDG sits west of the view (lon 2.5) and atlantic is far west — both excluded.
    expect(sel.items.length).toBe(4);
    const ids = sel.items.map((i) => i.airspace.id).sort();
    expect(ids).toEqual(['fra', 'muc', 'vie', 'waw']);
  });

  it('respects the 300 cap when a dense region has thousands of airspaces', () => {
    // Simulate a "central Europe with many overlapping restricted areas"
    // scenario where the data set is enormous but the view is zoomed in.
    const many: Airspace[] = [];
    for (let i = 0; i < 1000; i++) {
      const lon = 5 + (i % 40) * 0.5; // spread over 5..25 lon
      const lat = 45 + Math.floor(i / 40) * 0.4; // spread over 45..55 lat
      many.push(airspace(`a${i}`, squareRing(lon, lat, 0.05), 'Restricted'));
    }
    const index = buildAirspaceRenderIndex(many);
    const europeView: Bbox = { minLon: 5, maxLon: 25, minLat: 45, maxLat: 55 };
    const sel = selectVisibleAirspaces(index, europeView, false);
    expect(sel.zoomedOut).toBe(false);
    // Cap is 300 — should clamp but never collapse to zero.
    expect(sel.items.length).toBe(AIRSPACE_RENDER_CAP);
    expect(sel.items.length).toBeGreaterThan(0);
  });
});
