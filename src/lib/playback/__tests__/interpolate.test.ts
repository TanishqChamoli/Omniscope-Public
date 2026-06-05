/**
 * Unit tests for src/lib/playback/interpolate.ts
 *
 * All functions under test are pure — no React, no network, no DOM.
 */

import { describe, it, expect } from 'vitest';
import {
  lerpLon,
  interpolateFlightPoint,
  interpolateShipPoint,
  buildFlightPositionsAt,
  buildShipPositionsAt,
  mergeFlightTracks,
  mergeShipTracks,
} from '../interpolate';
import type { FlightWindowPoint, ShipWindowPoint } from '../types';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function fp(
  ts: number,
  lat: number,
  lon: number,
  alt: number | null = null,
  gs: number | null = null,
  track: number | null = null,
): FlightWindowPoint {
  return { ts, lat, lon, alt, gs, track };
}

function sp(
  ts: number,
  lat: number,
  lon: number,
  sog: number | null = null,
  heading: number | null = null,
): ShipWindowPoint {
  return { ts, lat, lon, sog, heading };
}

// ---------------------------------------------------------------------------
// lerpLon — antimeridian-safe longitude interpolation
// ---------------------------------------------------------------------------

describe('lerpLon', () => {
  it('interpolates normally when no wrap is needed', () => {
    expect(lerpLon(0, 20, 0.5)).toBeCloseTo(10);
    expect(lerpLon(-10, 10, 0.5)).toBeCloseTo(0);
    expect(lerpLon(100, 120, 0.25)).toBeCloseTo(105);
  });

  it('returns a (the start) when t = 0', () => {
    expect(lerpLon(30, 60, 0)).toBeCloseTo(30);
  });

  it('returns b (the end) when t = 1', () => {
    expect(lerpLon(30, 60, 1)).toBeCloseTo(60);
  });

  it('crosses the antimeridian eastward (170 → −170) via the short arc', () => {
    // Short arc goes through 180°; midpoint should be ≈ ±180
    const mid = lerpLon(170, -170, 0.5);
    expect(Math.abs(mid)).toBeCloseTo(180, 3);
  });

  it('crosses the antimeridian westward (−170 → 170) via the short arc', () => {
    const mid = lerpLon(-170, 170, 0.5);
    expect(Math.abs(mid)).toBeCloseTo(180, 3);
  });

  it('does not wrap when the arc is already short and stays within ±180', () => {
    // 0° → 90°: clearly does not need wrap
    expect(lerpLon(0, 90, 0.5)).toBeCloseTo(45);
  });

  it('a quarter-step from 170 → −170 (short arc) lands near 175°', () => {
    // t=0.25: should advance 25% of the 20° short arc → 175
    const result = lerpLon(170, -170, 0.25);
    expect(result).toBeCloseTo(175, 1);
  });

  it('result is always normalised to (−180, 180]', () => {
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const r = lerpLon(150, -150, t);
      expect(r).toBeGreaterThan(-180);
      expect(r).toBeLessThanOrEqual(180);
    }
  });
});

// ---------------------------------------------------------------------------
// interpolateFlightPoint
// ---------------------------------------------------------------------------

