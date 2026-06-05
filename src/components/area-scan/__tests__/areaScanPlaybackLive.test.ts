// @vitest-environment node
/**
 * Integration test: Area Scan membership is LIVE during playback.
 *
 * This exercises the exact mechanism AreaScanPanel uses in playback mode —
 * the real `createValueThrottle` (the fix) feeding the real
 * `buildFlightPositionsAt` / `buildShipPositionsAt` interpolators and the real
 * `haversineKm` in-radius check — over a simulated playback clock that advances
 * every frame. No mocks, no stubs: production functions on real track fixtures.
 *
 * It pins the bug this change fixes: previously a debounce gated `currentTime`,
 * so the membership memo never recomputed during continuous playback (frozen
 * until pause). With the throttle, membership is recomputed at a steady cadence
 * and entities that cross the scan circle appear / disappear live.
 *
 * Scenario (scan centre = equator origin, radius = 50 km):
 *   - inbound    : starts ~111 km west (OUT), moves to centre (IN)
 *   - outbound   : starts at centre (IN), moves ~111 km east (OUT)
 *   - stationary : parked ~11 km from centre (always IN — control)
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createValueThrottle } from '@/lib/throttle';
import { buildFlightPositionsAt, buildShipPositionsAt } from '@/lib/playback/interpolate';
import { haversineKm } from '@/lib/areaScan';
import type { FlightTrack, ShipTrack } from '@/lib/playback/types';

const SCAN_LAT = 0;
const SCAN_LON = 0;
const RADIUS_KM = 50;

// A 10-minute simulated playback window.
const T0 = 1_700_000_000_000;
const DURATION_MS = 10 * 60_000;
const T1 = T0 + DURATION_MS;

// Two-point tracks: linear motion across the window in longitude (lat fixed at
// the equator so great-circle distance is ~111 km per degree of longitude).
const flightTracks: FlightTrack[] = [
  { hex: 'inbound',  dbFlags: 0, points: [
    { ts: T0, lat: 0, lon: -1.0, alt: 30000, gs: 400, track: 90 },
    { ts: T1, lat: 0, lon:  0.0, alt: 30000, gs: 400, track: 90 },
  ] },
  { hex: 'outbound', dbFlags: 0, points: [
    { ts: T0, lat: 0, lon:  0.0, alt: 30000, gs: 400, track: 90 },
    { ts: T1, lat: 0, lon:  1.0, alt: 30000, gs: 400, track: 90 },
  ] },
  { hex: 'stationary', dbFlags: 0, points: [
    { ts: T0, lat: 0, lon: 0.1, alt: 30000, gs: 0, track: 0 },
    { ts: T1, lat: 0, lon: 0.1, alt: 30000, gs: 0, track: 0 },
  ] },
];

const shipTracks: ShipTrack[] = [
  { mmsi: 'ship-inbound',  shipTypeCode: 70, points: [
    { ts: T0, lat: 0, lon: -1.0, sog: 12, heading: 90 },
    { ts: T1, lat: 0, lon:  0.0, sog: 12, heading: 90 },
  ] },
  { mmsi: 'ship-outbound', shipTypeCode: 70, points: [
    { ts: T0, lat: 0, lon: 0.0, sog: 12, heading: 90 },
    { ts: T1, lat: 0, lon: 1.0, sog: 12, heading: 90 },
  ] },
];

/** Replicates AreaScanPanel's playback membership: interpolate at `t`, keep within radius. */
function flightsInCircleAt(t: number): Set<string> {
  const inside = new Set<string>();
  for (const pos of buildFlightPositionsAt(flightTracks, t)) {
    if (haversineKm(SCAN_LAT, SCAN_LON, pos.lat, pos.lon) <= RADIUS_KM) inside.add(pos.id);
  }
  return inside;
}

function shipsInCircleAt(t: number): Set<string> {
  const inside = new Set<string>();
  for (const pos of buildShipPositionsAt(shipTracks, t)) {
    if (haversineKm(SCAN_LAT, SCAN_LON, pos.lat, pos.lon) <= RADIUS_KM) inside.add(pos.id);
  }
  return inside;
}

