import { describe, it, expect } from 'vitest';
import {
  clampMinGroundSpeedKts,
  migrateFlightsPrefs,
  MAX_GROUND_SPEED_KTS,
  aircraftEquals,
  aircraftSnapshotChanged,
  coalesceAircraftSnapshot,
  FLIGHT_COASTING_GRACE_MS,
} from '../useFlightsStore';
import type { Aircraft } from '@/lib/flights/types';
import { ktsToKmh, kmhToKts } from '@/lib/units';

/** Build a fully-populated Aircraft for diff tests; override any field per-case. */
function makeAircraft(overrides: Partial<Aircraft> = {}): Aircraft {
  return {
    icao24: 'abc123',
    callsign: 'UAL123',
    registration: 'N12345',
    aircraftType: 'B738',
    category: 'A3',
    longitude: -74.1,
    latitude: 40.6,
    altitudeM: 10000,
    velocityMS: 250,
    heading: 90,
    verticalRateMS: 0,
    squawk: '1200',
    onGround: false,
    isMilitary: false,
    isInteresting: false,
    lastContact: 1_700_000_000,
    originCountry: 'United States',
    ...overrides,
  };
}

// ─── Canonical max & the "clean 1100 km/h" invariant ────────────────────────
//
// The flight speed filter max was reduced from 5000 kn (≈ 9300 km/h) to a
// realistic ceiling. 594 kn is chosen specifically so the km/h-displayed max
// reads as a clean 1100 and the slider thumb can never exceed its own range.

describe('MAX_GROUND_SPEED_KTS', () => {
  it('is 594 kn (the realistic ceiling)', () => {
    expect(MAX_GROUND_SPEED_KTS).toBe(594);
  });

  it('converts to a clean 1100 km/h for the slider display max', () => {
    // FlightControls derives FLIGHT_MAX_KMH = Math.round(ktsToKmh(MAX_GROUND_SPEED_KTS)).
    expect(Math.round(ktsToKmh(MAX_GROUND_SPEED_KTS))).toBe(1100);
  });

  it('never lets the km/h slider value exceed the km/h slider max (no overflow)', () => {
    // The slider shows Math.round(ktsToKmh(value)); the max is the same formula
    // applied to the clamp. At the clamp they must be equal — not greater.
    const displayedAtClamp = Math.round(ktsToKmh(MAX_GROUND_SPEED_KTS));
    const sliderMaxKmh = Math.round(ktsToKmh(MAX_GROUND_SPEED_KTS));
    expect(displayedAtClamp).toBeLessThanOrEqual(sliderMaxKmh);
    expect(displayedAtClamp).toBe(1100);
  });

  it('round-trips the km/h max (1100) back to exactly the knots clamp', () => {
    // Dragging the km/h slider fully right (1100) → kmhToKts → clamp = 594.
    expect(clampMinGroundSpeedKts(kmhToKts(1100))).toBe(MAX_GROUND_SPEED_KTS);
  });
});

// ─── clampMinGroundSpeedKts ──────────────────────────────────────────────────

describe('clampMinGroundSpeedKts', () => {
  it('keeps an in-range value unchanged', () => {
    expect(clampMinGroundSpeedKts(200)).toBe(200);
  });

  it('clamps a value above the new max down to the max', () => {
    expect(clampMinGroundSpeedKts(3000)).toBe(594);
  });

  it('clamps the former absurd ceiling (5000 kn) down to the new max', () => {
    expect(clampMinGroundSpeedKts(5000)).toBe(594);
  });

  it('accepts the exact max boundary', () => {
    expect(clampMinGroundSpeedKts(594)).toBe(594);
  });

  it('floors negative values to 0', () => {
    expect(clampMinGroundSpeedKts(-50)).toBe(0);
  });

  it('keeps 0 (show all)', () => {
    expect(clampMinGroundSpeedKts(0)).toBe(0);
  });

  it('rounds fractional knots to the nearest whole knot', () => {
    expect(clampMinGroundSpeedKts(123.7)).toBe(124);
    expect(clampMinGroundSpeedKts(123.4)).toBe(123);
  });

  it('falls back to 0 for non-finite input (corrupt persisted state)', () => {
    expect(clampMinGroundSpeedKts(Number.NaN)).toBe(0);
    expect(clampMinGroundSpeedKts(Number.POSITIVE_INFINITY)).toBe(0);
    expect(clampMinGroundSpeedKts(Number.NEGATIVE_INFINITY)).toBe(0);
  });
});