describe('interpolateFlightPoint', () => {
  it('returns null for an empty points array', () => {
    expect(interpolateFlightPoint([], 1000)).toBeNull();
  });

  it('returns null before first.ts, clamps to point at/after first.ts (single point)', () => {
    const pts = [fp(5000, 48, -3, 10000, 450, 270)];
    // t < first.ts → null (ghost-billboard guard, see e46eef2)
    expect(interpolateFlightPoint(pts, 0)).toBeNull();
    // t === first.ts (= last.ts) → back-clamp to last
    expect(interpolateFlightPoint(pts, 5000)!.lat).toBe(48);
    // t > last.ts → back-clamp to last
    expect(interpolateFlightPoint(pts, 99999)!.lat).toBe(48);
  });

  it('returns null when t < first.ts (ghost-billboard guard)', () => {
    const pts = [fp(1000, 51, 0), fp(2000, 52, 1)];
    expect(interpolateFlightPoint(pts, 500)).toBeNull();
  });

  it('clamps to last point when t > last.ts', () => {
    const pts = [fp(1000, 51, 0), fp(2000, 52, 1)];
    const pos = interpolateFlightPoint(pts, 9999);
    expect(pos!.lat).toBe(52);
    expect(pos!.lon).toBe(1);
  });

  it('returns exact values at t = first.ts', () => {
    const pts = [fp(1000, 51, 5, 8000, 400, 90), fp(2000, 52, 6)];
    const pos = interpolateFlightPoint(pts, 1000)!;
    expect(pos.lat).toBeCloseTo(51);
    expect(pos.lon).toBeCloseTo(5);
    expect(pos.alt).toBe(8000);
    expect(pos.gs).toBe(400);
    expect(pos.track).toBe(90);
  });

  it('returns exact values at t = last.ts', () => {
    const pts = [fp(1000, 51, 5), fp(2000, 52, 6, 9000, 420, 180)];
    const pos = interpolateFlightPoint(pts, 2000)!;
    expect(pos.lat).toBeCloseTo(52);
    expect(pos.alt).toBe(9000);
  });

  it('linearly interpolates position at midpoint', () => {
    const pts = [fp(1000, 50, 10), fp(3000, 52, 14)];
    const pos = interpolateFlightPoint(pts, 2000)!; // α = 0.5
    expect(pos.lat).toBeCloseTo(51);
    expect(pos.lon).toBeCloseTo(12);
  });

  it('linearly interpolates all numeric optional fields', () => {
    const pts = [
      fp(0,    50, 10, 1000, 200, 90),
      fp(2000, 52, 14, 1200, 220, 100),
    ];
    const pos = interpolateFlightPoint(pts, 1000)!; // α = 0.5
    expect(pos.alt).toBeCloseTo(1100);
    expect(pos.gs).toBeCloseTo(210);
    expect(pos.track).toBeCloseTo(95);
  });

  it('returns null optional fields when both bracket points have null', () => {
    const pts = [fp(0, 0, 0), fp(2000, 10, 10)];
    const pos = interpolateFlightPoint(pts, 1000)!;
    expect(pos.alt).toBeNull();
    expect(pos.gs).toBeNull();
    expect(pos.track).toBeNull();
  });

  it('falls back to the non-null value when only one bracket has it', () => {
    const pts = [fp(0, 0, 0, 5000, null, null), fp(2000, 10, 10, null, null, null)];
    const pos = interpolateFlightPoint(pts, 1000)!;
    // p0.alt = 5000, p1.alt = null → return p0.alt
    expect(pos.alt).toBe(5000);
  });

  it('handles antimeridian crossing (lon 170 → −170)', () => {
    const pts = [fp(0, 60, 170), fp(2000, 60, -170)];
    const mid = interpolateFlightPoint(pts, 1000)!;
    // Short arc through 180°: midpoint should be ≈ ±180
    expect(Math.abs(mid.lon)).toBeCloseTo(180, 3);
    // Lat stays constant
    expect(mid.lat).toBeCloseTo(60);
  });

  it('handles many points — correct bracket found via binary search', () => {
    // 10 evenly-spaced points: ts = 0, 100, 200, ..., 900
    const pts: FlightWindowPoint[] = Array.from({ length: 10 }, (_, i) =>
      fp(i * 100, i, i * 2, i * 10, null, null),
    );
    // t = 350 → between index 3 (ts=300, lat=3) and index 4 (ts=400, lat=4)
    const pos = interpolateFlightPoint(pts, 350)!;
    expect(pos.lat).toBeCloseTo(3.5);
    expect(pos.lon).toBeCloseTo(7);
    expect(pos.alt).toBeCloseTo(35);
  });
});

// ---------------------------------------------------------------------------
// interpolateShipPoint
// ---------------------------------------------------------------------------

describe('interpolateShipPoint', () => {
  it('returns null for an empty points array', () => {
    expect(interpolateShipPoint([], 0)).toBeNull();
  });

  it('returns null when t < first.ts (ghost-billboard guard)', () => {
    const pts = [sp(1000, 5, 10, 8, 270)];
    expect(interpolateShipPoint(pts, 0)).toBeNull();
  });

  it('linearly interpolates sog and heading', () => {
    const pts = [sp(0, 0, 0, 10, 90), sp(1000, 1, 1, 12, 95)];
    const pos = interpolateShipPoint(pts, 500)!;
    expect(pos.lat).toBeCloseTo(0.5);
    expect(pos.lon).toBeCloseTo(0.5);
    expect(pos.sog).toBeCloseTo(11);
    expect(pos.heading).toBeCloseTo(92.5);
  });

  it('handles antimeridian crossing for ships', () => {
    const pts = [sp(0, 0, 175), sp(2000, 0, -175)];
    const mid = interpolateShipPoint(pts, 1000)!;
    expect(Math.abs(mid.lon)).toBeCloseTo(180, 3);
  });
});

