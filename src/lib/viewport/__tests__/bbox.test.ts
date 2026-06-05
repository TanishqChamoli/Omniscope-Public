import { describe, it, expect } from 'vitest';
import {
  normalizeLon,
  haversineNm,
  lonSpanDeg,
  bboxContains,
  expandBbox,
  bboxCenter,
  deriveViewportGeometry,
  isDegenerateBbox,
  type Bbox,
} from '../bbox';
import { WHOLE_GLOBE_RADIUS_NM } from '../constants';

// ---------------------------------------------------------------------------
// normalizeLon
// ---------------------------------------------------------------------------

describe('normalizeLon', () => {
  it('leaves in-range values untouched', () => {
    expect(normalizeLon(0)).toBe(0);
    expect(normalizeLon(-179)).toBe(-179);
    expect(normalizeLon(179)).toBe(179);
  });

  it('wraps values beyond ±180', () => {
    expect(normalizeLon(190)).toBeCloseTo(-170, 6);
    expect(normalizeLon(-190)).toBeCloseTo(170, 6);
    expect(normalizeLon(540)).toBeCloseTo(180, 6);
  });
});

// ---------------------------------------------------------------------------
// haversineNm
// ---------------------------------------------------------------------------

describe('haversineNm', () => {
  it('is zero for identical points', () => {
    expect(haversineNm(40, -74, 40, -74)).toBeCloseTo(0, 6);
  });

  it('matches the ~60nm-per-degree-of-latitude rule', () => {
    // 1° of latitude ≈ 60 nm everywhere.
    expect(haversineNm(0, 0, 1, 0)).toBeGreaterThan(59);
    expect(haversineNm(0, 0, 1, 0)).toBeLessThan(61);
  });

  it('measures a known long-haul distance (JFK→LHR ≈ 3000nm)', () => {
    const nm = haversineNm(40.64, -73.78, 51.47, -0.45);
    expect(nm).toBeGreaterThan(2900);
    expect(nm).toBeLessThan(3100);
  });
});

// ---------------------------------------------------------------------------
// lonSpanDeg
// ---------------------------------------------------------------------------

describe('lonSpanDeg', () => {
  it('computes a simple span', () => {
    expect(lonSpanDeg({ minLat: 0, maxLat: 1, minLon: -10, maxLon: 10 })).toBe(20);
  });

  it('handles antimeridian-crossing boxes', () => {
    // 170 → -170 crosses the antimeridian: visible band is 20° wide.
    expect(lonSpanDeg({ minLat: 0, maxLat: 1, minLon: 170, maxLon: -170 })).toBe(20);
  });
});

// ---------------------------------------------------------------------------
// bboxContains
// ---------------------------------------------------------------------------

describe('bboxContains', () => {
  const box: Bbox = { minLat: 40, maxLat: 50, minLon: -10, maxLon: 10 };

  it('includes interior points', () => {
    expect(bboxContains(box, 45, 0)).toBe(true);
  });

  it('includes edge points (inclusive)', () => {
    expect(bboxContains(box, 40, -10)).toBe(true);
    expect(bboxContains(box, 50, 10)).toBe(true);
  });

  it('excludes points outside lat or lon', () => {
    expect(bboxContains(box, 39.9, 0)).toBe(false);
    expect(bboxContains(box, 45, 10.1)).toBe(false);
  });

  it('handles antimeridian-crossing boxes', () => {
    const wrap: Bbox = { minLat: 0, maxLat: 20, minLon: 170, maxLon: -170 };
    expect(bboxContains(wrap, 10, 175)).toBe(true);
    expect(bboxContains(wrap, 10, -175)).toBe(true);
    expect(bboxContains(wrap, 10, 0)).toBe(false);
    expect(bboxContains(wrap, 10, 160)).toBe(false);
  });

  it('normalizes the test point longitude', () => {
    expect(bboxContains(box, 45, 360)).toBe(true); // 360 → 0
  });
});

// ---------------------------------------------------------------------------
// expandBbox
// ---------------------------------------------------------------------------