// ─── migrateFlightsPrefs ─────────────────────────────────────────────────────

describe('migrateFlightsPrefs', () => {
  it('v2→v3: clamps a persisted value above the new ceiling', () => {
    const result = migrateFlightsPrefs({ minGroundSpeedKts: 3000 }, 2);
    expect(result.minGroundSpeedKts).toBe(594);
  });

  it('v2→v3: clamps the old default ceiling (5000 kn ≈ 9300 km/h)', () => {
    const result = migrateFlightsPrefs({ minGroundSpeedKts: 5000 }, 2);
    expect(result.minGroundSpeedKts).toBe(594);
  });

  it('v2→v3: leaves an in-range value untouched', () => {
    const result = migrateFlightsPrefs({ minGroundSpeedKts: 200 }, 2);
    expect(result.minGroundSpeedKts).toBe(200);
  });

  it('v2→v3: keeps a value exactly at the new max', () => {
    const result = migrateFlightsPrefs({ minGroundSpeedKts: 594 }, 2);
    expect(result.minGroundSpeedKts).toBe(594);
  });

  it('v0→v3: backfills trailBucketMin=30 and minGroundSpeedKts=0', () => {
    const result = migrateFlightsPrefs({}, 0) as Record<string, unknown>;
    expect(result.trailBucketMin).toBe(30);
    expect(result.minGroundSpeedKts).toBe(0);
  });

  it('v1→v3: sets minGroundSpeedKts=0 but does NOT touch trailBucketMin', () => {
    const result = migrateFlightsPrefs({ trailBucketMin: 10 }, 1) as Record<string, unknown>;
    expect(result.trailBucketMin).toBe(10); // 1 is not < 1, so left as-is
    expect(result.minGroundSpeedKts).toBe(0); // 1 < 2, backfilled
  });

  it('is a no-op at the current version (3): does not clamp', () => {
    // migrate only runs for OLD payloads; at v3 the setter already guarantees
    // the value is in range, so the function must not mutate it.
    const result = migrateFlightsPrefs({ minGroundSpeedKts: 3000 }, 3);
    expect(result.minGroundSpeedKts).toBe(3000);
  });

  it('does not throw on a null/non-object payload', () => {
    expect(() => migrateFlightsPrefs(null, 0)).not.toThrow();
    expect(() => migrateFlightsPrefs(undefined, 2)).not.toThrow();
    expect(migrateFlightsPrefs(null, 0)).toBeNull();
  });

  it('v2→v3: tolerates a missing minGroundSpeedKts key (no clamp, no crash)', () => {
    const result = migrateFlightsPrefs({ trailBucketMin: 30 }, 2) as Record<string, unknown>;
    expect(result.minGroundSpeedKts).toBeUndefined();
    expect(result.trailBucketMin).toBe(30);
  });
});

// ─── aircraftEquals (audit #3 / #7 — diff core) ──────────────────────────────
//
// _ingestSnapshot uses aircraftEquals to decide whether an incoming poll
// genuinely changed an aircraft. A false positive (saying "equal" when a field
// moved) would silently freeze a plane; a false negative (saying "changed" when
// nothing moved) would defeat the no-op skip. Every rendering/dead-reckoning
// field must therefore be compared.

