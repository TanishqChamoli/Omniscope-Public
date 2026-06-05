/**
 * Shared "select an entity from a draw-tool log row" glue for the TRIPWIRE +
 * GEOFENCE panels.
 *
 * Unlike the pure {@link import('./geometry')} / {@link import('./tripwire')} /
 * {@link import('./geofence')} cores, this module is the selection + camera glue:
 * it reads the live ship / flight stores, sets the selected entity (so its
 * inspector opens and its selection halo highlights it on the globe — mirroring
 * the existing globe-click / search-result selection pattern), and — only when
 * the caller opts in via {@link SelectEntityOptions.fly} — dispatches the
 * `omniscope:flyToCoords` camera-bridge event. Both current callers (the
 * tripwire + geofence panels) pass `{ fly: false }`, so a row click highlights
 * + rings + inspects WITHOUT moving the camera.
 *
 * The decision core ({@link planEntitySelection}) and the snapshot builders are
 * kept pure and store-free so they unit-test in the Node environment; only
 * {@link selectDrawEntity} touches the stores and the `window` event bus (the
 * latter guarded so it is a no-op under Node).
 *
 * ### Not-loaded fallback
 *
 * Ships / flights are viewport-bounded — only entities currently in view live in
 * `useShipsStore.ships` / `useFlightsStore.aircraft`. A logged crossing / zone
 * event may reference an entity that has since panned out of view or aged out of
 * the store. In that case we synthesise a minimal record from the row's logged
 * snapshot (position + label) and inject it so the inspector has something to
 * show — so a click always surfaces SOMETHING (and, if the caller opts into the
 * camera fly, frames the logged position).
 */

import type { LatLon } from './geometry';
import type { Ship } from '@/lib/ships/types';
import type { Aircraft } from '@/lib/flights/types';
import { useShipsStore } from '@/store/useShipsStore';
import { useFlightsStore } from '@/store/useFlightsStore';

/** Entity kind that a draw tool can log. */
export type DrawEntityType = 'ship' | 'flight';

/**
 * The logged snapshot of an entity captured on a tripwire crossing or a geofence
 * entry/exit, carrying just enough to re-select + fly to it later.
 */
export interface EntitySnapshot {
  /** Entity kind. */
  type: DrawEntityType;
  /** Stable id — MMSI for ships, ICAO24 (hex) for flights. */
  entityId: string;
  /** Human-readable label (vessel name / callsign), falling back to the id. */
  entityLabel: string;
  /** Logged latitude at event time (decimal degrees). */
  lat: number;
  /** Logged longitude at event time (decimal degrees). */
  lon: number;
}

/** Camera fly-to height (m) when framing a selected ship — matches SearchBox. */
export const SHIP_FLY_HEIGHT_M = 50_000;
/** Camera fly-to height (m) when framing a selected flight — matches SearchBox. */
export const FLIGHT_FLY_HEIGHT_M = 150_000;
/** Camera pitch (deg) used when flying to a selected entity — matches SearchBox. */
export const ENTITY_FLY_PITCH_DEG = -45;

/** The `omniscope:flyToCoords` detail to frame an entity. */
export interface EntityFlyTo {
  latitude: number;
  longitude: number;
  height: number;
  pitch: number;
}

/** The resolved plan for selecting a logged entity. */
export interface SelectPlan {
  type: DrawEntityType;
  entityId: string;
  /**
   * `true` when the entity is NOT currently in its live store, so the logged
   * snapshot must be injected for the inspector to have something to show.
   */
  injectSnapshot: boolean;
  /**
   * Camera target — the entity's LIVE position when it is loaded, else the
   * logged snapshot position. `null` when neither has a finite position (so the
   * caller skips the camera fly but can still select).
   */
  flyTo: EntityFlyTo | null;
}

/**
 * Decide how to select a logged entity: whether to inject its snapshot (because
 * it is not currently loaded) and where to fly the camera (its live position
 * when loaded, else the logged position).
 *
 * Pure — no store or DOM access — so it unit-tests directly.
 *
 * @param snap   The logged entity snapshot from the crossing / event row.
 * @param loaded The entity's current live position if it is loaded in its store,
 *               or `null` when it has panned out of view / aged out.
 */
export function planEntitySelection(snap: EntitySnapshot, loaded: LatLon | null): SelectPlan {
  const height = snap.type === 'ship' ? SHIP_FLY_HEIGHT_M : FLIGHT_FLY_HEIGHT_M;
  const pos = loaded ?? { lat: snap.lat, lon: snap.lon };
  const hasPos = Number.isFinite(pos.lat) && Number.isFinite(pos.lon);
  const snapHasPos = Number.isFinite(snap.lat) && Number.isFinite(snap.lon);
  return {
    type: snap.type,
    entityId: snap.entityId,
    injectSnapshot: !loaded && snapHasPos,
    flyTo: hasPos
      ? { latitude: pos.lat, longitude: pos.lon, height, pitch: ENTITY_FLY_PITCH_DEG }
      : null,
  };
}

