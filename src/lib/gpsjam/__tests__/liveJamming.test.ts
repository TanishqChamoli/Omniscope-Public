import { describe, it, expect } from 'vitest';
import { latLngToCell } from 'h3-js';
import {
  classifyIntegrity,
  aggregateJammingWindows,
  liveRowToHex,
  LIVE_MIN_AIRCRAFT,
  LIVE_BAD_PCT_THRESHOLD,
  type IntegritySample,
  type LiveJammingHexRow,
} from '../types';

// These pure primitives are the canonical spec for live GPS-jamming detection.
// proxy/db/jammingCollector.mjs mirrors classifyIntegrity / aggregation independently
// (it can't import from src/), so testing them here guards both implementations.

describe('live-detection thresholds', () => {
  it('match the documented collector constants', () => {
    expect(LIVE_MIN_AIRCRAFT).toBe(5);
    expect(LIVE_BAD_PCT_THRESHOLD).toBe(0.3);
  });
});

describe('classifyIntegrity', () => {
  it('flags nic === 0 as bad (position integrity lost)', () => {
    expect(classifyIntegrity(0, 9)).toBe('bad');
    expect(classifyIntegrity(0, null)).toBe('bad');
  });

  it('flags nacP <= 4 as bad (degraded position accuracy)', () => {
    expect(classifyIntegrity(8, 4)).toBe('bad');
    expect(classifyIntegrity(8, 3)).toBe('bad');
    expect(classifyIntegrity(8, 0)).toBe('bad');
  });

  it('treats healthy integrity as good', () => {
    expect(classifyIntegrity(8, 9)).toBe('good');
    expect(classifyIntegrity(7, 5)).toBe('good');
    expect(classifyIntegrity(11, 11)).toBe('good');
  });

  it('returns null when neither field is present', () => {
    expect(classifyIntegrity(null, null)).toBeNull();
    expect(classifyIntegrity(undefined, undefined)).toBeNull();
    expect(classifyIntegrity(null, undefined)).toBeNull();
  });

  it('classifies on whichever single field is present', () => {
    expect(classifyIntegrity(5, null)).toBe('good'); // nic present, healthy
    expect(classifyIntegrity(0, null)).toBe('bad'); // nic present, lost
    expect(classifyIntegrity(null, 9)).toBe('good'); // nacP present, healthy
    expect(classifyIntegrity(null, 4)).toBe('bad'); // nacP present, degraded
  });

  it('is bad if EITHER field is bad (OR semantics)', () => {
    expect(classifyIntegrity(0, 9)).toBe('bad'); // nic lost, nacP fine
    expect(classifyIntegrity(8, 4)).toBe('bad'); // nic fine, nacP degraded
  });

  it('ignores non-finite values', () => {
    expect(classifyIntegrity(NaN, NaN)).toBeNull();
    expect(classifyIntegrity(NaN, 9)).toBe('good'); // only nacP usable, healthy
    expect(classifyIntegrity(8, NaN)).toBe('good'); // only nic usable, healthy
  });
});