describe('aircraftEquals', () => {
  it('returns true for two identical aircraft', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft())).toBe(true);
  });

  it('detects a longitude change', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ longitude: -74.2 }))).toBe(false);
  });

  it('detects a latitude change', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ latitude: 40.7 }))).toBe(false);
  });

  it('detects a lastContact change (the interpolation base time)', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ lastContact: 1_700_000_005 }))).toBe(false);
  });

  it('detects a heading change from a number to null', () => {
    expect(aircraftEquals(makeAircraft({ heading: 90 }), makeAircraft({ heading: null }))).toBe(false);
  });

  it('detects a velocity change', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ velocityMS: 251 }))).toBe(false);
  });

  it('detects an altitude change', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ altitudeM: 10001 }))).toBe(false);
  });

  it('detects a vertical-rate change', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ verticalRateMS: -5 }))).toBe(false);
  });

  it('detects an onGround change', () => {
    expect(aircraftEquals(makeAircraft({ onGround: false }), makeAircraft({ onGround: true }))).toBe(false);
  });

  it('detects a squawk change', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ squawk: '7700' }))).toBe(false);
  });

  it('detects a callsign change', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ callsign: 'DAL456' }))).toBe(false);
  });

  it('detects a military-flag change', () => {
    expect(aircraftEquals(makeAircraft({ isMilitary: false }), makeAircraft({ isMilitary: true }))).toBe(false);
  });

  it('treats matching null optional fields as equal', () => {
    const a = makeAircraft({ callsign: null, registration: null, aircraftType: null, category: null, squawk: null, altitudeM: null, velocityMS: null, heading: null, verticalRateMS: null, originCountry: null });
    const b = makeAircraft({ callsign: null, registration: null, aircraftType: null, category: null, squawk: null, altitudeM: null, velocityMS: null, heading: null, verticalRateMS: null, originCountry: null });
    expect(aircraftEquals(a, b)).toBe(true);
  });

  it('treats stale:undefined and stale:false as equal (both mean live)', () => {
    expect(aircraftEquals(makeAircraft(), makeAircraft({ stale: false }))).toBe(true);
  });

  it('detects a live→coasting (stale) flip so the renderer can dim it', () => {
    expect(aircraftEquals(makeAircraft({ stale: false }), makeAircraft({ stale: true }))).toBe(false);
  });
});

// ─── aircraftSnapshotChanged (audit #7 — no-op poll detection) ────────────────

describe('aircraftSnapshotChanged', () => {
  it('returns false when the snapshot is content-identical (the no-op poll)', () => {
    const prev = new Map<string, Aircraft>([['abc123', makeAircraft()]]);
    const next = [makeAircraft()];
    expect(aircraftSnapshotChanged(prev, next)).toBe(false);
  });

  it('returns false for two empty snapshots', () => {
    expect(aircraftSnapshotChanged(new Map(), [])).toBe(false);
  });

  it('returns true when the count grew', () => {
    const prev = new Map<string, Aircraft>([['abc123', makeAircraft()]]);
    const next = [makeAircraft(), makeAircraft({ icao24: 'def456' })];
    expect(aircraftSnapshotChanged(prev, next)).toBe(true);
  });

  it('returns true when the count shrank', () => {
    const prev = new Map<string, Aircraft>([
      ['abc123', makeAircraft()],
      ['def456', makeAircraft({ icao24: 'def456' })],
    ]);
    const next = [makeAircraft()];
    expect(aircraftSnapshotChanged(prev, next)).toBe(true);
  });

  it('returns true when one aircraft moved', () => {
    const prev = new Map<string, Aircraft>([['abc123', makeAircraft()]]);
    const next = [makeAircraft({ longitude: -74.5 })];
    expect(aircraftSnapshotChanged(prev, next)).toBe(true);
  });

  it('returns true when an aircraft was replaced by a different hex (same count)', () => {
    const prev = new Map<string, Aircraft>([
      ['abc123', makeAircraft()],
      ['def456', makeAircraft({ icao24: 'def456' })],
    ]);
    const next = [makeAircraft(), makeAircraft({ icao24: 'ghi789' })];
    expect(aircraftSnapshotChanged(prev, next)).toBe(true);
  });

  it('returns true when a duplicate hex masks a dropped aircraft (equal counts)', () => {
    const prev = new Map<string, Aircraft>([
      ['abc123', makeAircraft()],
      ['def456', makeAircraft({ icao24: 'def456' })],
    ]);
    // Two entries, but both are abc123 → def456 is silently gone.
    const next = [makeAircraft(), makeAircraft()];
    expect(aircraftSnapshotChanged(prev, next)).toBe(true);
  });

  it('returns false for a multi-aircraft snapshot where nothing changed', () => {
    const prev = new Map<string, Aircraft>([
      ['abc123', makeAircraft()],
      ['def456', makeAircraft({ icao24: 'def456', callsign: 'DAL9' })],
    ]);
    const next = [makeAircraft(), makeAircraft({ icao24: 'def456', callsign: 'DAL9' })];
    expect(aircraftSnapshotChanged(prev, next)).toBe(false);
  });
});

