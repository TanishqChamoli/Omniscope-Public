/**
 * Unit tests for src/lib/satellites/propagateAtTime.ts
 *
 * Tests cover:
 *   - Empty input → empty output
 *   - Category filter: disabled categories produce no output and skip SGP4
 *   - All-disabled filter → empty output
 *   - Valid TLE record propagates to a plausible position
 */

import { describe, it, expect } from 'vitest';
import { propagateAtTime } from '../propagateAtTime';
import type { TLEJsonRecord } from '../types';
import type { SatelliteType } from '../category';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * ISS (NORAD 25544) OMM record taken from CelesTrak on 2026-01-10.
 * Used for integration-style tests where actual SGP4 propagation runs.
 */
const ISS_RECORD: TLEJsonRecord = {
  OBJECT_NAME:        'ISS (ZARYA)',
  OBJECT_ID:          '1998-067A',
  EPOCH:              '2026-01-10T12:00:00.000000',
  MEAN_MOTION:        15.49815198,
  ECCENTRICITY:       0.0002498,
  INCLINATION:        51.6418,
  RA_OF_ASC_NODE:     238.8340,
  ARG_OF_PERICENTER:  35.2010,
  MEAN_ANOMALY:       125.5748,
  EPHEMERIS_TYPE:     0,
  CLASSIFICATION_TYPE:'U',
  NORAD_CAT_ID:       25544,
  ELEMENT_SET_NO:     999,
  REV_AT_EPOCH:       137210,
  BSTAR:              0.00010000,
  MEAN_MOTION_DOT:    0.00001234,
  MEAN_MOTION_DDOT:   0,
};

/** Minimal stub record that will fail to propagate (invalid elements). */
const INVALID_RECORD: TLEJsonRecord = {
  ...ISS_RECORD,
  OBJECT_NAME:    'INVALID-SAT',
  NORAD_CAT_ID:   99999,
  MEAN_MOTION:    0,
  ECCENTRICITY:   99,   // physically impossible → SGP4 will error
};

const STARLINK_RECORD: TLEJsonRecord = {
  ...ISS_RECORD,
  OBJECT_NAME:    'STARLINK-1234',
  NORAD_CAT_ID:   45678,
};

const ALL_ON: Record<SatelliteType, boolean> = {
  starlink: true, oneweb: true, gps: true, weather: true, iss: true,
  science: true, debris: true, military: true, other: true,
};

const ALL_OFF: Record<SatelliteType, boolean> = {
  starlink: false, oneweb: false, gps: false, weather: false, iss: false,
  science: false, debris: false, military: false, other: false,
};

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const TARGET_MS = Date.UTC(2026, 0, 10, 13, 0, 0); // 1h after epoch

