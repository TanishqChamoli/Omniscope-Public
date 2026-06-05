import { describe, it, expect } from 'vitest';
import { shipEquals, computeShipUpsert, computeViewportMerge, useShipsStore, type TrackPoint } from '../useShipsStore';
import type { Ship } from '@/lib/ships/types';

/** Build a fully-populated Ship for diff tests; override any field per-case. */
function makeShip(overrides: Partial<Ship> = {}): Ship {
  return {
    mmsi: '123456789',
    name: 'EVER GIVEN',
    lat: 30.02,
    lon: 32.58,
    sog: 12.4,
    cog: 145,
    heading: 147,
    lastUpdate: 1_700_000_000_000,
    shipType: 'cargo',
    navStatus: 0,
    flag: 'PA',
    imo: 9811000,
    callSign: 'H3RC',
    lengthM: 400,
    widthM: 59,
    draughtM: 14.5,
    destination: 'ROTTERDAM',
    eta: '05-01 12:00',
    ...overrides,
  };
}

/** A track point consistent with makeShip()'s position + timestamp. */
function trackFor(ship: Ship): TrackPoint {
  return { lat: ship.lat, lon: ship.lon, t: ship.lastUpdate };
}

// ─── shipEquals (audit #3 / #7 — diff core) ──────────────────────────────────
//
// upsertShips uses shipEquals to decide whether an incoming AIS report genuinely
// changed a vessel. It must compare EVERY field (dynamic position/kinematics
// plus all optional static-data fields) so a real update is never mistaken for a
// no-op and a no-op is never mistaken for a change.

describe('shipEquals', () => {
  it('returns true for two identical ships', () => {
    expect(shipEquals(makeShip(), makeShip())).toBe(true);
  });

  it('detects a latitude change', () => {
    expect(shipEquals(makeShip(), makeShip({ lat: 30.03 }))).toBe(false);
  });

  it('detects a longitude change', () => {
    expect(shipEquals(makeShip(), makeShip({ lon: 32.59 }))).toBe(false);
  });

  it('detects a speed-over-ground change', () => {
    expect(shipEquals(makeShip(), makeShip({ sog: 0 }))).toBe(false);
  });

  it('detects a course-over-ground change', () => {
    expect(shipEquals(makeShip(), makeShip({ cog: 200 }))).toBe(false);
  });

  it('detects a heading change', () => {
    expect(shipEquals(makeShip(), makeShip({ heading: 90 }))).toBe(false);
  });

  it('detects a lastUpdate change (the AIS report time)', () => {
    expect(shipEquals(makeShip(), makeShip({ lastUpdate: 1_700_000_005_000 }))).toBe(false);
  });

  it('detects a navStatus change', () => {
    expect(shipEquals(makeShip(), makeShip({ navStatus: 1 }))).toBe(false);
  });

  it('detects a name change', () => {
    expect(shipEquals(makeShip(), makeShip({ name: 'EVER GIVE' }))).toBe(false);
  });

  it('detects a shipType change', () => {
    expect(shipEquals(makeShip(), makeShip({ shipType: 'tanker' }))).toBe(false);
  });

  it('detects a source (provenance) change — AIS ↔ VesselFinder re-tints the marker', () => {
    expect(shipEquals(makeShip({ source: 'ais' }), makeShip({ source: 'vesselfinder' }))).toBe(false);
  });

  it('detects a destination change (optional field present → different value)', () => {
    expect(shipEquals(makeShip(), makeShip({ destination: 'HAMBURG' }))).toBe(false);
  });

  it('detects an optional field going from present to absent', () => {
    const present = makeShip({ destination: 'ROTTERDAM' });
    const absent = makeShip({ destination: undefined });
    expect(shipEquals(present, absent)).toBe(false);
  });

  it('detects a draught change', () => {
    expect(shipEquals(makeShip(), makeShip({ draughtM: 15 }))).toBe(false);
  });

  it('treats two ships with all optional fields absent as equal', () => {
    const bare = (): Ship => ({
      mmsi: '999', name: '', lat: 1, lon: 2, sog: 0, cog: 0, heading: 0,
      lastUpdate: 100, shipType: 'other', navStatus: 0,
    });
    expect(shipEquals(bare(), bare())).toBe(true);
  });
});