/**
 * Build a minimal {@link Ship} from a logged snapshot so the {@link ShipInspector}
 * can render the entity even when it is no longer in the live feed. Kinematics
 * are unknown from a snapshot, so they default to 0 / unknown.
 */
export function buildSnapshotShip(snap: EntitySnapshot): Ship {
  return {
    mmsi: snap.entityId,
    name: snap.entityLabel === snap.entityId ? '' : snap.entityLabel,
    lat: snap.lat,
    lon: snap.lon,
    sog: 0,
    cog: 0,
    heading: 0,
    lastUpdate: Date.now(),
    shipType: 'other',
    navStatus: 15,
  };
}

/**
 * Build a minimal {@link Aircraft} from a logged snapshot so the flight inspector
 * can render the entity even when it is no longer in the live feed. Kinematics
 * are unknown from a snapshot, so they default to null / unknown.
 */
export function buildSnapshotAircraft(snap: EntitySnapshot): Aircraft {
  return {
    icao24: snap.entityId,
    callsign: snap.entityLabel === snap.entityId ? null : snap.entityLabel,
    registration: null,
    aircraftType: null,
    category: null,
    latitude: snap.lat,
    longitude: snap.lon,
    altitudeM: null,
    velocityMS: null,
    heading: null,
    verticalRateMS: null,
    squawk: null,
    onGround: false,
    isMilitary: false,
    isInteresting: false,
    lastContact: Math.floor(Date.now() / 1000),
    originCountry: null,
  };
}

/** Dispatch the camera-bridge fly-to event (no-op under Node / SSR). */
function dispatchFlyTo(target: EntityFlyTo | null): void {
  if (!target || typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('omniscope:flyToCoords', { detail: target }));
}

/** Options controlling the {@link selectDrawEntity} side effects. */
export interface SelectEntityOptions {
  /**
   * Whether to fly the camera to the entity after selecting it. Defaults to
   * `true`. Both the tripwire crossing log and the geofence occupancy/event
   * rows pass `false` so clicking a row highlights + rings + inspects the
   * entity WITHOUT moving/zooming the camera.
   */
  fly?: boolean;
}

/**
 * Select a logged entity from a tripwire / geofence row: highlight it (selection
 * halo + inspector) and — unless suppressed via {@link SelectEntityOptions.fly} —
 * fly the camera to it.
 *
 * Mirrors the established selection pattern — set the entity's store selection
 * and let its inspector's own cross-clear effect dismiss the other inspectors —
 * while also clearing the opposite entity selection immediately so two entity
 * inspectors never momentarily overlap. When the entity is not currently loaded,
 * the logged snapshot is injected first (add-only `upsertShips` for ships; an
 * additive map merge for flights) so the inspector still has data to render.
 *
 * Returns the resolved {@link SelectPlan} (useful for tests / callers); performs
 * the store mutations + (optional) camera fly as side effects. When `fly` is
 * `false` the returned plan's `flyTo` is `null` to reflect that no camera move
 * occurred.
 *
 * @param snap The logged entity snapshot from the clicked row.
 * @param opts Side-effect options; pass `{ fly: false }` to select without
 *             moving the camera.
 */
export function selectDrawEntity(snap: EntitySnapshot, opts: SelectEntityOptions = {}): SelectPlan {
  const fly = opts.fly ?? true;
  if (snap.type === 'ship') {
    const ships = useShipsStore.getState();
    const live = ships.ships.get(snap.entityId) ?? null;
    const plan = planEntitySelection(snap, live ? { lat: live.lat, lon: live.lon } : null);

    if (plan.injectSnapshot) {
      ships.upsertShips([buildSnapshotShip(snap)]);
    }
    // Clear the opposite entity selection immediately; the ship inspector's own
    // effect clears every other (satellite/quake/…) selection on select.
    useFlightsStore.getState().setSelectedAircraft(null);
    useShipsStore.getState().setSelectedMmsi(snap.entityId);
    const flyTo = fly ? plan.flyTo : null;
    dispatchFlyTo(flyTo);
    return { ...plan, flyTo };
  }

  const flights = useFlightsStore.getState();
  const live = flights.aircraft.get(snap.entityId) ?? null;
  const plan = planEntitySelection(snap, live ? { lat: live.latitude, lon: live.longitude } : null);

  if (plan.injectSnapshot) {
    // Additive merge so we never clobber the rest of the live aircraft map.
    const next = new Map(flights.aircraft);
    next.set(snap.entityId, buildSnapshotAircraft(snap));
    flights.setAircraft(next);
  }
  useShipsStore.getState().setSelectedMmsi(null);
  useFlightsStore.getState().setSelectedAircraft(snap.entityId);
  const flyTo = fly ? plan.flyTo : null;
  dispatchFlyTo(flyTo);
  return { ...plan, flyTo };
}