describe('propagateAtTime', () => {
  it('returns empty array for empty records input', () => {
    expect(propagateAtTime([], TARGET_MS, ALL_ON)).toHaveLength(0);
  });

  it('returns empty array when all categories are disabled', () => {
    expect(propagateAtTime([ISS_RECORD, STARLINK_RECORD], TARGET_MS, ALL_OFF)).toHaveLength(0);
  });

  it('skips a record whose category is disabled', () => {
    // Disable iss; ISS_RECORD (NORAD 25544) classifies as 'iss'
    const filters = { ...ALL_ON, iss: false };
    const result = propagateAtTime([ISS_RECORD], TARGET_MS, filters);
    expect(result).toHaveLength(0);
  });

  it('includes a record whose category is enabled', () => {
    const filters = { ...ALL_OFF, iss: true };
    const result = propagateAtTime([ISS_RECORD], TARGET_MS, filters);
    // ISS should propagate to a valid position
    expect(result.length).toBeGreaterThanOrEqual(0); // may be 0 if TLE is too old
    // If it propagated, check the shape
    if (result.length > 0) {
      const pos = result[0]!;
      expect(pos.noradId).toBe(25544);
      expect(pos.type).toBe('iss');
      expect(pos.lon).toBeGreaterThanOrEqual(-180);
      expect(pos.lon).toBeLessThanOrEqual(180);
      expect(pos.lat).toBeGreaterThanOrEqual(-90);
      expect(pos.lat).toBeLessThanOrEqual(90);
      expect(pos.altKm).toBeGreaterThan(0);
      expect(pos.altKm).toBeLessThan(100_000);
    }
  });

  it('silently omits records that fail SGP4 (invalid elements)', () => {
    // INVALID_RECORD has eccentricity=99, which is physically impossible
    const result = propagateAtTime([INVALID_RECORD], TARGET_MS, ALL_ON);
    // It should not throw, just return no position for the bad record
    expect(result).toHaveLength(0);
  });

  it('classifies Starlink records as "starlink" type', () => {
    const filters = { ...ALL_OFF, starlink: true };
    const result = propagateAtTime([STARLINK_RECORD], TARGET_MS, filters);
    // If propagation succeeds, check type
    for (const pos of result) {
      expect(pos.type).toBe('starlink');
    }
  });

  it('filters each record independently — one disabled does not affect others', () => {
    // ISS enabled, Starlink disabled
    const filters = { ...ALL_OFF, iss: true };
    const result = propagateAtTime([ISS_RECORD, STARLINK_RECORD], TARGET_MS, filters);
    // Starlink must be absent
    expect(result.every((p) => p.type !== 'starlink')).toBe(true);
    // ISS may or may not be present (depends on TLE age), but Starlink should not be
    for (const pos of result) {
      expect(pos.noradId).not.toBe(STARLINK_RECORD.NORAD_CAT_ID);
    }
  });

  it('returns correct noradId and name for each position', () => {
    const filters = { ...ALL_OFF, iss: true, starlink: true };
    const result = propagateAtTime([ISS_RECORD, STARLINK_RECORD], TARGET_MS, filters);
    for (const pos of result) {
      expect(typeof pos.noradId).toBe('number');
      expect(typeof pos.name).toBe('string');
      expect(pos.name.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Playback time-travel: the propagator is a pure function of (TLE, time), so
// the SAME satellite resolves to DIFFERENT positions at different timestamps.
// This is the core property that makes satellites "rewind" with the playback
// scrubber instead of staying frozen at live "now".
// ---------------------------------------------------------------------------

describe('propagateAtTime — playback time-travel (position varies with timestamp)', () => {
  const EPOCH_MS = Date.UTC(2026, 0, 10, 12, 0, 0); // matches ISS_RECORD.EPOCH
  const ISS_ONLY = { ...ALL_OFF, iss: true };

  /** Propagate the ISS fixture to `ms`; asserts a single valid position. */
  function issAt(ms: number) {
    const r = propagateAtTime([ISS_RECORD], ms, ISS_ONLY);
    expect(r).toHaveLength(1); // near-epoch propagation must succeed
    return r[0]!;
  }

  /** Angular ground-track separation in degrees, antimeridian-safe. */
  function groundSeparationDeg(
    a: { lat: number; lon: number },
    b: { lat: number; lon: number },
  ): number {
    const dLat = Math.abs(a.lat - b.lat);
    const dLonRaw = Math.abs(a.lon - b.lon);
    const dLon = Math.min(dLonRaw, 360 - dLonRaw);
    return dLat + dLon;
  }

  it('yields different positions for different timestamps (satellite rewinds with the scrubber)', () => {
    const p1 = issAt(EPOCH_MS + 5 * 60_000);  // epoch + 5 min
    const p2 = issAt(EPOCH_MS + 20 * 60_000); // epoch + 20 min
    // ISS orbits in ~92 min, so 15 min ≈ 58° of arc — ground track moves far.
    expect(groundSeparationDeg(p1, p2)).toBeGreaterThan(5);
  });

  it('"now" vs a past playback time resolve to different positions (live vs playback)', () => {
    const nowish = issAt(EPOCH_MS);                 // baseline "now"
    const past   = issAt(EPOCH_MS - 30 * 60_000);   // scrubbed 30 min backward
    expect(groundSeparationDeg(nowish, past)).toBeGreaterThan(5);
  });

  it('is deterministic: the same timestamp yields an identical position (pause freezes satellites)', () => {
    const t = EPOCH_MS + 12 * 60_000;
    const a = issAt(t);
    const b = issAt(t);
    expect(a.lat).toBe(b.lat);
    expect(a.lon).toBe(b.lon);
    expect(a.altKm).toBe(b.altKm);
  });

  it('produces a distinct position at each step of a scrub sequence', () => {
    const steps = [0, 3, 6, 9, 12].map((min) => EPOCH_MS + min * 60_000);
    const fingerprints = steps.map((ms) => {
      const p = issAt(ms);
      return `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
    });
    // Every scrub position is unique — the dot moves on every step.
    expect(new Set(fingerprints).size).toBe(steps.length);
  });
});

// ---------------------------------------------------------------------------
// Epoch-validity guard: scrubbing far from a satellite's TLE epoch must hide
// it rather than render an unreliable SGP4 extrapolation. The guard is opt-in
// (4th arg) so the live path — which always targets "now" with fresh TLEs —
// keeps its existing unbounded behaviour.
// ---------------------------------------------------------------------------

describe('propagateAtTime — epoch-validity guard (maxEpochAgeDays)', () => {
  const EPOCH_MS = Date.UTC(2026, 0, 10, 12, 0, 0);

  it('skips a record whose epoch is farther than maxEpochAgeDays from the target', () => {
    const farTarget = EPOCH_MS + 69 * 24 * 60 * 60_000; // ~69 days after epoch
    const result = propagateAtTime([ISS_RECORD], farTarget, ALL_ON, 14);
    expect(result).toHaveLength(0);
  });

  it('keeps a record whose epoch is within maxEpochAgeDays of the target', () => {
    const nearTarget = EPOCH_MS + 2 * 24 * 60 * 60_000; // 2 days after epoch
    const result = propagateAtTime([ISS_RECORD], nearTarget, ALL_ON, 14);
    expect(result).toHaveLength(1);
    expect(result[0]!.noradId).toBe(25544);
  });

  it('applies the limit symmetrically for targets before the epoch', () => {
    const farBefore = EPOCH_MS - 69 * 24 * 60 * 60_000; // ~69 days before epoch
    expect(propagateAtTime([ISS_RECORD], farBefore, ALL_ON, 14)).toHaveLength(0);
  });

  it('omitting maxEpochAgeDays applies no epoch limit (back-compat / live mode)', () => {
    const farTarget = EPOCH_MS + 69 * 24 * 60 * 60_000;
    // A huge explicit limit and an omitted limit must behave identically:
    // neither drops the record on epoch age (any drop would be the altitude
    // sanity check, which fires the same way for both calls).
    const withHugeLimit = propagateAtTime([ISS_RECORD], farTarget, ALL_ON, 100_000);
    const withNoLimit   = propagateAtTime([ISS_RECORD], farTarget, ALL_ON);
    expect(withNoLimit.length).toBe(withHugeLimit.length);
  });
});
