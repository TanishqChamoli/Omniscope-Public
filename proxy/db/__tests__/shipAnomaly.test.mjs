// @vitest-environment node
import { describe, expect, it, beforeEach } from 'vitest';
import {
  computeImpliedSpeedKn,
  isImpossibleSpeed,
  scanDarkShips,
  applyShipUnionUpdate,
  IMPLAUSIBLE_SPEED_FACTOR,
  IMPLAUSIBLE_SPEED_FLOOR_KN,
  IMPLAUSIBLE_SPEED_CEILING_KN,
  IMPLAUSIBLE_SPEED_MIN_ELAPSED_MS,
  DARK_SHIP_TIMEOUT_MS,
} from '../shipsCollector.mjs';

const HOUR_MS = 3_600_000;

// ---------------------------------------------------------------------------
// computeImpliedSpeedKn — haversine distance / elapsed → knots
// ---------------------------------------------------------------------------

describe('computeImpliedSpeedKn — implied speed between two fixes', () => {
  it('computes ~60 kn for 1° of latitude travelled in one hour', () => {
    // 1° latitude ≈ 111.19 km ≈ 60.04 NM, so 1°/hr ≈ 60 kn.
    const kn = computeImpliedSpeedKn(0, 0, 1, 0, HOUR_MS);
    expect(kn).toBeGreaterThan(59);
    expect(kn).toBeLessThan(61);
  });

  it('scales linearly with distance (5° in one hour ≈ 300 kn)', () => {
    const kn = computeImpliedSpeedKn(0, 0, 5, 0, HOUR_MS);
    expect(kn).toBeGreaterThan(295);
    expect(kn).toBeLessThan(305);
  });

  it('returns 0 for a zero-distance move', () => {
    expect(computeImpliedSpeedKn(10, 10, 10, 10, HOUR_MS)).toBe(0);
  });

  it('returns null for zero elapsed time (avoids divide-by-zero blow-up)', () => {
    expect(computeImpliedSpeedKn(0, 0, 1, 0, 0)).toBeNull();
  });

  it('returns null for negative elapsed time', () => {
    expect(computeImpliedSpeedKn(0, 0, 1, 0, -1000)).toBeNull();
  });

  it('returns null when any coordinate is non-finite', () => {
    expect(computeImpliedSpeedKn(NaN, 0, 1, 0, HOUR_MS)).toBeNull();
    expect(computeImpliedSpeedKn(0, Infinity, 1, 0, HOUR_MS)).toBeNull();
    expect(computeImpliedSpeedKn(0, 0, undefined, 0, HOUR_MS)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// isImpossibleSpeed — threshold logic
// ---------------------------------------------------------------------------

describe('isImpossibleSpeed — plausibility threshold', () => {
  it('exported constants have their documented defaults', () => {
    expect(IMPLAUSIBLE_SPEED_FACTOR).toBe(3);
    expect(IMPLAUSIBLE_SPEED_FLOOR_KN).toBe(15);
    expect(IMPLAUSIBLE_SPEED_CEILING_KN).toBe(120);
    expect(IMPLAUSIBLE_SPEED_MIN_ELAPSED_MS).toBe(2_000);
  });

  it('does not flag a normal speed below the relative threshold', () => {
    // baseline = max(5, 15) * 3 = 45; 10 < 45 → plausible.
    expect(isImpossibleSpeed(10, 5)).toBe(false);
  });

  it('flags any speed above the absolute ceiling regardless of reported SOG', () => {
    // 150 > 120 (ceiling) → impossible even though a 60 kn ship "reports" 60.
    expect(isImpossibleSpeed(150, 60)).toBe(true);
    expect(isImpossibleSpeed(IMPLAUSIBLE_SPEED_CEILING_KN + 1, 0)).toBe(true);
  });

  it('flags via the relative trigger (below ceiling, above factor × floor)', () => {
    // sog 0 → baseline = max(0, 15) * 3 = 45; 60 > 45 and 60 < 120 → relative flag.
    expect(isImpossibleSpeed(60, 0)).toBe(true);
  });

  it('uses the reported SOG when it exceeds the floor', () => {
    // sog 30 → baseline = max(30, 15) * 3 = 90.
    expect(isImpossibleSpeed(100, 30)).toBe(true); // 100 > 90
    expect(isImpossibleSpeed(89, 30)).toBe(false); // 89 < 90
  });

  it('treats a missing SOG as 0 (only the floor applies)', () => {
    // baseline = max(0, 15) * 3 = 45.
    expect(isImpossibleSpeed(46, undefined)).toBe(true);
    expect(isImpossibleSpeed(44, undefined)).toBe(false);
    expect(isImpossibleSpeed(46, null)).toBe(true);
  });

  it('never flags a null / non-positive / non-finite implied speed (no usable prior fix)', () => {
    expect(isImpossibleSpeed(null, 5)).toBe(false);
    expect(isImpossibleSpeed(0, 5)).toBe(false);
    expect(isImpossibleSpeed(-50, 5)).toBe(false);
    expect(isImpossibleSpeed(NaN, 5)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// scanDarkShips — periodic silence scan
// ---------------------------------------------------------------------------

describe('scanDarkShips — went-dark detection', () => {
  /** @type {Map<string, object>} */
  let cache;

  beforeEach(() => {
    cache = new Map();
  });

  it('flags an AIS vessel silent for longer than the timeout', () => {
    cache.set('A', { mmsi: 'A', source: 'ais', lastSeen: 0 });
    const flagged = scanDarkShips(cache, 900_001, 900_000);
    expect(flagged).toBe(1);
    expect(cache.get('A').wentDark).toBe(true);
  });

  it('does not flag a vessel that reported within the timeout', () => {
    cache.set('A', { mmsi: 'A', source: 'ais', lastSeen: 100_000 });
    const flagged = scanDarkShips(cache, 150_000, 900_000); // silent 50s < 15m
    expect(flagged).toBe(0);
    expect(cache.get('A').wentDark).toBe(false);
  });

  it('treats a missing source as AIS (the default transmitting source)', () => {
    cache.set('A', { mmsi: 'A', lastSeen: 0 }); // no source field
    scanDarkShips(cache, 900_001, 900_000);
    expect(cache.get('A').wentDark).toBe(true);
  });

  it('never flags a VesselFinder entry (coarse snapshot, not a dark signal)', () => {
    cache.set('VF', { mmsi: 'VF', source: 'vesselfinder', lastSeen: 0 });
    const flagged = scanDarkShips(cache, 10_000_000, 900_000);
    expect(flagged).toBe(0);
    expect(cache.get('VF').wentDark).toBe(false);
  });

  it('does not flag a vessel with no lastSeen timestamp', () => {
    cache.set('A', { mmsi: 'A', source: 'ais' });
    const flagged = scanDarkShips(cache, 900_001, 900_000);
    expect(flagged).toBe(0);
    expect(cache.get('A').wentDark).toBe(false);
  });

  it('clears a stale dark flag when the vessel reports again', () => {
    cache.set('A', { mmsi: 'A', source: 'ais', lastSeen: 0, wentDark: true });
    // Vessel resumed: lastSeen now recent relative to nowMs.
    cache.set('A', { ...cache.get('A'), lastSeen: 900_000 });
    scanDarkShips(cache, 900_100, 900_000); // silent 100ms
    expect(cache.get('A').wentDark).toBe(false);
  });

  it('counts and flags multiple dark vessels in one O(n) pass', () => {
    cache.set('A', { mmsi: 'A', source: 'ais', lastSeen: 0 });
    cache.set('B', { mmsi: 'B', source: 'ais', lastSeen: 0 });
    cache.set('C', { mmsi: 'C', source: 'ais', lastSeen: 900_000 }); // recent
    const flagged = scanDarkShips(cache, 900_500, 900_000);
    expect(flagged).toBe(2);
    expect(cache.get('A').wentDark).toBe(true);
    expect(cache.get('B').wentDark).toBe(true);
    expect(cache.get('C').wentDark).toBe(false);
  });

  it('honours a custom timeout argument', () => {
    cache.set('A', { mmsi: 'A', source: 'ais', lastSeen: 0 });
    expect(scanDarkShips(cache, 61_000, 60_000)).toBe(1); // 61s > 60s timeout
    cache.set('A', { mmsi: 'A', source: 'ais', lastSeen: 0 });
    expect(scanDarkShips(cache, 59_000, 60_000)).toBe(0); // 59s < 60s timeout
  });

  it('DARK_SHIP_TIMEOUT_MS default is 15 minutes (900000 ms)', () => {
    if (!process.env.DARK_SHIP_TIMEOUT_MIN) {
      expect(DARK_SHIP_TIMEOUT_MS).toBe(900_000);
    }
  });
});

// ---------------------------------------------------------------------------
// applyShipUnionUpdate — impossible-speed integration
// ---------------------------------------------------------------------------

function posEntry(overrides = {}) {
  return {
    mmsi: 'SHIP1',
    lat: 0,
    lon: 0,
    sog: 8,
    cog: 0,
    heading: 0,
    navStatus: 0,
    name: '',
    shipTypeCode: null,
    flag: null,
    destination: null,
    ...overrides,
  };
}

describe('applyShipUnionUpdate — impossible-speed flagging', () => {
  /** @type {Map<string, object>} */
  let cache;

  beforeEach(() => {
    cache = new Map();
  });

  it('does not flag the very first fix (no prior position to compare)', () => {
    applyShipUnionUpdate(cache, [posEntry({ lat: 0 })], 1000, 0);
    const v = cache.get('SHIP1');
    expect(v.impossibleSpeed).toBe(false);
    expect(v.impliedSpeedKn).toBeNull();
  });

  it('accepts a plausible second fix without flagging', () => {
    applyShipUnionUpdate(cache, [posEntry({ lat: 0 })], 1000, 0);
    // 0.1° in one hour ≈ 6 kn — well under max(8,15)*3 = 45.
    applyShipUnionUpdate(cache, [posEntry({ lat: 0.1 })], 1000 + HOUR_MS, 0);
    const v = cache.get('SHIP1');
    expect(v.lat).toBe(0.1); // newest position always accepted
    expect(v.impossibleSpeed).toBe(false);
    expect(v.impliedSpeedKn).toBeNull();
  });

  it('accepts but flags an implausible second fix (ocean-teleport)', () => {
    applyShipUnionUpdate(cache, [posEntry({ lat: 0 })], 1000, 0);
    // 5° in one hour ≈ 300 kn → above the 120 kn ceiling.
    applyShipUnionUpdate(cache, [posEntry({ lat: 5 })], 1000 + HOUR_MS, 0);
    const v = cache.get('SHIP1');
    expect(v.lat).toBe(5); // least-disruptive: newest position kept
    expect(v.impossibleSpeed).toBe(true);
    expect(v.impliedSpeedKn).toBeGreaterThan(120);
    expect(Number.isInteger(v.impliedSpeedKn)).toBe(true); // rounded
  });

  it('auto-clears the flag on the next plausible fix', () => {
    applyShipUnionUpdate(cache, [posEntry({ lat: 0 })], 1000, 0);
    applyShipUnionUpdate(cache, [posEntry({ lat: 5 })], 1000 + HOUR_MS, 0); // flagged
    expect(cache.get('SHIP1').impossibleSpeed).toBe(true);
    // Tiny move over the next hour → plausible → flag clears.
    applyShipUnionUpdate(cache, [posEntry({ lat: 5.01 })], 1000 + 2 * HOUR_MS, 0);
    const v = cache.get('SHIP1');
    expect(v.impossibleSpeed).toBe(false);
    expect(v.impliedSpeedKn).toBeNull();
  });

  it('does not flag when fixes are closer than the minimum elapsed window', () => {
    applyShipUnionUpdate(cache, [posEntry({ lat: 0 })], 1000, 0);
    // Huge 5° jump but only 1.5s apart (< 2s min) → check skipped, no false positive.
    applyShipUnionUpdate(cache, [posEntry({ lat: 5 })], 2500, 0);
    const v = cache.get('SHIP1');
    expect(v.lat).toBe(5);
    expect(v.impossibleSpeed).toBe(false);
  });

  it('does not throw and does not flag when the new fix lacks SOG', () => {
    applyShipUnionUpdate(cache, [posEntry({ lat: 0, sog: undefined })], 1000, 0);
    // Plausible move, missing SOG — floor (15) governs, 6 kn < 45 → no flag.
    expect(() =>
      applyShipUnionUpdate(cache, [posEntry({ lat: 0.1, sog: undefined })], 1000 + HOUR_MS, 0),
    ).not.toThrow();
    expect(cache.get('SHIP1').impossibleSpeed).toBe(false);
  });

  it('always clears wentDark on a fresh fix (scanDarkShips re-sets after silence)', () => {
    applyShipUnionUpdate(cache, [posEntry({ lat: 0 })], 1000, 0);
    expect(cache.get('SHIP1').wentDark).toBe(false);
  });
});
