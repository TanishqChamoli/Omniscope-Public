// @vitest-environment node
/**
 * Integration tests for the PLAYBACK tripwire counting path.
 *
 * Exercises the REAL pieces the `PlaybackTripwireWatcher` wires together — the
 * playback interpolation engine (`buildShip/FlightPositionsAt` via
 * `buildPlaybackTripwireSamples`), the shared `detectCrossings` core, and the
 * real `useTripwireStore` — with no mocks. The only thing not covered here is
 * the trivial `setInterval`/`getState` plumbing inside the component effect.
 *
 * Runs in the Node environment; the persisted Zustand store works in-memory
 * without a DOM (matching the existing playback store tests).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { buildPlaybackTripwireSamples } from '../PlaybackTripwireWatcher';
import { lineToSegments, detectCrossings, type LatLon } from '@/lib/draw';
import type { FlightTrack, ShipTrack } from '@/lib/playback/types';
import { useTripwireStore } from '@/store/useTripwireStore';

const ll = (lat: number, lon: number): LatLon => ({ lat, lon });

// Vertical wire on lon = 0 (points north): west→east = LR, east→west = RL.
const VERTICAL_WIRE: LatLon[] = [ll(-1, 0), ll(1, 0)];
const VERTICAL_SEGS = lineToSegments(VERTICAL_WIRE);

const T0 = 1000;
const T1 = 2000;

// A vessel sailing west→east across the wire between T0 and T1.
const SHIP_WEST_TO_EAST: ShipTrack = {
  mmsi: 's1',
  name: 'Boaty',
  shipTypeCode: 70,
  points: [
    { ts: T0, lat: 0, lon: -0.5, sog: 12, heading: 90 },
    { ts: T1, lat: 0, lon: 0.5, sog: 12, heading: 90 },
  ],
};

// An aircraft flying east→west across the wire between T0 and T1.
const FLIGHT_EAST_TO_WEST: FlightTrack = {
  hex: 'f1',
  callsign: 'SWR1',
  dbFlags: 0,
  points: [
    { ts: T0, lat: 0, lon: 0.5, alt: 35000, gs: 420, track: 270 },
    { ts: T1, lat: 0, lon: -0.5, alt: 35000, gs: 420, track: 270 },
  ],
};

/**
 * Run one playback detection sweep exactly as `PlaybackTripwireWatcher` does:
 * build samples from the merged tracks at `t`, run the shared detector, and
 * forward any crossings to the real store stamped with the simulated cursor.
 */
function sweep(
  flightTracks: FlightTrack[],
  shipTracks: ShipTrack[],
  t: number,
  prev: Map<string, LatLon>,
  seeded: boolean,
): { prev: Map<string, LatLon>; seeded: true } {
  const samples = buildPlaybackTripwireSamples(flightTracks, shipTracks, t);
  const { crossings, next } = detectCrossings(VERTICAL_SEGS, prev, samples, seeded);
  const record = useTripwireStore.getState().recordCrossing;
  for (const c of crossings) record({ ...c, ts: t });
  return { prev: next, seeded: true };
}

beforeEach(() => {
  useTripwireStore.setState({
    line: null,
    crossings: [],
    totalShip: 0,
    totalFlight: 0,
    totalLR: 0,
    totalRL: 0,
  });
});

// ─── buildPlaybackTripwireSamples ─────────────────────────────────────────────

describe('buildPlaybackTripwireSamples', () => {
  it('interpolates ship + flight positions at the cursor (ships first, then flights)', () => {
    const samples = buildPlaybackTripwireSamples([FLIGHT_EAST_TO_WEST], [SHIP_WEST_TO_EAST], T0);
    expect(samples).toHaveLength(2);

    const [first, second] = samples;
    expect(first!.type).toBe('ship');
    expect(first!.id).toBe('s1');
    expect(first!.label).toBe('Boaty');
    expect(first!.lon).toBeCloseTo(-0.5, 9); // west edge at T0

    expect(second!.type).toBe('flight');
    expect(second!.id).toBe('f1');
    expect(second!.label).toBe('SWR1');
    expect(second!.lon).toBeCloseTo(0.5, 9); // east edge at T0
  });

  it('falls back to the entity id when name / callsign is blank', () => {
    const namelessShip: ShipTrack = { ...SHIP_WEST_TO_EAST, mmsi: '999', name: '  ' };
    const namelessFlight: FlightTrack = { ...FLIGHT_EAST_TO_WEST, hex: 'abc', callsign: null };
    const samples = buildPlaybackTripwireSamples([namelessFlight], [namelessShip], T0);
    expect(samples.find((s) => s.type === 'ship')!.label).toBe('999');
    expect(samples.find((s) => s.type === 'flight')!.label).toBe('abc');
  });

  it('returns nothing before a track starts (future entity)', () => {
    expect(buildPlaybackTripwireSamples([], [SHIP_WEST_TO_EAST], T0 - 1)).toEqual([]);
  });
});