describe('expandBbox', () => {
  it('grows the box by the given fraction on each side', () => {
    const out = expandBbox({ minLat: 40, maxLat: 50, minLon: -10, maxLon: 10 }, 0.2);
    expect(out.minLat).toBeCloseTo(38, 6); // 10° tall → +2 each side
    expect(out.maxLat).toBeCloseTo(52, 6);
    expect(out.minLon).toBeCloseTo(-14, 6); // 20° wide → +4 each side
    expect(out.maxLon).toBeCloseTo(14, 6);
  });

  it('clamps latitude to [-90, 90]', () => {
    const out = expandBbox({ minLat: -85, maxLat: 85, minLon: -10, maxLon: 10 }, 0.5);
    expect(out.minLat).toBe(-90);
    expect(out.maxLat).toBe(90);
  });

  it('collapses to the full longitude band when expansion exceeds a revolution', () => {
    const out = expandBbox({ minLat: 0, maxLat: 10, minLon: -170, maxLon: 170 }, 0.5);
    expect(out.minLon).toBe(-180);
    expect(out.maxLon).toBe(180);
  });

  it('does not mutate the input', () => {
    const src: Bbox = { minLat: 40, maxLat: 50, minLon: -10, maxLon: 10 };
    expandBbox(src, 0.2);
    expect(src).toEqual({ minLat: 40, maxLat: 50, minLon: -10, maxLon: 10 });
  });
});

// ---------------------------------------------------------------------------
// bboxCenter
// ---------------------------------------------------------------------------

describe('bboxCenter', () => {
  it('finds the center of a simple box', () => {
    const c = bboxCenter({ minLat: 40, maxLat: 50, minLon: -10, maxLon: 10 });
    expect(c.lat).toBeCloseTo(45, 6);
    expect(c.lon).toBeCloseTo(0, 6);
  });

  it('finds the center of an antimeridian-crossing box', () => {
    const c = bboxCenter({ minLat: 0, maxLat: 20, minLon: 170, maxLon: -170 });
    expect(c.lat).toBeCloseTo(10, 6);
    // center of [170,190] → 180 → normalized to 180
    expect(Math.abs(c.lon)).toBeCloseTo(180, 6);
  });
});

// ---------------------------------------------------------------------------
// deriveViewportGeometry
// ---------------------------------------------------------------------------