describe('aggregateJammingWindows', () => {
  // Real res-4 cells so the grouping is exercised on genuine H3 indexes.
  const hexA = latLngToCell(40, -100, 4); // over the USA
  const hexB = latLngToCell(50, 30, 4); // over eastern Europe

  function makeSamples(hex: string, bad: number, good: number): IntegritySample[] {
    const out: IntegritySample[] = [];
    for (let i = 0; i < bad; i++) out.push({ hex, nic: 0, nacP: 9 }); // bad via nic
    for (let i = 0; i < good; i++) out.push({ hex, nic: 8, nacP: 9 }); // good
    return out;
  }

  it('returns [] for no samples', () => {
    expect(aggregateJammingWindows([])).toEqual([]);
  });

  it('drops hexes below the minimum aircraft count', () => {
    // 4 aircraft (< 5), all bad — not enough data to trust.
    expect(aggregateJammingWindows(makeSamples(hexA, 4, 0))).toEqual([]);
  });

  it('drops hexes exactly at the bad_pct threshold (strictly greater required)', () => {
    // 10 aircraft, 3 bad => badPct 0.3 exactly => excluded (> 0.3 required).
    expect(aggregateJammingWindows(makeSamples(hexA, 3, 7))).toEqual([]);
  });

  it('includes hexes just above the threshold with enough aircraft', () => {
    // 10 aircraft, 4 bad => badPct 0.4 > 0.3, total 10 >= 5 => included.
    const result = aggregateJammingWindows(makeSamples(hexA, 4, 6));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ hex: hexA, goodCount: 6, badCount: 4 });
    expect(result[0]!.badPct).toBeCloseTo(0.4, 5);
  });

  it('includes a hex at exactly the minimum aircraft count', () => {
    // 5 aircraft (== LIVE_MIN_AIRCRAFT), 4 bad => badPct 0.8 => included.
    const result = aggregateJammingWindows(makeSamples(hexA, 4, 1));
    expect(result).toHaveLength(1);
    expect(result[0]!.goodCount + result[0]!.badCount).toBe(5);
  });

  it('aggregates multiple hexes independently', () => {
    const result = aggregateJammingWindows([
      ...makeSamples(hexA, 4, 1), // 5 total, badPct 0.8 => included
      ...makeSamples(hexB, 1, 9), // 10 total, badPct 0.1 => excluded
    ]);
    expect(result).toHaveLength(1);
    expect(result[0]!.hex).toBe(hexA);
  });

  it('skips unclassifiable samples (both fields null) from the counts', () => {
    const mixed: IntegritySample[] = [
      ...makeSamples(hexA, 4, 2), // 6 classified, 4 bad
      { hex: hexA, nic: null, nacP: null }, // skipped
      { hex: hexA, nic: null, nacP: null }, // skipped
    ];
    const result = aggregateJammingWindows(mixed);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ goodCount: 2, badCount: 4 });
    // Total counted is 6, not 8 — the null samples never inflate the denominator.
    expect(result[0]!.goodCount + result[0]!.badCount).toBe(6);
  });

  it('honors custom thresholds', () => {
    // 5 aircraft, 1 bad => badPct 0.2: excluded by default, included if threshold lowered.
    const lo = aggregateJammingWindows(makeSamples(hexA, 1, 4), { badPctThreshold: 0.1 });
    expect(lo).toHaveLength(1);
    const hi = aggregateJammingWindows(makeSamples(hexA, 1, 4), { badPctThreshold: 0.5 });
    expect(hi).toEqual([]);
    // Raising the aircraft floor excludes an otherwise-jammed hex.
    const strict = aggregateJammingWindows(makeSamples(hexA, 4, 1), { minAircraft: 6 });
    expect(strict).toEqual([]);
  });
});

describe('liveRowToHex', () => {
  const validHex = latLngToCell(48.5, 38.0, 4);

  function makeRow(overrides: Partial<LiveJammingHexRow> = {}): LiveJammingHexRow {
    return {
      hex: validHex,
      badPct: 42.5,
      goodCount: 3,
      badCount: 7,
      windowStart: '2026-05-30T10:00:00.000Z',
      windowEnd: '2026-05-30T10:15:00.000Z',
      ...overrides,
    };
  }

  it('maps a valid row to a GpsJamHex, passing badPct through as a percentage', () => {
    const hex = liveRowToHex(makeRow());
    expect(hex).not.toBeNull();
    expect(hex!.h3Index).toBe(validHex);
    // badPct is already a percentage from the API — must NOT be re-scaled.
    expect(hex!.badPct).toBe(42.5);
  });

  it('produces a non-empty polygon boundary', () => {
    const hex = liveRowToHex(makeRow())!;
    expect(Array.isArray(hex.boundary)).toBe(true);
    expect(hex.boundary.length).toBeGreaterThanOrEqual(5); // res-4 hexagon (6-7 verts)
    for (const [lng, lat] of hex.boundary) {
      expect(lng).toBeGreaterThanOrEqual(-180);
      expect(lng).toBeLessThanOrEqual(180);
      expect(lat).toBeGreaterThanOrEqual(-90);
      expect(lat).toBeLessThanOrEqual(90);
    }
  });

  it('returns boundary in [lng, lat] (GeoJSON) order, not [lat, lng]', () => {
    const hex = liveRowToHex(makeRow())!;
    const avgLng = hex.boundary.reduce((s, [lng]) => s + lng, 0) / hex.boundary.length;
    const avgLat = hex.boundary.reduce((s, [, lat]) => s + lat, 0) / hex.boundary.length;
    // Cell built at lat=48.5, lng=38.0 → first coord ≈ lng (38), second ≈ lat (48.5).
    expect(avgLng).toBeCloseTo(38.0, 0);
    expect(avgLat).toBeCloseTo(48.5, 0);
  });

  it('returns null for an invalid H3 index', () => {
    expect(liveRowToHex(makeRow({ hex: 'not-a-cell' }))).toBeNull();
    expect(liveRowToHex(makeRow({ hex: '' }))).toBeNull();
  });
});