// ─── coalesceAircraftSnapshot (the disappear→reappear flicker fix) ────────────
//
// airplanes.live/adsb.lol return LIVE snapshots and ADS-B coverage is
// intermittent, so an aircraft regularly drops out of a single poll and returns
// a poll or two later. coalesceAircraftSnapshot keeps a missing aircraft at its
// last-known state ("coasting", marked stale) until graceMs elapses since it was
// last present, then drops it — turning a hard blink into a smooth, dimmed
// dead-reckoned track. These tests pin the pure merge/age logic.

describe('FLIGHT_COASTING_GRACE_MS', () => {
  it('is 60 s (≈ 12 missed 5 s polls)', () => {
    expect(FLIGHT_COASTING_GRACE_MS).toBe(60_000);
  });
});

describe('coalesceAircraftSnapshot', () => {
  const GRACE = 60_000;

  it('marks aircraft present in the snapshot as live and stamps the seen-time', () => {
    const prev = new Map<string, Aircraft>();
    const prevSeen = new Map<string, number>();
    const next = [makeAircraft({ icao24: 'abc123' })];

    const { aircraft, seen, changed } = coalesceAircraftSnapshot(prev, prevSeen, next, {
      nowMs: 1_000,
      graceMs: GRACE,
    });

    expect(changed).toBe(true);
    expect(aircraft.size).toBe(1);
    expect(aircraft.get('abc123')!.stale ?? false).toBe(false);
    expect(seen.get('abc123')).toBe(1_000);
  });

  it('keeps an aircraft missing for < grace as a coasting (stale) track', () => {
    const prev = new Map<string, Aircraft>([['abc123', makeAircraft({ icao24: 'abc123' })]]);
    const prevSeen = new Map<string, number>([['abc123', 1_000]]);

    // 30 s after it was last seen, with an empty snapshot.
    const { aircraft, seen, changed } = coalesceAircraftSnapshot(prev, prevSeen, [], {
      nowMs: 1_000 + 30_000,
      graceMs: GRACE,
    });

    expect(changed).toBe(true); // live → stale is a render-relevant change
    expect(aircraft.has('abc123')).toBe(true);
    expect(aircraft.get('abc123')!.stale).toBe(true);
    // Seen-time is PRESERVED (not re-stamped) so the grace clock keeps counting.
    expect(seen.get('abc123')).toBe(1_000);
  });

  it('drops an aircraft missing for ≥ grace', () => {
    const prev = new Map<string, Aircraft>([['abc123', makeAircraft({ icao24: 'abc123' })]]);
    const prevSeen = new Map<string, number>([['abc123', 1_000]]);

    const { aircraft, seen, changed } = coalesceAircraftSnapshot(prev, prevSeen, [], {
      nowMs: 1_000 + GRACE, // exactly at the boundary → dropped
      graceMs: GRACE,
    });

    expect(changed).toBe(true);
    expect(aircraft.has('abc123')).toBe(false);
    expect(seen.has('abc123')).toBe(false);
  });

  it('keeps ALL recent aircraft on an empty snapshot (transient-empty-poll guard)', () => {
    const prev = new Map<string, Aircraft>([
      ['abc123', makeAircraft({ icao24: 'abc123' })],
      ['def456', makeAircraft({ icao24: 'def456' })],
    ]);
    const prevSeen = new Map<string, number>([
      ['abc123', 1_000],
      ['def456', 1_000],
    ]);

    // A single empty poll 5 s later must NOT wipe the globe.
    const { aircraft } = coalesceAircraftSnapshot(prev, prevSeen, [], {
      nowMs: 1_000 + 5_000,
      graceMs: GRACE,
    });

    expect(aircraft.size).toBe(2);
    expect(aircraft.get('abc123')!.stale).toBe(true);
    expect(aircraft.get('def456')!.stale).toBe(true);
  });

  it('refreshes a returning aircraft back to live and advances its seen-time', () => {
    // It was coasting (stale) and last genuinely seen at t=1_000.
    const prev = new Map<string, Aircraft>([
      ['abc123', makeAircraft({ icao24: 'abc123', stale: true })],
    ]);
    const prevSeen = new Map<string, number>([['abc123', 1_000]]);
    // Returns in a fresh snapshot at t=40_000 (within grace).
    const next = [makeAircraft({ icao24: 'abc123' })];

    const { aircraft, seen, changed } = coalesceAircraftSnapshot(prev, prevSeen, next, {
      nowMs: 40_000,
      graceMs: GRACE,
    });

    expect(changed).toBe(true); // stale → live re-renders to un-dim
    expect(aircraft.get('abc123')!.stale ?? false).toBe(false);
    expect(seen.get('abc123')).toBe(40_000);
  });

  it('measures grace from the ORIGINAL last-seen across consecutive coasting polls', () => {
    // Poll 1: present at t=0.
    let prev = new Map<string, Aircraft>();
    let prevSeen = new Map<string, number>();
    let r = coalesceAircraftSnapshot(prev, prevSeen, [makeAircraft({ icao24: 'abc123' })], {
      nowMs: 0,
      graceMs: GRACE,
    });
    expect(r.seen.get('abc123')).toBe(0);

    // Poll 2: absent at t=20_000 → coasting, seen preserved at 0.
    prev = r.aircraft;
    prevSeen = r.seen;
    r = coalesceAircraftSnapshot(prev, prevSeen, [], { nowMs: 20_000, graceMs: GRACE });
    expect(r.aircraft.get('abc123')!.stale).toBe(true);
    expect(r.seen.get('abc123')).toBe(0);

    // Poll 3: still absent at t=40_000 → STILL coasting (40s < 60s), seen still 0.
    prev = r.aircraft;
    prevSeen = r.seen;
    r = coalesceAircraftSnapshot(prev, prevSeen, [], { nowMs: 40_000, graceMs: GRACE });
    expect(r.aircraft.has('abc123')).toBe(true);
    expect(r.seen.get('abc123')).toBe(0);

    // Poll 4: absent at t=60_001 → 60.001s since original seen ≥ grace → dropped.
    prev = r.aircraft;
    prevSeen = r.seen;
    r = coalesceAircraftSnapshot(prev, prevSeen, [], { nowMs: 60_001, graceMs: GRACE });
    expect(r.aircraft.has('abc123')).toBe(false);
  });

  it('returns changed=false when the live set is unchanged (no needless resync)', () => {
    const prev = new Map<string, Aircraft>([['abc123', makeAircraft({ icao24: 'abc123' })]]);
    const prevSeen = new Map<string, number>([['abc123', 1_000]]);
    const next = [makeAircraft({ icao24: 'abc123' })]; // identical content

    const { changed, seen } = coalesceAircraftSnapshot(prev, prevSeen, next, {
      nowMs: 6_000,
      graceMs: GRACE,
    });

    expect(changed).toBe(false);
    // Seen-time still advances so coasting is measured from the latest poll.
    expect(seen.get('abc123')).toBe(6_000);
  });

  it('falls back to lastContact when an aircraft has no recorded seen-time', () => {
    // lastContact is in SECONDS; the fallback base is lastContact * 1000 ms.
    const ac = makeAircraft({ icao24: 'abc123', lastContact: 1_000 });
    const prev = new Map<string, Aircraft>([['abc123', ac]]);
    const prevSeen = new Map<string, number>(); // no entry → fallback path

    // 30 s past the lastContact-derived base (1_000_000 ms) → still coasting.
    const within = coalesceAircraftSnapshot(prev, prevSeen, [], {
      nowMs: 1_000_000 + 30_000,
      graceMs: GRACE,
    });
    expect(within.aircraft.has('abc123')).toBe(true);
    expect(within.aircraft.get('abc123')!.stale).toBe(true);

    // 70 s past the base → dropped.
    const beyond = coalesceAircraftSnapshot(prev, prevSeen, [], {
      nowMs: 1_000_000 + 70_000,
      graceMs: GRACE,
    });
    expect(beyond.aircraft.has('abc123')).toBe(false);
  });

  it('does not mutate the input aircraft map or records', () => {
    const original = makeAircraft({ icao24: 'abc123' });
    const prev = new Map<string, Aircraft>([['abc123', original]]);
    const prevSeen = new Map<string, number>([['abc123', 1_000]]);

    coalesceAircraftSnapshot(prev, prevSeen, [], { nowMs: 30_000, graceMs: GRACE });

    expect(prev.size).toBe(1); // input map untouched
    expect(original.stale ?? false).toBe(false); // original record not flipped to stale
  });
});
