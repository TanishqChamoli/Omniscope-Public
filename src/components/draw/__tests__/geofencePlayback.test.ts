// @vitest-environment node
/**
 * Integration tests for the PLAYBACK geofence occupancy path.
 *
 * Exercises the REAL pieces the `PlaybackGeofenceWatcher` wires together — the
 * playback interpolation engine (`buildShip/FlightPositionsAt` via
 * `buildPlaybackGeofenceSamples`), the shared `pointInPolygon` containment core,
 * the pure `reconcileMembers` diff, and the real `useGeofenceStore` — with no
 * mocks. The only thing not covered here is the trivial `setInterval`/`getState`
 * plumbing inside the component effect.
 *
 * Runs in the Node environment; the persisted Zustand store works in-memory
 * without a DOM (matching the existing playback / tripwire store tests).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { buildPlaybackGeofenceSamples } from '../PlaybackGeofenceWatcher';
import { pointInPolygon, type LatLon } from '@/lib/draw/geometry';
import { reconcileMembers, countByType } from '@/lib/draw/geofence';
import type { FlightTrack, ShipTrack } from '@/lib/playback/types';
import { useGeofenceStore, type Geofence, type ZonePollUpdate } from '@/store/useGeofenceStore';

const ll = (lat: number, lon: number): LatLon => ({ lat, lon });

// A monitored box: lat 25…27, lon 55…57.
const ZONE_RING: LatLon[] = [ll(25, 55), ll(25, 57), ll(27, 57), ll(27, 55)];
const ZONE_ID = 'zone-test';

const T0 = 1000;
const T1 = 2000;

/** Build a drawn-zone record with a known id + ring for the store. */
function makeZone(): Geofence {
  return {
    id: ZONE_ID,
    name: 'Test Zone',
    ring: ZONE_RING,
    source: 'drawn',
    alertOnEntry: false,
    createdAt: 0,
    members: {},
    totalEntries: 0,
    totalExits: 0,
  };
}

// A vessel sailing west (outside, lon 50) → east (inside the box, lon 56).
const SHIP_ENTERING: ShipTrack = {
  mmsi: 's1',
  name: 'Boaty',
  shipTypeCode: 70,
  points: [
    { ts: T0, lat: 26, lon: 50, sog: 12, heading: 90 }, // outside (west of zone)
    { ts: T1, lat: 26, lon: 56, sog: 12, heading: 90 }, // inside the box
  ],
};

// An aircraft flying west (outside) → east (inside the box) over the same span.
const FLIGHT_ENTERING: FlightTrack = {
  hex: 'f1',
  callsign: 'SWR1',
  dbFlags: 0,
  points: [
    { ts: T0, lat: 26, lon: 50, alt: 35000, gs: 420, track: 90 }, // outside
    { ts: T1, lat: 26, lon: 56, alt: 35000, gs: 420, track: 90 }, // inside
  ],
};

// A vessel starting inside (lon 56) and leaving to the east (outside, lon 60).
const SHIP_LEAVING: ShipTrack = {
  mmsi: 's2',
  name: 'Exity',
  shipTypeCode: 70,
  points: [
    { ts: T0, lat: 26, lon: 56, sog: 12, heading: 90 }, // inside the box
    { ts: T1, lat: 26, lon: 60, sog: 12, heading: 90 }, // outside (east of zone)
  ],
};

/**
 * Run one playback occupancy sweep exactly as `PlaybackGeofenceWatcher` does:
 * build samples at the cursor, filter each zone's ring with `pointInPolygon`,
 * reconcile against the zone's current members, and apply the batched poll to
 * the real store stamped with the simulated cursor.
 *
 * @param seeded Whether a baseline has already been established before this
 *               sweep (controls the seed flag, mirroring `seededRef`).
 */