// ─── computeShipUpsert (audit #3 / #7 — lazy copy-on-write + no-op skip) ──────

describe('computeShipUpsert', () => {
  it('reports no change and returns the SAME map references for an identical poll', () => {
    const ship = makeShip();
    const prevShips = new Map<string, Ship>([[ship.mmsi, ship]]);
    const prevTracks = new Map<string, TrackPoint[]>([[ship.mmsi, [trackFor(ship)]]]);

    const result = computeShipUpsert(prevShips, prevTracks, [makeShip()]);

    expect(result.changed).toBe(false);
    // #7: same references → upsertShips returns `state` → zustand notifies nobody.
    expect(result.ships).toBe(prevShips);
    expect(result.tracks).toBe(prevTracks);
  });

  it('adds a brand-new ship (empty store) and reports changed', () => {
    const result = computeShipUpsert(new Map(), new Map(), [makeShip()]);

    expect(result.changed).toBe(true);
    expect(result.ships.size).toBe(1);
    expect(result.ships.get('123456789')).toBeDefined();
    // First sighting seeds a one-point track.
    expect(result.tracks.get('123456789')).toEqual([trackFor(makeShip())]);
  });

  it('clones ships into a NEW map when a vessel moves, and appends a track point', () => {
    const ship = makeShip();
    const prevShips = new Map<string, Ship>([[ship.mmsi, ship]]);
    const prevTracks = new Map<string, TrackPoint[]>([[ship.mmsi, [trackFor(ship)]]]);

    const moved = makeShip({ lat: 31, lon: 33, lastUpdate: ship.lastUpdate + 5000 });
    const result = computeShipUpsert(prevShips, prevTracks, [moved]);

    expect(result.changed).toBe(true);
    // #3: a changed slice gets a NEW map reference so its subscribers re-render…
    expect(result.ships).not.toBe(prevShips);
    expect(result.ships.get(ship.mmsi)).toBe(moved);
    // …and the track gains the new position (oldest→newest).
    expect(result.tracks).not.toBe(prevTracks);
    expect(result.tracks.get(ship.mmsi)).toHaveLength(2);
  });

  it('keeps the tracks map reference when only static data changed (#3 slice independence)', () => {
    // Same position + same lastUpdate, but the name changed (static-data message).
    const ship = makeShip();
    const prevShips = new Map<string, Ship>([[ship.mmsi, ship]]);
    const prevTracks = new Map<string, TrackPoint[]>([[ship.mmsi, [trackFor(ship)]]]);

    const renamed = makeShip({ name: 'EVERGIVEN' });
    const result = computeShipUpsert(prevShips, prevTracks, [renamed]);

    expect(result.changed).toBe(true);
    // ships slice changed → new reference.
    expect(result.ships).not.toBe(prevShips);
    expect(result.ships.get(ship.mmsi)).toBe(renamed);
    // tracks slice did NOT change (same lat/lon) → SAME reference, so a
    // tracks-only consumer is not invalidated.
    expect(result.tracks).toBe(prevTracks);
  });

  it('reuses the EXISTING object reference for an unchanged ship in a mixed poll', () => {
    const a = makeShip({ mmsi: 'A', lat: 10, lon: 10 });
    const b = makeShip({ mmsi: 'B', lat: 20, lon: 20 });
    const prevShips = new Map<string, Ship>([['A', a], ['B', b]]);
    const prevTracks = new Map<string, TrackPoint[]>([
      ['A', [trackFor(a)]],
      ['B', [trackFor(b)]],
    ]);

    // A is unchanged; B moved.
    const bMoved = makeShip({ mmsi: 'B', lat: 21, lon: 21, lastUpdate: b.lastUpdate + 5000 });
    const result = computeShipUpsert(prevShips, prevTracks, [makeShip({ mmsi: 'A', lat: 10, lon: 10 }), bMoved]);

    expect(result.changed).toBe(true);
    // The untouched ship keeps its original object reference inside the new map.
    expect(result.ships.get('A')).toBe(a);
    expect(result.ships.get('B')).toBe(bMoved);
  });

  it('is upsert-only: a vessel absent from the poll is NOT removed (pruneShips owns removal)', () => {
    const a = makeShip({ mmsi: 'A' });
    const b = makeShip({ mmsi: 'B' });
    const prevShips = new Map<string, Ship>([['A', a], ['B', b]]);
    const prevTracks = new Map<string, TrackPoint[]>([['A', [trackFor(a)]], ['B', [trackFor(b)]]]);

    // Poll only carries A (unchanged). B must survive untouched.
    const result = computeShipUpsert(prevShips, prevTracks, [makeShip({ mmsi: 'A' })]);

    expect(result.changed).toBe(false);
    expect(result.ships.get('B')).toBe(b);
    expect(result.ships.size).toBe(2);
  });
});