describe('deriveViewportGeometry', () => {
  it('derives a covering radius that reaches the expanded corners', () => {
    const bbox: Bbox = { minLat: 44, maxLat: 46, minLon: -1, maxLon: 1 };
    const geo = deriveViewportGeometry(bbox, 0.2);
    // The radius must reach the farthest expanded corner.
    const cornerNm = haversineNm(geo.center.lat, geo.center.lon, geo.fetchBbox.maxLat, geo.fetchBbox.maxLon);
    expect(geo.radiusNm).toBeGreaterThanOrEqual(cornerNm - 1e-6);
  });

  it('flags a small regional view as NOT whole-globe', () => {
    const geo = deriveViewportGeometry({ minLat: 44, maxLat: 46, minLon: -1, maxLon: 1 }, 0.2);
    expect(geo.wholeGlobe).toBe(false);
    expect(geo.radiusNm).toBeLessThan(WHOLE_GLOBE_RADIUS_NM);
  });

  it('flags a globe-spanning view as whole-globe', () => {
    const geo = deriveViewportGeometry({ minLat: -80, maxLat: 80, minLon: -170, maxLon: 170 }, 0.2);
    expect(geo.wholeGlobe).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// isDegenerateBbox — the fail-safe guard for cull/prune
// ---------------------------------------------------------------------------

describe('isDegenerateBbox', () => {
  it('treats null/undefined as degenerate (camera not settled yet → keep all)', () => {
    expect(isDegenerateBbox(null)).toBe(true);
    expect(isDegenerateBbox(undefined)).toBe(true);
  });

  it('treats a zero-area box as degenerate', () => {
    expect(isDegenerateBbox({ minLat: 0, maxLat: 0, minLon: 0, maxLon: 0 })).toBe(true);
  });

  it('treats an inverted latitude band as degenerate', () => {
    expect(isDegenerateBbox({ minLat: 50, maxLat: 40, minLon: -10, maxLon: 10 })).toBe(true);
  });

  it('treats a non-finite edge as degenerate', () => {
    expect(isDegenerateBbox({ minLat: 0, maxLat: NaN, minLon: -10, maxLon: 10 })).toBe(true);
    expect(isDegenerateBbox({ minLat: 0, maxLat: 10, minLon: -Infinity, maxLon: 10 })).toBe(true);
  });

  it('treats a zero-width longitude span as degenerate', () => {
    expect(isDegenerateBbox({ minLat: 40, maxLat: 50, minLon: 10, maxLon: 10 })).toBe(true);
  });

  it('accepts the whole-globe rectangle as a VALID (non-degenerate) box', () => {
    expect(isDegenerateBbox({ minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 })).toBe(false);
  });

  it('accepts a normal regional box', () => {
    expect(isDegenerateBbox({ minLat: 40, maxLat: 50, minLon: -10, maxLon: 10 })).toBe(false);
  });

  it('accepts an antimeridian-crossing box', () => {
    expect(isDegenerateBbox({ minLat: 0, maxLat: 20, minLon: 170, maxLon: -170 })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Regression: fail-SAFE cull/prune — an unknown/whole-globe bbox must NOT
// drop entities to empty. This guards the exact bug that hid flights & ships
// on initial load until a manual camera move.
// ---------------------------------------------------------------------------

describe('fail-safe cull/prune (regression)', () => {
  // Mirrors the cull decision used in FlightLayer/ShipLayer:
  //   cullBbox = (!loadAll && !wholeGlobe && !isDegenerateBbox(bbox)) ? bbox : null
  // and an entity is kept when `!cullBbox || isSelected || bboxContains(...)`.
  function cullBbox(opts: { bbox: Bbox | null; wholeGlobe: boolean; loadAll: boolean }): Bbox | null {
    const { bbox, wholeGlobe, loadAll } = opts;
    return !loadAll && !wholeGlobe && !isDegenerateBbox(bbox) ? bbox : null;
  }

  const entities = [
    { id: 'a', lat: 51, lon: 0 }, // London
    { id: 'b', lat: -33, lon: 151 }, // Sydney
    { id: 'c', lat: 35, lon: 139 }, // Tokyo
    { id: 'd', lat: 40, lon: -74 }, // New York
  ];

  function keptCount(cull: Bbox | null): number {
    return entities.filter((e) => !cull || bboxContains(cull, e.lat, e.lon)).length;
  }

  it('keeps ALL entities when the bbox is null (camera not settled)', () => {
    const cull = cullBbox({ bbox: null, wholeGlobe: true, loadAll: false });
    expect(cull).toBeNull();
    expect(keptCount(cull)).toBe(entities.length);
  });

  it('keeps ALL entities when zoomed out to whole-globe', () => {
    // Even with a valid wide bbox present, wholeGlobe short-circuits the cull.
    const wide: Bbox = { minLat: -85, maxLat: 85, minLon: -179, maxLon: 179 };
    const cull = cullBbox({ bbox: wide, wholeGlobe: true, loadAll: false });
    expect(cull).toBeNull();
    expect(keptCount(cull)).toBe(entities.length);
  });

  it('keeps ALL entities when the bbox is degenerate (zero area)', () => {
    const cull = cullBbox({ bbox: { minLat: 0, maxLat: 0, minLon: 0, maxLon: 0 }, wholeGlobe: false, loadAll: false });
    expect(cull).toBeNull();
    expect(keptCount(cull)).toBe(entities.length);
  });

  it('keeps ALL entities when loadAllGlobally is on', () => {
    const regional: Bbox = { minLat: 50, maxLat: 52, minLon: -1, maxLon: 1 };
    const cull = cullBbox({ bbox: regional, wholeGlobe: false, loadAll: true });
    expect(cull).toBeNull();
    expect(keptCount(cull)).toBe(entities.length);
  });

  it('DOES cull to the view when a valid in-view bbox is present and loadAll is off', () => {
    const london: Bbox = { minLat: 50, maxLat: 52, minLon: -1, maxLon: 1 };
    const cull = cullBbox({ bbox: london, wholeGlobe: false, loadAll: false });
    expect(cull).not.toBeNull();
    // Only London ('a') falls inside this regional box.
    expect(keptCount(cull)).toBe(1);
  });

  it('whole-globe view derives a valid (non-degenerate) bbox', () => {
    const geo = deriveViewportGeometry({ minLat: -80, maxLat: 80, minLon: -170, maxLon: 170 }, 0.2);
    expect(geo.wholeGlobe).toBe(true);
    expect(isDegenerateBbox(geo.bbox)).toBe(false);
  });
});