function sweep(
  flightTracks: FlightTrack[],
  shipTracks: ShipTrack[],
  t: number,
  seeded: boolean,
): { seeded: true } {
  const samples = buildPlaybackGeofenceSamples(flightTracks, shipTracks, t);
  const zones = useGeofenceStore.getState().zones;
  // Wall-clock `since` (dwell basis), as the watcher does; events stamp with `t`.
  const now = Date.now();
  const updates: ZonePollUpdate[] = zones.map((zone) => {
    const inside = samples.filter((s) => pointInPolygon(s.lat, s.lon, zone.ring));
    const { members, entered, exited } = reconcileMembers(zone.members, inside, now);
    return { zoneId: zone.id, members, entered, exited };
  });
  useGeofenceStore.getState().applyPoll(updates, t, !seeded);
  return { seeded: true };
}

beforeEach(() => {
  useGeofenceStore.setState({ zones: [], events: [], nextZoneNum: 1, lastAlert: null });
});

// ─── buildPlaybackGeofenceSamples ─────────────────────────────────────────────

describe('buildPlaybackGeofenceSamples', () => {
  it('interpolates ship + flight positions at the cursor (ships first, then flights)', () => {
    const samples = buildPlaybackGeofenceSamples([FLIGHT_ENTERING], [SHIP_ENTERING], T0);
    expect(samples).toHaveLength(2);

    const [first, second] = samples;
    expect(first!.type).toBe('ship');
    expect(first!.entityId).toBe('s1');
    expect(first!.entityLabel).toBe('Boaty');
    expect(first!.lon).toBeCloseTo(50, 9); // west / outside at T0

    expect(second!.type).toBe('flight');
    expect(second!.entityId).toBe('f1');
    expect(second!.entityLabel).toBe('SWR1');
    expect(second!.lon).toBeCloseTo(50, 9);
  });

  it('falls back to the entity id when name / callsign is blank', () => {
    const namelessShip: ShipTrack = { ...SHIP_ENTERING, mmsi: '999', name: '  ' };
    const namelessFlight: FlightTrack = { ...FLIGHT_ENTERING, hex: 'abc', callsign: null };
    const samples = buildPlaybackGeofenceSamples([namelessFlight], [namelessShip], T0);
    expect(samples.find((s) => s.type === 'ship')!.entityLabel).toBe('999');
    expect(samples.find((s) => s.type === 'flight')!.entityLabel).toBe('abc');
  });

  it('returns nothing before a track starts (future entity)', () => {
    expect(buildPlaybackGeofenceSamples([], [SHIP_ENTERING], T0 - 1)).toEqual([]);
  });
});

// ─── Playback occupancy detection (real interpolation + containment) ──────────