// ─── computeViewportMerge (add-only / AIS-preferred densification merge) ──────
//
// mergeViewportShips folds on-demand VesselFinder viewport vessels into the
// unified ships map. Policy: ADD only vessels whose key is not already present
// (a live AIS fix, or a VF record already in the global feed, always wins so the
// coarse VF snapshot never clobbers live kinematics). Lazy copy-on-write: the
// map is cloned only when a genuinely new vessel is added; otherwise the SAME
// reference is returned so zustand notifies nobody.

describe('computeViewportMerge', () => {
  it('adds a VF-only vessel that is not already in the map', () => {
    const ais = makeShip({ mmsi: 'A', source: 'ais' });
    const prev = new Map<string, Ship>([['A', ais]]);

    const vf = makeShip({ mmsi: 'B', source: 'vesselfinder' });
    const result = computeViewportMerge(prev, [vf]);

    expect(result.changed).toBe(true);
    expect(result.ships.size).toBe(2);
    expect(result.ships.get('B')).toBe(vf);
    // New reference (cloned) so subscribers re-render.
    expect(result.ships).not.toBe(prev);
  });

  it('does NOT overwrite an existing AIS vessel with the same MMSI (AIS wins)', () => {
    const ais = makeShip({ mmsi: '477123456', source: 'ais', lat: 10, lon: 10, sog: 12 });
    const prev = new Map<string, Ship>([['477123456', ais]]);

    // Same MMSI arrives from the viewport endpoint with a stale/coarse position.
    const vf = makeShip({ mmsi: '477123456', source: 'vesselfinder', lat: 99, lon: 99, sog: 0 });
    const result = computeViewportMerge(prev, [vf]);

    expect(result.changed).toBe(false);
    // Same reference + the AIS object is untouched.
    expect(result.ships).toBe(prev);
    expect(result.ships.get('477123456')).toBe(ais);
  });

  it('does NOT duplicate a VF vessel already present under the same key', () => {
    const existingVf = makeShip({ mmsi: 'vfsfl:51508:-128', source: 'vesselfinder' });
    const prev = new Map<string, Ship>([['vfsfl:51508:-128', existingVf]]);

    const sameVf = makeShip({ mmsi: 'vfsfl:51508:-128', source: 'vesselfinder', sog: 3 });
    const result = computeViewportMerge(prev, [sameVf]);

    expect(result.changed).toBe(false);
    expect(result.ships).toBe(prev);
    expect(result.ships.get('vfsfl:51508:-128')).toBe(existingVf);
  });

  it('reports no change and returns the SAME map for an empty viewport result', () => {
    const prev = new Map<string, Ship>([['A', makeShip({ mmsi: 'A' })]]);
    const result = computeViewportMerge(prev, []);
    expect(result.changed).toBe(false);
    expect(result.ships).toBe(prev);
  });

  it('adds multiple new vessels in one merge and clones the map exactly once', () => {
    const prev = new Map<string, Ship>([['A', makeShip({ mmsi: 'A' })]]);
    const result = computeViewportMerge(prev, [
      makeShip({ mmsi: 'B', source: 'vesselfinder' }),
      makeShip({ mmsi: 'C', source: 'vesselfinder' }),
    ]);
    expect(result.changed).toBe(true);
    expect(result.ships.size).toBe(3);
    expect(result.ships).not.toBe(prev);
  });

  it('tags a merged vessel that arrives without a source as vesselfinder', () => {
    const prev = new Map<string, Ship>();
    const untagged = makeShip({ mmsi: 'B', source: undefined });
    const result = computeViewportMerge(prev, [untagged]);
    expect(result.ships.get('B')!.source).toBe('vesselfinder');
  });

  it('keeps each new vessel object reference when no source rewrite is needed', () => {
    const prev = new Map<string, Ship>();
    const vf = makeShip({ mmsi: 'B', source: 'vesselfinder' });
    const result = computeViewportMerge(prev, [vf]);
    // Already source-tagged → stored as-is (no clone of the ship object).
    expect(result.ships.get('B')).toBe(vf);
  });

  it('never mutates the input map', () => {
    const prev = new Map<string, Ship>([['A', makeShip({ mmsi: 'A' })]]);
    computeViewportMerge(prev, [makeShip({ mmsi: 'B', source: 'vesselfinder' })]);
    expect(prev.size).toBe(1);
    expect(prev.has('B')).toBe(false);
  });
});

