// @vitest-environment node
/**
 * Unit tests for the draw-tool entity selection glue (src/lib/draw/selectEntity.ts).
 *
 * Two layers are covered:
 *  1. The PURE decision core + snapshot builders ({@link planEntitySelection},
 *     {@link buildSnapshotShip}, {@link buildSnapshotAircraft}) — no store / DOM.
 *  2. The {@link selectDrawEntity} EXECUTOR against the REAL ship + flight stores
 *     (reset per-test). `window` is absent in the Node environment, so the
 *     `omniscope:flyToCoords` dispatch is a guarded no-op while the store
 *     selection + snapshot-injection side effects still run and are asserted.
 *
 * These pin the clickable-row behaviour for BOTH tools: selecting the entity
 * (so its inspector opens + halo highlights), cross-clearing the opposite entity
 * selection, the not-loaded snapshot fallback, and the live-vs-logged fly-to
 * target choice.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  planEntitySelection,
  buildSnapshotShip,
  buildSnapshotAircraft,
  selectDrawEntity,
  SHIP_FLY_HEIGHT_M,
  FLIGHT_FLY_HEIGHT_M,
  ENTITY_FLY_PITCH_DEG,
  type EntitySnapshot,
} from '../selectEntity';
import { useShipsStore } from '@/store/useShipsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import type { Ship } from '@/lib/ships/types';
import type { Aircraft } from '@/lib/flights/types';

const shipSnap = (over: Partial<EntitySnapshot> = {}): EntitySnapshot => ({
  type: 'ship',
  entityId: '111',
  entityLabel: 'BOATY',
  lat: 5,
  lon: 6,
  ...over,
});
const flightSnap = (over: Partial<EntitySnapshot> = {}): EntitySnapshot => ({
  type: 'flight',
  entityId: 'abc123',
  entityLabel: 'SWR42',
  lat: 7,
  lon: 8,
  ...over,
});

const liveShip = (over: Partial<Ship> = {}): Ship => ({
  mmsi: '111',
  name: 'BOATY',
  lat: 50,
  lon: 60,
  sog: 12,
  cog: 90,
  heading: 90,
  lastUpdate: 1000,
  shipType: 'cargo',
  navStatus: 0,
  ...over,
});
const liveAircraft = (over: Partial<Aircraft> = {}): Aircraft => ({
  icao24: 'abc123',
  callsign: 'SWR42',
  registration: null,
  aircraftType: null,
  category: null,
  longitude: 80,
  latitude: 70,
  altitudeM: 10000,
  velocityMS: 200,
  heading: 270,
  verticalRateMS: 0,
  squawk: null,
  onGround: false,
  isMilitary: false,
  isInteresting: false,
  lastContact: 1,
  originCountry: null,
  ...over,
});

// ─── planEntitySelection (pure) ───────────────────────────────────────────────

describe('planEntitySelection', () => {
  it('flies to the LIVE position and does NOT inject when the entity is loaded', () => {
    const plan = planEntitySelection(shipSnap(), { lat: 50, lon: 60 });
    expect(plan.injectSnapshot).toBe(false);
    expect(plan.flyTo).toEqual({
      latitude: 50,
      longitude: 60,
      height: SHIP_FLY_HEIGHT_M,
      pitch: ENTITY_FLY_PITCH_DEG,
    });
  });

  it('flies to the LOGGED position and injects when the entity is not loaded', () => {
    const plan = planEntitySelection(shipSnap({ lat: 5, lon: 6 }), null);
    expect(plan.injectSnapshot).toBe(true);
    expect(plan.flyTo).toEqual({
      latitude: 5,
      longitude: 6,
      height: SHIP_FLY_HEIGHT_M,
      pitch: ENTITY_FLY_PITCH_DEG,
    });
  });

  it('uses the flight fly-to height for flights', () => {
    const plan = planEntitySelection(flightSnap(), { lat: 70, lon: 80 });
    expect(plan.flyTo!.height).toBe(FLIGHT_FLY_HEIGHT_M);
  });

  it('does not inject and yields a null fly-to when not loaded and the snapshot has no finite position', () => {
    const plan = planEntitySelection(shipSnap({ lat: Number.NaN, lon: Number.NaN }), null);
    expect(plan.injectSnapshot).toBe(false);
    expect(plan.flyTo).toBeNull();
  });

  it('carries the entityId + type through onto the plan', () => {
    const plan = planEntitySelection(flightSnap({ entityId: 'deadbe' }), null);
    expect(plan.entityId).toBe('deadbe');
    expect(plan.type).toBe('flight');
  });
});

// ─── snapshot builders (pure) ─────────────────────────────────────────────────

describe('buildSnapshotShip', () => {
  it('produces a valid Ship at the logged position with the snapshot label', () => {
    const s = buildSnapshotShip(shipSnap({ entityId: '777', entityLabel: 'GHOST', lat: 1.5, lon: 2.5 }));
    expect(s.mmsi).toBe('777');
    expect(s.name).toBe('GHOST');
    expect(s.lat).toBe(1.5);
    expect(s.lon).toBe(2.5);
    expect(Number.isFinite(s.sog)).toBe(true);
  });

  it('leaves the name blank when the label is just the id (no real name known)', () => {
    const s = buildSnapshotShip(shipSnap({ entityId: '777', entityLabel: '777' }));
    expect(s.name).toBe('');
  });
});

describe('buildSnapshotAircraft', () => {
  it('produces a valid Aircraft at the logged position with the snapshot callsign', () => {
    const a = buildSnapshotAircraft(flightSnap({ entityId: 'ff00aa', entityLabel: 'BAW9', lat: 9.5, lon: -1.5 }));
    expect(a.icao24).toBe('ff00aa');
    expect(a.callsign).toBe('BAW9');
    expect(a.latitude).toBe(9.5);
    expect(a.longitude).toBe(-1.5);
  });

  it('leaves the callsign null when the label is just the id', () => {
    const a = buildSnapshotAircraft(flightSnap({ entityId: 'ff00aa', entityLabel: 'ff00aa' }));
    expect(a.callsign).toBeNull();
  });
});

// ─── selectDrawEntity (executor, real stores) ─────────────────────────────────

describe('selectDrawEntity', () => {
  beforeEach(() => {
    useShipsStore.setState({ ships: new Map(), selectedMmsi: null });
    useFlightsStore.setState({ aircraft: new Map(), selectedIcao24: null });
  });

  it('selects a LOADED ship, cross-clears the flight selection, and does not overwrite the live record', () => {
    useShipsStore.setState({ ships: new Map([['111', liveShip()]]) });
    useFlightsStore.setState({ selectedIcao24: 'previously-selected' });

    const plan = selectDrawEntity(shipSnap({ lat: 5, lon: 6 })); // logged pos differs from live (50,60)

    expect(useShipsStore.getState().selectedMmsi).toBe('111');
    expect(useFlightsStore.getState().selectedIcao24).toBeNull(); // cross-cleared
    expect(plan.injectSnapshot).toBe(false);
    // Flies to the LIVE position, not the logged one.
    expect(plan.flyTo).toMatchObject({ latitude: 50, longitude: 60 });
    // The live record is untouched (still the real vessel, not a synthetic snapshot).
    expect(useShipsStore.getState().ships.get('111')!.lat).toBe(50);
  });

  it('injects a snapshot + selects a NOT-loaded ship and flies to the logged position', () => {
    const plan = selectDrawEntity(shipSnap({ entityId: '999', entityLabel: 'GHOST', lat: 12, lon: -3 }));

    expect(plan.injectSnapshot).toBe(true);
    expect(useShipsStore.getState().selectedMmsi).toBe('999');
    const injected = useShipsStore.getState().ships.get('999');
    expect(injected).toBeDefined();
    expect(injected!.lat).toBe(12);
    expect(injected!.lon).toBe(-3);
    expect(injected!.name).toBe('GHOST');
    expect(plan.flyTo).toMatchObject({ latitude: 12, longitude: -3, height: SHIP_FLY_HEIGHT_M });
  });

  it('selects a LOADED flight, cross-clears the ship selection, and flies to its live position', () => {
    useFlightsStore.setState({ aircraft: new Map([['abc123', liveAircraft()]]) });
    useShipsStore.setState({ selectedMmsi: 'previously-selected' });

    const plan = selectDrawEntity(flightSnap({ lat: 7, lon: 8 })); // logged differs from live (70,80)

    expect(useFlightsStore.getState().selectedIcao24).toBe('abc123');
    expect(useShipsStore.getState().selectedMmsi).toBeNull(); // cross-cleared
    expect(plan.injectSnapshot).toBe(false);
    expect(plan.flyTo).toMatchObject({ latitude: 70, longitude: 80, height: FLIGHT_FLY_HEIGHT_M });
  });

  it('injects a snapshot + selects a NOT-loaded flight without clobbering the rest of the aircraft map', () => {
    // A different live aircraft is already loaded; it must survive the additive merge.
    useFlightsStore.setState({ aircraft: new Map([['other', liveAircraft({ icao24: 'other' })]]) });

    const plan = selectDrawEntity(flightSnap({ entityId: 'ghost1', entityLabel: 'GHOST', lat: -4, lon: 9 }));

    expect(plan.injectSnapshot).toBe(true);
    expect(useFlightsStore.getState().selectedIcao24).toBe('ghost1');
    const map = useFlightsStore.getState().aircraft;
    expect(map.get('ghost1')!.latitude).toBe(-4);
    expect(map.get('ghost1')!.longitude).toBe(9);
    expect(map.get('other')).toBeDefined(); // pre-existing aircraft preserved
  });

  // ── { fly: false }: tripwire + geofence rows select WITHOUT moving the camera ──

  it('selects a LOADED ship but suppresses the camera fly when { fly: false }', () => {
    useShipsStore.setState({ ships: new Map([['111', liveShip()]]) });
    useFlightsStore.setState({ selectedIcao24: 'previously-selected' });

    const plan = selectDrawEntity(shipSnap({ lat: 5, lon: 6 }), { fly: false });

    // Selection + highlight (+ cross-clear of the opposite entity) still happen…
    expect(useShipsStore.getState().selectedMmsi).toBe('111');
    expect(useFlightsStore.getState().selectedIcao24).toBeNull();
    // …but no camera target is produced, so nothing is dispatched to the camera.
    expect(plan.flyTo).toBeNull();
  });

  it('injects + selects a NOT-loaded ship with no camera fly when { fly: false }', () => {
    const plan = selectDrawEntity(
      shipSnap({ entityId: '999', entityLabel: 'GHOST', lat: 12, lon: -3 }),
      { fly: false },
    );

    // The not-loaded snapshot is still injected so the inspector has data to show…
    expect(plan.injectSnapshot).toBe(true);
    expect(useShipsStore.getState().selectedMmsi).toBe('999');
    expect(useShipsStore.getState().ships.get('999')).toBeDefined();
    // …and still no camera fly.
    expect(plan.flyTo).toBeNull();
  });

  it('selects a LOADED flight but suppresses the camera fly when { fly: false }', () => {
    useFlightsStore.setState({ aircraft: new Map([['abc123', liveAircraft()]]) });
    useShipsStore.setState({ selectedMmsi: 'previously-selected' });

    const plan = selectDrawEntity(flightSnap({ lat: 7, lon: 8 }), { fly: false });

    expect(useFlightsStore.getState().selectedIcao24).toBe('abc123');
    expect(useShipsStore.getState().selectedMmsi).toBeNull();
    expect(plan.flyTo).toBeNull();
  });

  it('still flies by default when no options are passed (the fly defaults to true)', () => {
    useShipsStore.setState({ ships: new Map([['111', liveShip()]]) });

    const plan = selectDrawEntity(shipSnap({ lat: 5, lon: 6 }));

    expect(useShipsStore.getState().selectedMmsi).toBe('111');
    // Default keeps the camera fly-to (the live position) — the API default is
    // unchanged; both current callers opt out explicitly via { fly: false }.
    expect(plan.flyTo).toMatchObject({ latitude: 50, longitude: 60 });
  });
});