describe('playback occupancy detection', () => {
  it('logs a ship ENTRY as the clock advances T0 → T1 (outside → inside)', () => {
    useGeofenceStore.setState({ zones: [makeZone()] });

    const s0 = sweep([], [SHIP_ENTERING], T0, false); // seed: ship still outside
    let zone = useGeofenceStore.getState().zones[0]!;
    expect(countByType(zone.members).total).toBe(0); // nothing inside at seed
    expect(useGeofenceStore.getState().events).toHaveLength(0); // seed never logs

    sweep([], [SHIP_ENTERING], T1, s0.seeded); // detect: ship now inside

    zone = useGeofenceStore.getState().zones[0]!;
    expect(countByType(zone.members).ship).toBe(1);
    expect(zone.members['s1']).toBeDefined();
    expect(zone.totalEntries).toBe(1);
    expect(zone.totalExits).toBe(0);

    const events = useGeofenceStore.getState().events;
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('entry');
    expect(events[0]!.type).toBe('ship');
    expect(events[0]!.entityId).toBe('s1');
    // Stamped with the SIMULATED cursor (parity with the playback tripwire).
    expect(events[0]!.ts).toBe(T1);
    // Position is logged so the event row can fly the camera there.
    expect(events[0]!.lat).toBeCloseTo(26, 9);
    expect(events[0]!.lon).toBeCloseTo(56, 9);
  });

  it('logs a flight ENTRY as the clock advances (outside → inside)', () => {
    useGeofenceStore.setState({ zones: [makeZone()] });

    const s0 = sweep([FLIGHT_ENTERING], [], T0, false); // seed
    sweep([FLIGHT_ENTERING], [], T1, s0.seeded); // detect

    const zone = useGeofenceStore.getState().zones[0]!;
    expect(countByType(zone.members).flight).toBe(1);
    expect(zone.members['f1']).toBeDefined();
    expect(zone.totalEntries).toBe(1);
    expect(useGeofenceStore.getState().events[0]!.type).toBe('flight');
  });

  it('logs an EXIT as an entity leaves the zone (inside → outside)', () => {
    useGeofenceStore.setState({ zones: [makeZone()] });

    const s0 = sweep([], [SHIP_LEAVING], T0, false); // seed: ship inside
    let zone = useGeofenceStore.getState().zones[0]!;
    expect(countByType(zone.members).total).toBe(1); // baseline occupant
    expect(useGeofenceStore.getState().events).toHaveLength(0); // seed never logs

    sweep([], [SHIP_LEAVING], T1, s0.seeded); // detect: ship now outside

    zone = useGeofenceStore.getState().zones[0]!;
    expect(countByType(zone.members).total).toBe(0); // left the zone
    expect(zone.totalExits).toBe(1);
    expect(zone.totalEntries).toBe(0);

    const events = useGeofenceStore.getState().events;
    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe('exit');
    expect(events[0]!.entityId).toBe('s2');
  });

  it('counts a ship AND a flight inside the same zone together', () => {
    useGeofenceStore.setState({ zones: [makeZone()] });

    const s0 = sweep([FLIGHT_ENTERING], [SHIP_ENTERING], T0, false); // seed (both outside)
    sweep([FLIGHT_ENTERING], [SHIP_ENTERING], T1, s0.seeded); // detect (both inside)

    const zone = useGeofenceStore.getState().zones[0]!;
    const counts = countByType(zone.members);
    expect(counts.ship).toBe(1);
    expect(counts.flight).toBe(1);
    expect(counts.total).toBe(2);
    expect(zone.totalEntries).toBe(2);
    expect(useGeofenceStore.getState().events).toHaveLength(2);
  });

  it('records nothing for an entity that never enters the zone', () => {
    useGeofenceStore.setState({ zones: [makeZone()] });

    // A vessel that stays west of the zone for the whole span.
    const passerby: ShipTrack = {
      mmsi: 's9',
      name: 'Passerby',
      shipTypeCode: 70,
      points: [
        { ts: T0, lat: 26, lon: 48, sog: 12, heading: 90 },
        { ts: T1, lat: 26, lon: 52, sog: 12, heading: 90 }, // still outside (lon < 55)
      ],
    };

    const s0 = sweep([], [passerby], T0, false);
    sweep([], [passerby], T1, s0.seeded);

    const zone = useGeofenceStore.getState().zones[0]!;
    expect(countByType(zone.members).total).toBe(0);
    expect(zone.totalEntries).toBe(0);
    expect(useGeofenceStore.getState().events).toHaveLength(0);
  });

  it('preserves a continuing occupant across consecutive detect sweeps (no re-entry)', () => {
    useGeofenceStore.setState({ zones: [makeZone()] });

    const s0 = sweep([], [SHIP_ENTERING], T0, false); // seed (outside)
    const s1 = sweep([], [SHIP_ENTERING], T1, s0.seeded); // entry at T1

    // A third sweep with the entity still inside must NOT log a second entry.
    sweep([], [SHIP_ENTERING], T1, s1.seeded);

    const zone = useGeofenceStore.getState().zones[0]!;
    expect(zone.totalEntries).toBe(1); // still just the one entry
    expect(countByType(zone.members).total).toBe(1);
    expect(useGeofenceStore.getState().events).toHaveLength(1);
  });
});

// ─── Seed / re-seed guard (no replay of historical occupancy) ─────────────────

describe('seed guard', () => {
  it('a seed sweep establishes baseline membership without logging or tallying', () => {
    useGeofenceStore.setState({ zones: [makeZone()] });

    // Seed while the ship is ALREADY inside (lon 56 at T0): the occupant is
    // recorded as a member but generates no entry event and no tally bump.
    sweep([], [SHIP_LEAVING], T0, false);

    const zone = useGeofenceStore.getState().zones[0]!;
    expect(countByType(zone.members).total).toBe(1); // baseline member present
    expect(zone.totalEntries).toBe(0); // but NOT counted as an entry
    expect(useGeofenceStore.getState().events).toHaveLength(0); // and NOT logged
  });
});