// ─── mergeViewportShips (store action wiring) ─────────────────────────────────
//
// The action drives computeViewportMerge into the live zustand store and only
// commits a new `ships` map when something actually changed.

describe('useShipsStore.mergeViewportShips', () => {
  it('merges VF-only vessels into the live ships map (add-only)', () => {
    const store = useShipsStore.getState();
    store.clearShips();
    store.upsertShips([makeShip({ mmsi: '477000001', source: 'ais' })]);

    useShipsStore.getState().mergeViewportShips([
      makeShip({ mmsi: '477000002', source: 'vesselfinder' }),
    ]);

    const ships = useShipsStore.getState().ships;
    expect(ships.size).toBe(2);
    expect(ships.get('477000002')!.source).toBe('vesselfinder');
    store.clearShips();
  });

  it('leaves the existing AIS record intact when a VF dupe MMSI arrives', () => {
    const store = useShipsStore.getState();
    store.clearShips();
    const ais = makeShip({ mmsi: '477000003', source: 'ais', lat: 1, lon: 2 });
    store.upsertShips([ais]);
    const before = useShipsStore.getState().ships;

    useShipsStore.getState().mergeViewportShips([
      makeShip({ mmsi: '477000003', source: 'vesselfinder', lat: 88, lon: 88 }),
    ]);

    const after = useShipsStore.getState().ships;
    // No change → same map reference; AIS position preserved.
    expect(after).toBe(before);
    expect(after.get('477000003')!.lat).toBe(1);
    expect(after.get('477000003')!.source).toBe('ais');
    store.clearShips();
  });

  it('does not append track points for merged VF vessels', () => {
    const store = useShipsStore.getState();
    store.clearShips();

    useShipsStore.getState().mergeViewportShips([
      makeShip({ mmsi: 'vfsfl:1000:2000', source: 'vesselfinder' }),
    ]);

    const tracks = useShipsStore.getState().tracks;
    expect(tracks.has('vfsfl:1000:2000')).toBe(false);
    store.clearShips();
  });
});