// ---------------------------------------------------------------------------
// buildFlightPositionsAt
// ---------------------------------------------------------------------------

describe('buildFlightPositionsAt', () => {
  it('returns empty array when tracks is empty', () => {
    expect(buildFlightPositionsAt([], 0)).toHaveLength(0);
  });

  it('skips tracks with zero points', () => {
    const tracks = [
      { hex: 'abc', points: [] },
      { hex: 'def', points: [fp(1000, 51, 0)] },
    ];
    const positions = buildFlightPositionsAt(tracks, 1000);
    expect(positions).toHaveLength(1);
    expect(positions[0]!.id).toBe('def');
  });

  it('returns one position per non-empty track with correct id and kind', () => {
    const tracks = [
      { hex: 'aaa111', points: [fp(1000, 51, 0)] },
      { hex: 'bbb222', points: [fp(1000, 52, 1)] },
    ];
    const positions = buildFlightPositionsAt(tracks, 1000);
    expect(positions).toHaveLength(2);
    expect(positions[0]!.id).toBe('aaa111');
    expect(positions[0]!.kind).toBe('flight');
    expect(positions[1]!.id).toBe('bbb222');
    expect(positions[1]!.kind).toBe('flight');
  });

  it('interpolates positions correctly', () => {
    const tracks = [
      { hex: 'xyz', points: [fp(0, 50, 10), fp(2000, 52, 14)] },
    ];
    const positions = buildFlightPositionsAt(tracks, 1000);
    expect(positions[0]!.lat).toBeCloseTo(51);
    expect(positions[0]!.lon).toBeCloseTo(12);
  });

  it('threads callsign from track into the interpolated position', () => {
    const tracks = [
      { hex: 'abc123', callsign: 'BAW202', points: [fp(1000, 51, 0)] },
    ];
    const positions = buildFlightPositionsAt(tracks, 1000);
    expect(positions[0]!.callsign).toBe('BAW202');
  });

  it('threads dbFlags from track into the interpolated position', () => {
    const tracks = [
      { hex: 'mil001', dbFlags: 1, points: [fp(1000, 51, 0)] },
      { hex: 'int002', dbFlags: 2, points: [fp(1000, 52, 1)] },
      { hex: 'nor003', dbFlags: 0, points: [fp(1000, 53, 2)] },
    ];
    const positions = buildFlightPositionsAt(tracks, 1000);
    expect(positions[0]!.dbFlags).toBe(1);
    expect(positions[1]!.dbFlags).toBe(2);
    expect(positions[2]!.dbFlags).toBe(0);
  });

  it('sets callsign and dbFlags to undefined when absent from track', () => {
    const tracks = [{ hex: 'abc', points: [fp(1000, 51, 0)] }];
    const positions = buildFlightPositionsAt(tracks, 1000);
    expect(positions[0]!.callsign).toBeUndefined();
    expect(positions[0]!.dbFlags).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// buildShipPositionsAt
// ---------------------------------------------------------------------------

describe('buildShipPositionsAt', () => {
  it('returns empty array when tracks is empty', () => {
    expect(buildShipPositionsAt([], 0)).toHaveLength(0);
  });

  it('returns positions with kind "ship"', () => {
    const tracks = [
      { mmsi: '123456789', points: [sp(1000, 10, 20, 5, 90)] },
    ];
    const positions = buildShipPositionsAt(tracks, 1000);
    expect(positions).toHaveLength(1);
    expect(positions[0]!.id).toBe('123456789');
    expect(positions[0]!.kind).toBe('ship');
    expect(positions[0]!.sog).toBe(5);
    expect(positions[0]!.heading).toBe(90);
  });

  it('threads name from track into the interpolated position', () => {
    const tracks = [
      { mmsi: '123456789', name: 'EVER GIVEN', points: [sp(1000, 10, 20)] },
    ];
    const positions = buildShipPositionsAt(tracks, 1000);
    expect(positions[0]!.name).toBe('EVER GIVEN');
  });

  it('sets name to undefined when absent from track', () => {
    const tracks = [{ mmsi: '999888777', points: [sp(1000, 0, 0)] }];
    const positions = buildShipPositionsAt(tracks, 1000);
    expect(positions[0]!.name).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// mergeFlightTracks — cross-window continuous track merge
// ---------------------------------------------------------------------------

describe('mergeFlightTracks', () => {
  it('returns empty array when windowSets is empty', () => {
    expect(mergeFlightTracks([])).toHaveLength(0);
  });

  it('returns empty array when all window sets are empty', () => {
    expect(mergeFlightTracks([[], [], []])).toHaveLength(0);
  });

  it('passes through a single-window set unchanged', () => {
    const win0 = [{ hex: 'abc', points: [fp(1000, 51, 0), fp(2000, 52, 1)] }];
    const merged = mergeFlightTracks([win0]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.hex).toBe('abc');
    expect(merged[0]!.points).toHaveLength(2);
  });

  it('merges two windows for the same entity into a continuous sorted track', () => {
    // Window 0: entity at t=1000 and t=2000
    const win0 = [{ hex: 'abc', points: [fp(1000, 50, 10), fp(2000, 51, 11)] }];
    // Window 1: same entity continues at t=3000 and t=4000
    const win1 = [{ hex: 'abc', points: [fp(3000, 52, 12), fp(4000, 53, 13)] }];

    const merged = mergeFlightTracks([win0, win1]);
    expect(merged).toHaveLength(1);
    const pts = merged[0]!.points;
    expect(pts).toHaveLength(4);
    expect(pts.map((p) => p.ts)).toEqual([1000, 2000, 3000, 4000]);
  });

  it('allows smooth interpolation across a window seam', () => {
    // Boundary at t=3000; window 0 ends at t=2800, window 1 starts at t=3200.
    // Without merging, interpolation at t=3000 clamps to the last known position.
    // With merging, t=3000 is bracketed by [2800, 3200] → smooth result.
    const win0 = [{ hex: 'flight1', points: [fp(0, 50, 10), fp(2800, 50.28, 10.28)] }];
    const win1 = [{ hex: 'flight1', points: [fp(3200, 50.72, 10.72), fp(6000, 51, 11)] }];

    const merged = mergeFlightTracks([win0, win1]);
    const mergedTrack = merged[0]!;

    // Interpolate at the seam: t=3000 is between p[2800] and p[3200]
    const pos = buildFlightPositionsAt([mergedTrack], 3000);
    expect(pos).toHaveLength(1);
    // α = (3000 − 2800) / (3200 − 2800) = 0.5 → midpoint of lat range
    expect(pos[0]!.lat).toBeCloseTo(0.5 * (50.28 + 50.72));
    expect(pos[0]!.lon).toBeCloseTo(0.5 * (10.28 + 10.72));
  });

  it('deduplicates points with the same ts across windows', () => {
    // Boundary overlap: win0 last point and win1 first point share ts=3000
    const win0 = [{ hex: 'abc', points: [fp(1000, 50, 10), fp(3000, 51, 11)] }];
    const win1 = [{ hex: 'abc', points: [fp(3000, 51, 11), fp(5000, 52, 12)] }];

    const merged = mergeFlightTracks([win0, win1]);
    expect(merged[0]!.points).toHaveLength(3);
    expect(merged[0]!.points.map((p) => p.ts)).toEqual([1000, 3000, 5000]);
  });

  it('produces one entry per unique entity across windows', () => {
    // Two entities: abc appears in both windows, xyz only in win1
    const win0 = [{ hex: 'abc', points: [fp(1000, 50, 10)] }];
    const win1 = [
      { hex: 'abc', points: [fp(2000, 51, 11)] },
      { hex: 'xyz', points: [fp(2000, 40, 20)] },
    ];

    const merged = mergeFlightTracks([win0, win1]);
    expect(merged).toHaveLength(2);
    const ids = merged.map((t) => t.hex).sort();
    expect(ids).toEqual(['abc', 'xyz']);

    const abcMerged = merged.find((t) => t.hex === 'abc')!;
    expect(abcMerged.points).toHaveLength(2);
  });

  it('takes callsign and dbFlags from the first window that has them', () => {
    const win0 = [{ hex: 'abc', callsign: null, dbFlags: undefined, points: [fp(1000, 50, 10)] }];
    const win1 = [{ hex: 'abc', callsign: 'BAW202', dbFlags: 1, points: [fp(2000, 51, 11)] }];
    const win2 = [{ hex: 'abc', callsign: 'OTHER', dbFlags: 2, points: [fp(3000, 52, 12)] }];

    const merged = mergeFlightTracks([win0, win1, win2]);
    expect(merged[0]!.callsign).toBe('BAW202'); // first non-null wins
    expect(merged[0]!.dbFlags).toBe(1);
  });

  it('handles three windows (prev + current + next) — the standard rolling buffer', () => {
    const wMs = 600_000; // 10 min
    const base = Date.UTC(2026, 4, 30, 0, 0, 0);
    const prevWin = [{ hex: 'f1', points: [fp(base,           48.0, 2.0), fp(base + wMs - 1000, 48.9, 2.9)] }];
    const currWin = [{ hex: 'f1', points: [fp(base + wMs,     49.0, 3.0), fp(base + 2 * wMs - 1000, 49.9, 3.9)] }];
    const nextWin = [{ hex: 'f1', points: [fp(base + 2 * wMs, 50.0, 4.0), fp(base + 3 * wMs - 1000, 50.9, 4.9)] }];

    const merged = mergeFlightTracks([prevWin, currWin, nextWin]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.points).toHaveLength(6);
    // Smooth interpolation at the first seam
    const atFirstSeam = buildFlightPositionsAt(merged, base + wMs);
    expect(atFirstSeam[0]!.lat).toBeCloseTo(49.0); // exactly at the window-1 first point
    // Smooth interpolation at the second seam
    const atSecondSeam = buildFlightPositionsAt(merged, base + 2 * wMs);
    expect(atSecondSeam[0]!.lat).toBeCloseTo(50.0);
  });
});

// ---------------------------------------------------------------------------
// mergeShipTracks — cross-window continuous track merge
// ---------------------------------------------------------------------------

describe('mergeShipTracks', () => {
  it('returns empty array when windowSets is empty', () => {
    expect(mergeShipTracks([])).toHaveLength(0);
  });

  it('merges two windows for the same vessel into a continuous sorted track', () => {
    const win0 = [{ mmsi: '123456789', name: 'EVER GIVEN', points: [sp(1000, 5, 10, 8, 270), sp(2000, 5.1, 10.1, 8, 270)] }];
    const win1 = [{ mmsi: '123456789', name: null, points: [sp(3000, 5.2, 10.2, 9, 271), sp(4000, 5.3, 10.3, 9, 272)] }];

    const merged = mergeShipTracks([win0, win1]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.mmsi).toBe('123456789');
    expect(merged[0]!.name).toBe('EVER GIVEN'); // first non-null wins
    expect(merged[0]!.points).toHaveLength(4);
    expect(merged[0]!.points.map((p) => p.ts)).toEqual([1000, 2000, 3000, 4000]);
  });

  it('allows smooth interpolation across a ship window seam', () => {
    // Same pattern as the flight seam test — brackets at 2800 and 3200
    const win0 = [{ mmsi: '999', points: [sp(0, 5, 10), sp(2800, 5.28, 10.28)] }];
    const win1 = [{ mmsi: '999', points: [sp(3200, 5.72, 10.72), sp(6000, 6, 11)] }];

    const merged = mergeShipTracks([win0, win1]);
    const pos = buildShipPositionsAt(merged, 3000);
    expect(pos).toHaveLength(1);
    // α = 0.5 → midpoint
    expect(pos[0]!.lat).toBeCloseTo(0.5 * (5.28 + 5.72));
    expect(pos[0]!.lon).toBeCloseTo(0.5 * (10.28 + 10.72));
  });

  it('deduplicates boundary points shared by adjacent windows', () => {
    const win0 = [{ mmsi: '111', points: [sp(1000, 0, 0), sp(3000, 1, 1)] }];
    const win1 = [{ mmsi: '111', points: [sp(3000, 1, 1), sp(5000, 2, 2)] }];
    const merged = mergeShipTracks([win0, win1]);
    expect(merged[0]!.points).toHaveLength(3);
  });

  it('produces one entry per unique vessel', () => {
    const win0 = [{ mmsi: 'A', points: [sp(1000, 0, 0)] }];
    const win1 = [
      { mmsi: 'A', points: [sp(2000, 1, 1)] },
      { mmsi: 'B', points: [sp(2000, 2, 2)] },
    ];
    const merged = mergeShipTracks([win0, win1]);
    expect(merged).toHaveLength(2);
    const mmsis = merged.map((t) => t.mmsi).sort();
    expect(mmsis).toEqual(['A', 'B']);
  });

  it('threads shipTypeCode from the first window that has it', () => {
    const win0 = [{ mmsi: 'T1', name: null, shipTypeCode: null, points: [sp(1000, 5, 10)] }];
    const win1 = [{ mmsi: 'T1', name: 'EVER GIVEN', shipTypeCode: 70, points: [sp(2000, 5.1, 10.1)] }];
    const win2 = [{ mmsi: 'T1', name: null, shipTypeCode: 79, points: [sp(3000, 5.2, 10.2)] }];

    const merged = mergeShipTracks([win0, win1, win2]);
    expect(merged[0]!.shipTypeCode).toBe(70); // first non-null wins
  });

  it('carries shipTypeCode undefined when absent from all windows', () => {
    const win0 = [{ mmsi: 'T2', points: [sp(1000, 5, 10)] }];
    const merged = mergeShipTracks([win0]);
    expect(merged[0]!.shipTypeCode).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// shipTypeCode threading through buildShipPositionsAt
// ---------------------------------------------------------------------------

describe('buildShipPositionsAt — shipTypeCode threading', () => {
  it('threads shipTypeCode into the interpolated position', () => {
    const tracks = [
      { mmsi: '111222333', shipTypeCode: 70, points: [sp(1000, 10, 20, 5, 90)] },
    ];
    const positions = buildShipPositionsAt(tracks, 1000);
    expect(positions[0]!.shipTypeCode).toBe(70);
  });

  it('threads null shipTypeCode when set on the track', () => {
    const tracks = [{ mmsi: '444555666', shipTypeCode: null, points: [sp(1000, 10, 20)] }];
    const positions = buildShipPositionsAt(tracks, 1000);
    expect(positions[0]!.shipTypeCode).toBeNull();
  });

  it('threads undefined shipTypeCode when absent from track', () => {
    const tracks = [{ mmsi: '777888999', points: [sp(1000, 10, 20)] }];
    const positions = buildShipPositionsAt(tracks, 1000);
    expect(positions[0]!.shipTypeCode).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Playback ship-type filter gating
// These tests verify the filter logic used in PlaybackLayer without
// instantiating any React / Cesium components.
// ---------------------------------------------------------------------------

import { classifyShipTypeFromCode } from '@/lib/ships/types';
import type { ShipType } from '@/lib/ships/types';
import { ALL_SHIP_TYPES } from '@/lib/ships/types';

describe('playback ship-type filter gating', () => {
  /** Build an allTrue shipTypeFilters record (mirrors the store default). */
  function allTrue(): Record<ShipType, boolean> {
    return Object.fromEntries(ALL_SHIP_TYPES.map((t) => [t, true])) as Record<ShipType, boolean>;
  }

  it('ships whose type is enabled pass the filter', () => {
    const filters = allTrue();
    // cargo vessel (type code 70)
    const shipType = classifyShipTypeFromCode(70);
    expect(filters[shipType]).toBe(true);
  });

  it('ships whose type is disabled are gated out', () => {
    const filters = allTrue();
    filters['cargo'] = false;

    const cargoType    = classifyShipTypeFromCode(70); // → 'cargo'
    const tankerType   = classifyShipTypeFromCode(80); // → 'tanker'
    expect(filters[cargoType]).toBe(false);  // cargo should be hidden
    expect(filters[tankerType]).toBe(true);  // tanker still visible
  });

  it('disabling military hides military vessels (code 35 and 55)', () => {
    const filters = allTrue();
    filters['military'] = false;
    expect(filters[classifyShipTypeFromCode(35)]).toBe(false);
    expect(filters[classifyShipTypeFromCode(55)]).toBe(false);
  });

  it('disabling other hides vessels with unknown/null type code', () => {
    const filters = allTrue();
    filters['other'] = false;
    expect(filters[classifyShipTypeFromCode(null)]).toBe(false);
    expect(filters[classifyShipTypeFromCode(0)]).toBe(false);
    expect(filters[classifyShipTypeFromCode(99)]).toBe(false);
  });

  it('classifyShipTypeFromCode agrees with all ShipType buckets end-to-end', () => {
    // Spot-check one representative code per bucket.
    const cases: Array<[number | null, ShipType]> = [
      [70,   'cargo'],
      [80,   'tanker'],
      [60,   'passenger'],
      [30,   'fishing'],
      [52,   'tug'],
      [35,   'military'],
      [36,   'sailing'],
      [37,   'pleasure'],
      [40,   'hsc'],
      [null, 'other'],
    ];
    for (const [code, expected] of cases) {
      expect(classifyShipTypeFromCode(code), `code ${code}`).toBe(expected);
    }
  });
});