const THROTTLE_MS = 200;
const FRAME_MS = 16;
const FRAMES = 63; // ~1008 ms of continuous playback @ ~60fps

/**
 * Drive `currentTime` linearly from T0→T1 over FRAMES frames, pushing each
 * frame's time through the throttle. Returns the membership computed at every
 * instant the throttle actually emitted (i.e. the recomputes the panel's memo
 * would perform).
 */
function simulatePlayback(membershipAt: (t: number) => Set<string>): Set<string>[] {
  const emitted: Set<string>[] = [];
  const throttle = createValueThrottle<number>(THROTTLE_MS, (t) => emitted.push(membershipAt(t)));

  for (let i = 0; i < FRAMES; i++) {
    const currentTime = T0 + Math.round((i / (FRAMES - 1)) * DURATION_MS);
    throttle.push(currentTime);
    vi.advanceTimersByTime(FRAME_MS);
  }
  // Flush the trailing edge after playback "pauses" at the end of the window.
  vi.advanceTimersByTime(THROTTLE_MS);
  return emitted;
}

describe('Area Scan membership is live during playback (flights)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('recomputes membership repeatedly while the clock advances (not frozen)', () => {
    const snapshots = simulatePlayback(flightsInCircleAt);
    // A debounce would yield a single (frozen) snapshot. The throttle samples
    // the advancing clock several times across ~1s of playback.
    expect(snapshots.length).toBeGreaterThanOrEqual(4);
  });

  it('reflects entities entering and leaving the circle across playback', () => {
    const snapshots = simulatePlayback(flightsInCircleAt);
    const first = snapshots[0]!;
    const last = snapshots[snapshots.length - 1]!;

    // Control: stationary flight is inside for the entire window.
    expect(first.has('stationary')).toBe(true);
    expect(last.has('stationary')).toBe(true);

    // At the start: outbound is at centre (IN), inbound is far west (OUT).
    expect(first.has('outbound')).toBe(true);
    expect(first.has('inbound')).toBe(false);

    // At the end: inbound has reached centre (IN), outbound has left (OUT).
    expect(last.has('inbound')).toBe(true);
    expect(last.has('outbound')).toBe(false);

    // Membership genuinely changed during playback — proves it is live.
    expect([...first].sort()).not.toEqual([...last].sort());
  });
});

describe('Area Scan membership is live during playback (ships)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('tracks ships crossing the circle live', () => {
    const snapshots = simulatePlayback(shipsInCircleAt);
    const first = snapshots[0]!;
    const last = snapshots[snapshots.length - 1]!;

    expect(snapshots.length).toBeGreaterThanOrEqual(4);
    expect(first.has('ship-outbound')).toBe(true);
    expect(first.has('ship-inbound')).toBe(false);
    expect(last.has('ship-inbound')).toBe(true);
    expect(last.has('ship-outbound')).toBe(false);
  });
});

describe('Paused / scrubbed instant reflects the exact clock time', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('emits the final value so a paused/scrubbed instant is exact', () => {
    // Simulate a scrub that lands exactly on the window midpoint, then stops.
    const emitted: number[] = [];
    const throttle = createValueThrottle<number>(THROTTLE_MS, (t) => emitted.push(t));
    const mid = T0 + DURATION_MS / 2;

    throttle.push(T0);            // leading
    vi.advanceTimersByTime(30);
    throttle.push(T0 + 1000);     // mid-scrub
    vi.advanceTimersByTime(30);
    throttle.push(mid);           // final scrub target, then user releases
    vi.advanceTimersByTime(THROTTLE_MS);

    // The exact released instant is the last emitted value (trailing edge).
    expect(emitted[emitted.length - 1]).toBe(mid);
    // And membership computed at that exact instant is correct (inbound not yet in).
    expect(flightsInCircleAt(mid).has('stationary')).toBe(true);
  });
});