// ─── Playback crossing detection (real interpolation) ─────────────────────────

describe('playback crossing detection', () => {
  it('counts a west→east ship crossing (LR) as the clock advances T0 → T1', () => {
    let state = sweep([], [SHIP_WEST_TO_EAST], T0, new Map(), false); // seed
    expect(useTripwireStore.getState().totalShip).toBe(0); // seed never counts

    state = sweep([], [SHIP_WEST_TO_EAST], T1, state.prev, state.seeded); // detect

    const tw = useTripwireStore.getState();
    expect(tw.totalShip).toBe(1);
    expect(tw.totalLR).toBe(1);
    expect(tw.totalRL).toBe(0);
    expect(tw.crossings).toHaveLength(1);
    expect(tw.crossings[0]!.type).toBe('ship');
    expect(tw.crossings[0]!.direction).toBe('LR');
    // Stamped with the SIMULATED cursor, not wall-clock.
    expect(tw.crossings[0]!.ts).toBe(T1);
  });

  it('counts an east→west flight crossing (RL) as the clock advances', () => {
    let state = sweep([FLIGHT_EAST_TO_WEST], [], T0, new Map(), false); // seed
    state = sweep([FLIGHT_EAST_TO_WEST], [], T1, state.prev, state.seeded); // detect

    const tw = useTripwireStore.getState();
    expect(tw.totalFlight).toBe(1);
    expect(tw.totalRL).toBe(1);
    expect(tw.crossings[0]!.direction).toBe('RL');
  });

  it('counts ships AND flights together against the same store tally', () => {
    let state = sweep([FLIGHT_EAST_TO_WEST], [SHIP_WEST_TO_EAST], T0, new Map(), false);
    state = sweep([FLIGHT_EAST_TO_WEST], [SHIP_WEST_TO_EAST], T1, state.prev, state.seeded);

    const tw = useTripwireStore.getState();
    expect(tw.totalShip).toBe(1);
    expect(tw.totalFlight).toBe(1);
    expect(tw.totalLR).toBe(1); // ship west→east
    expect(tw.totalRL).toBe(1); // flight east→west
    expect(tw.crossings).toHaveLength(2);
  });
});

// ─── Mode-transition guard (no double-count on the live⇄playback flip) ─────────

describe('mode-transition guard', () => {
  it('does not double-count when flipping to playback: the post-flip seed sweep records nothing', () => {
    // Pretend LIVE already counted one crossing for this vessel before the flip.
    useTripwireStore.setState({ line: VERTICAL_WIRE, totalShip: 1, totalLR: 1 });

    // Flip to playback ⇒ the watcher resets tracking (empty prev + unseeded).
    // The vessel is now on the EAST side; a stale baseline would have wrongly
    // logged a crossing. The seed sweep must record nothing.
    const seedState = sweep([], [{ ...SHIP_WEST_TO_EAST }], T1, new Map(), false);
    expect(useTripwireStore.getState().totalShip).toBe(1); // unchanged — no double-count
    expect(useTripwireStore.getState().totalLR).toBe(1);

    // A genuinely new playback crossing (east→west back over the wire) still counts.
    const shipBack: ShipTrack = {
      mmsi: 's1',
      name: 'Boaty',
      points: [
        { ts: T1, lat: 0, lon: 0.5, sog: 12, heading: 270 },
        { ts: T1 + 1000, lat: 0, lon: -0.5, sog: 12, heading: 270 },
      ],
    };
    sweep([], [shipBack], T1 + 1000, seedState.prev, seedState.seeded);

    const tw = useTripwireStore.getState();
    expect(tw.totalShip).toBe(2); // the new playback crossing was counted
    expect(tw.totalRL).toBe(1);
  });
});
