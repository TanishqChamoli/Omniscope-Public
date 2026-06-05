import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { ALL_SHIP_TYPES } from '@/lib/ships/types';
import type { Ship, ConnectionState, ShipType } from '@/lib/ships/types';
import { bboxContains, type Bbox } from '@/lib/viewport/bbox';

/** Allowed lookback windows (minutes) for the per-ship selected trail. */
export const SELECTED_SHIP_TRAIL_MINUTES_OPTIONS = [15, 30, 60, 180] as const;
const DEFAULT_SELECTED_SHIP_TRAIL_MINUTES = 60;

function normalizeSelectedShipTrailMinutes(min: number): number {
  if (!Number.isFinite(min)) return DEFAULT_SELECTED_SHIP_TRAIL_MINUTES;
  let closest: number = SELECTED_SHIP_TRAIL_MINUTES_OPTIONS[0];
  for (const opt of SELECTED_SHIP_TRAIL_MINUTES_OPTIONS) {
    if (Math.abs(opt - min) < Math.abs(closest - min)) closest = opt;
  }
  return closest;
}

/** Maximum number of breadcrumb points retained per ship track. */
export const MAX_TRACK_POINTS = 50;

/** A single observed position in a ship's recent track history. */
export interface TrackPoint {
  /** Latitude in decimal degrees. */
  lat: number;
  /** Longitude in decimal degrees. */
  lon: number;
  /** Observation time (ms since epoch). */
  t: number;
}

/** A single position sample on a ship's backend-downsampled trail. */
export interface ShipTrailPoint {
  /** Snapshot time, Unix milliseconds. */
  ts: number;
  lat: number;
  lon: number;
}

// Ship trail bounds mirroring the backend constants.
const SHIP_TRAIL_BUCKET_SEC_MIN = 10;
const SHIP_TRAIL_BUCKET_SEC_MAX = 3600;
const SHIP_TRAIL_BUCKET_SEC_DEFAULT = 60;
const SHIP_TRAIL_WINDOW_MIN_MIN = 10;
const SHIP_TRAIL_WINDOW_MIN_MAX = 360;
const SHIP_TRAIL_WINDOW_MIN_DEFAULT = 180;

function clampBucketSec(s: number): number {
  return Math.max(SHIP_TRAIL_BUCKET_SEC_MIN, Math.min(SHIP_TRAIL_BUCKET_SEC_MAX, Math.round(s)));
}

function clampWindowMin(m: number): number {
  return Math.max(SHIP_TRAIL_WINDOW_MIN_MIN, Math.min(SHIP_TRAIL_WINDOW_MIN_MAX, Math.round(m)));
}

export interface ShipsState {
  shipsEnabled: boolean;
  ships: Map<string, Ship>;
  /** Recent observed positions per MMSI, oldest-first, capped at {@link MAX_TRACK_POINTS}. */
  tracks: Map<string, TrackPoint[]>;
  connectionState: ConnectionState;
  selectedMmsi: string | null;
  /** MMSIs the user has flagged to track (persisted across sessions). */
  trackedMmsis: Set<string>;
  /**
   * Per-type visibility filter (persisted). Toggling a type off hides all ships
   * of that category from the globe without disconnecting the data feed.
   * Defaults to all types visible.
   */
  shipTypeFilters: Record<ShipType, boolean>;
  /**
   * Master toggle for global ship trails (persisted, default OFF).
   * When enabled, backend-downsampled trails are fetched every 30 s and
   * rendered as gradient polylines behind each vessel.
   */
  globalShipTrailsEnabled: boolean;
  /**
   * Lookback window in minutes for the ship trail query (persisted, default 180 = 3h).
   */
  shipTrailWindowMin: number;
  /**
   * Bucket size in seconds for the ship trail query (persisted, default 60).
   * One point per vessel per bucket: at defaults ≤ 180 pts per vessel.
   */
  shipTrailBucketSec: number;
  /**
   * Sparse backend-downsampled trails per vessel: oldest→newest ShipTrailPoints.
   * Populated by useShipTrailsPolling every ~30 s when globalShipTrailsEnabled.
   * Not persisted — cleared on toggle-off and refetched on toggle-on.
   */
  shipTrailBuffer: Map<string, ShipTrailPoint[]>;
  /**
   * Whether vessel name labels are shown on the globe (persisted, default on).
   */
  shipLabelsEnabled: boolean;
  /**
   * Whether the selected vessel's full-history trail is shown (persisted, default on).
   */
  selectedShipTrailEnabled: boolean;
  /**
   * Lookback window in minutes for the selected-vessel trail
   * — one of {@link SELECTED_SHIP_TRAIL_MINUTES_OPTIONS} (persisted, default 60).
   */
  selectedShipTrailMinutes: number;
  /**
   * Minimum speed over ground (knots) for a vessel to be rendered.
   * 0 = show all (default). Values > 0 hide anchored / slow-moving vessels.
   * Applied in both live mode and playback mode.
   */
  minSpeedKnots: number;
}

export interface ShipsActions {
  setShipsEnabled: (enabled: boolean) => void;
  upsertShips: (ships: Ship[]) => void;
  /**
   * Drop ships (and their tracks) outside `bbox`, except `keepMmsi`.
   * Called by the live AIS poll so the store mirrors the current viewport
   * instead of accumulating every vessel ever seen while panning.
   */
  pruneShips: (bbox: Bbox, keepMmsi: string | null) => void;
  setConnectionState: (state: ConnectionState) => void;
  setSelectedMmsi: (mmsi: string | null) => void;
  toggleTracked: (mmsi: string) => void;
  clearShips: () => void;
  /** Toggle one ship type on or off (persisted). */
  setShipTypeFilter: (type: ShipType, enabled: boolean) => void;
  setGlobalShipTrailsEnabled: (enabled: boolean) => void;
  setShipTrailWindowMin: (min: number) => void;
  setShipTrailBucketSec: (sec: number) => void;
  /**
   * Replace the global ship trail buffer with fresh backend-downsampled data.
   * Called by useShipTrailsPolling after each successful /api/ships/trails fetch.
   */
  _setGlobalShipTrails: (trails: Map<string, ShipTrailPoint[]>) => void;
  setShipLabelsEnabled: (enabled: boolean) => void;
  setSelectedShipTrailEnabled: (enabled: boolean) => void;
  setSelectedShipTrailMinutes: (minutes: number) => void;
  /** Set the minimum SOG visibility threshold in knots (0 = show all). */
  setMinSpeedKnots: (kts: number) => void;
  /**
   * Merge on-demand VesselFinder viewport densification vessels into the
   * unified `ships` map.
   *
   * Add-only / AIS-preferred: a vessel whose key is already present (a live AIS
   * fix, or a VF record already merged into the global feed) is left untouched,
   * so live AIS position/kinematics always win. Only genuinely new vessels are
   * added (source-tagged `'vesselfinder'`). SFL position-only blips must already
   * be re-keyed to the global feed's `vfsfl:<lat>:<lon>` scheme by the caller so
   * they dedupe against the global snapshot. Never appends track points (VF is a
   * coarse snapshot, not a kinematic feed).
   */
  mergeViewportShips: (ships: Ship[]) => void;
}

export type ShipsStore = ShipsState & ShipsActions;

/** Append a new position to a track if it moved, keeping the array capped. */
function appendTrackPoint(existing: TrackPoint[] | undefined, ship: Ship): TrackPoint[] {
  const point: TrackPoint = { lat: ship.lat, lon: ship.lon, t: ship.lastUpdate };
  if (!existing || existing.length === 0) {
    return [point];
  }
  const last = existing[existing.length - 1]!;
  // Skip duplicates: same position (dedup) or same timestamp.
  if ((last.lat === point.lat && last.lon === point.lon) || last.t === point.t) {
    return existing;
  }
  const next = existing.length >= MAX_TRACK_POINTS
    ? [...existing.slice(existing.length - MAX_TRACK_POINTS + 1), point]
    : [...existing, point];
  return next;
}

export const useShipsStore = create<ShipsStore>()(
  persist(
    (set, get) => ({
      shipsEnabled: false,
      ships: new Map(),
      tracks: new Map(),
      connectionState: 'idle',
      selectedMmsi: null,
      trackedMmsis: new Set<string>(),

      // All types visible by default
      shipTypeFilters: Object.fromEntries(
        ALL_SHIP_TYPES.map((t) => [t, true]),
      ) as Record<ShipType, boolean>,

      globalShipTrailsEnabled: false,
      shipTrailWindowMin: SHIP_TRAIL_WINDOW_MIN_DEFAULT,
      shipTrailBucketSec: SHIP_TRAIL_BUCKET_SEC_DEFAULT,
      shipTrailBuffer: new Map<string, ShipTrailPoint[]>(),

      shipLabelsEnabled: true,
      selectedShipTrailEnabled: true,
      selectedShipTrailMinutes: DEFAULT_SELECTED_SHIP_TRAIL_MINUTES,
      minSpeedKnots: 0,

      setShipsEnabled: (enabled) =>
        set({
          shipsEnabled: enabled,
          ...(enabled
            ? {}
            : {
                ships: new Map<string, Ship>(),
                tracks: new Map<string, TrackPoint[]>(),
                connectionState: 'idle',
                selectedMmsi: null,
              }),
        }),

      upsertShips: (newShips) =>
        set((state) => {
          // #3 / #7 — diff-based upsert with no-op skip. computeShipUpsert
          // lazily clones only the slice(s) that actually change and reuses the
          // existing object/array references for everything untouched.
          const { ships, tracks, changed } = computeShipUpsert(
            state.ships,
            state.tracks,
            newShips,
          );
          // #7 — identical poll: return the SAME state reference so
          // Object.is(next, state) is true and zustand notifies NO subscriber.
          if (!changed) return state;
          // #3 — only the changed slice carries a new Map reference; an
          // unchanged slice keeps its prior reference so its selectors (e.g. a
          // tracks-only consumer) don't re-render.
          return { ships, tracks };
        }),

      pruneShips: (bbox, keepMmsi) =>
        set((state) => {
          const ships = new Map<string, Ship>();
          const tracks = new Map<string, TrackPoint[]>();
          let removed = 0;
          for (const [mmsi, ship] of state.ships) {
            if (mmsi === keepMmsi || bboxContains(bbox, ship.lat, ship.lon)) {
              ships.set(mmsi, ship);
              const t = state.tracks.get(mmsi);
              if (t) tracks.set(mmsi, t);
            } else {
              removed++;
            }
          }
          // No change → return the SAME state reference (Object.is true) so
          // zustand skips notifying every subscriber. Returning {} would still
          // build a new merged state object and broadcast to all listeners.
          if (removed === 0) return state;
          return { ships, tracks };
        }),

      setConnectionState: (connectionState) => set({ connectionState }),

      setSelectedMmsi: (mmsi) => set({ selectedMmsi: mmsi }),

      toggleTracked: (mmsi) => {
        const next = new Set(get().trackedMmsis);
        if (next.has(mmsi)) {
          next.delete(mmsi);
        } else {
          next.add(mmsi);
        }
        set({ trackedMmsis: next });
      },

      clearShips: () =>
        set({
          ships: new Map<string, Ship>(),
          tracks: new Map<string, TrackPoint[]>(),
          selectedMmsi: null,
        }),

      setShipTypeFilter: (type, enabled) =>
        set((s) => ({ shipTypeFilters: { ...s.shipTypeFilters, [type]: enabled } })),

      setGlobalShipTrailsEnabled: (enabled) =>
        set((state) => ({
          globalShipTrailsEnabled: enabled,
          // Clear the buffer when toggling OFF so stale trails don't linger.
          shipTrailBuffer: enabled
            ? state.shipTrailBuffer
            : new Map<string, ShipTrailPoint[]>(),
        })),

      setShipTrailWindowMin: (min) => set({ shipTrailWindowMin: clampWindowMin(min) }),

      setShipTrailBucketSec: (sec) => set({ shipTrailBucketSec: clampBucketSec(sec) }),

      _setGlobalShipTrails: (trails) => set({ shipTrailBuffer: trails }),

      setShipLabelsEnabled: (enabled) => set({ shipLabelsEnabled: enabled }),

      setSelectedShipTrailEnabled: (enabled) => set({ selectedShipTrailEnabled: enabled }),

      setSelectedShipTrailMinutes: (minutes) =>
        set({ selectedShipTrailMinutes: normalizeSelectedShipTrailMinutes(minutes) }),

      setMinSpeedKnots: (kts) =>
        set({ minSpeedKnots: Math.max(0, Math.round(kts)) }),

      mergeViewportShips: (viewportShips) =>
        set((state) => {
          const { ships, changed } = computeViewportMerge(state.ships, viewportShips);
          // No new vessels → same `ships` reference so zustand notifies nobody.
          if (!changed) return state;
          return { ships };
        }),
    }),
    {
      name: 'omniscope-ships-prefs',
      // v1: minSpeedKnots added (default 0 = show all vessels).
      // v2: vesselFinderEnabled added (default false = opt-in OFF).
      // v3: vesselFinderEnabled REMOVED — VesselFinder is now merged server-side
      //     into /api/ships/global (source-tagged) for all users, plus on-demand
      //     viewport densification. The per-user toggle is redundant; the key is
      //     dropped cleanly from any older persisted blob.
      version: 3,
      migrate: (persisted: unknown, version: number) => {
        if (typeof persisted === 'object' && persisted !== null) {
          const p = persisted as Record<string, unknown>;
          if (version < 1) p.minSpeedKnots = 0;
          // Drop the obsolete VesselFinder toggle from v0/v1/v2 blobs.
          if (version < 3) delete p.vesselFinderEnabled;
        }
        return persisted as Partial<ShipsState>;
      },
      partialize: (state) => ({
        shipsEnabled: state.shipsEnabled,
        trackedMmsis: Array.from(state.trackedMmsis),
        shipTypeFilters: state.shipTypeFilters,
        globalShipTrailsEnabled: state.globalShipTrailsEnabled,
        shipTrailWindowMin: state.shipTrailWindowMin,
        shipTrailBucketSec: state.shipTrailBucketSec,
        shipLabelsEnabled: state.shipLabelsEnabled,
        selectedShipTrailEnabled: state.selectedShipTrailEnabled,
        selectedShipTrailMinutes: state.selectedShipTrailMinutes,
        minSpeedKnots: state.minSpeedKnots,
        // trackedMmsis is serialised as string[] (JSON-safe); merge() converts it back to Set.
      }) as unknown as Partial<ShipsState>,
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<ShipsState> & { trackedMmsis?: string[] };
        return {
          ...current,
          ...p,
          trackedMmsis: new Set(p.trackedMmsis ?? []),
          // Merge persisted filters on top of the all-true defaults so any new
          // ship types added in future releases default to visible.
          shipTypeFilters: { ...current.shipTypeFilters, ...(p.shipTypeFilters ?? {}) },
          // Runtime-only buffers always start empty — never restore from storage.
          shipTrailBuffer: new Map<string, ShipTrailPoint[]>(),
        };
      },
    },
  ),
);

// ---------------------------------------------------------------------------
// Pure helpers: diff-based ship upsert for no-op poll de-duplication (#3 / #7).
// Exported for unit testing without requiring the zustand store.
// ---------------------------------------------------------------------------

/**
 * Field-by-field equality for two {@link Ship} records.
 *
 * Compares every field on the {@link Ship} interface — position, kinematics
 * (sog / cog / heading), `lastUpdate` (the AIS report time, which is the
 * server-side value and stays stable for an idle vessel across polls),
 * classification, navigational status, and all optional static-data fields the
 * inspector renders, plus the provenance `source` tag (so an AIS↔VesselFinder
 * transition re-tints the marker) and the server-side anomaly flags
 * (`impossibleSpeed`, `impliedSpeedKn`, `wentDark`) so a flag change re-renders
 * the marker tint. Two ships are equal only when ALL fields match, so a real
 * update is never mistaken for a no-op.
 *
 * @param a - First ship record.
 * @param b - Second ship record.
 * @returns `true` when every compared field is strictly equal.
 */
export function shipEquals(a: Ship, b: Ship): boolean {
  return (
    a.mmsi === b.mmsi &&
    a.lat === b.lat &&
    a.lon === b.lon &&
    a.sog === b.sog &&
    a.cog === b.cog &&
    a.heading === b.heading &&
    a.lastUpdate === b.lastUpdate &&
    a.shipType === b.shipType &&
    a.navStatus === b.navStatus &&
    a.source === b.source &&
    a.name === b.name &&
    a.flag === b.flag &&
    a.imo === b.imo &&
    a.callSign === b.callSign &&
    a.lengthM === b.lengthM &&
    a.widthM === b.widthM &&
    a.draughtM === b.draughtM &&
    a.destination === b.destination &&
    a.eta === b.eta &&
    a.impossibleSpeed === b.impossibleSpeed &&
    a.impliedSpeedKn === b.impliedSpeedKn &&
    a.wentDark === b.wentDark
  );
}

/**
 * Compute the next `ships` / `tracks` maps for an upsert, without mutating the
 * inputs.
 *
 * This is the diff core behind {@link ShipsActions.upsertShips}. It performs a
 * lazy copy-on-write: each map is only cloned the first time a genuine change
 * is detected for that slice. Ships whose every field already matches keep their
 * EXISTING object reference (so per-ship reference checks stay stable), and a
 * track keeps its existing array reference whenever {@link appendTrackPoint}
 * decides the vessel hasn't moved.
 *
 * @param prevShips  - Current ships map (mmsi → Ship).
 * @param prevTracks - Current tracks map (mmsi → TrackPoint[]).
 * @param newShips   - Incoming ships from the latest poll.
 * @returns The next `ships` / `tracks` maps and a `changed` flag. When
 *          `changed` is `false`, `ships`/`tracks` are the SAME references as the
 *          inputs, letting the caller skip the store update entirely (#7).
 */
export function computeShipUpsert(
  prevShips: Map<string, Ship>,
  prevTracks: Map<string, TrackPoint[]>,
  newShips: Ship[],
): { ships: Map<string, Ship>; tracks: Map<string, TrackPoint[]>; changed: boolean } {
  let ships = prevShips;
  let tracks = prevTracks;
  let shipsChanged = false;
  let tracksChanged = false;

  for (const ship of newShips) {
    const existing = ships.get(ship.mmsi);
    if (!existing || !shipEquals(existing, ship)) {
      if (!shipsChanged) {
        ships = new Map(prevShips);
        shipsChanged = true;
      }
      ships.set(ship.mmsi, ship);
    }
    const prevTrack = tracks.get(ship.mmsi);
    const nextTrack = appendTrackPoint(prevTrack, ship);
    if (nextTrack !== prevTrack) {
      if (!tracksChanged) {
        tracks = new Map(prevTracks);
        tracksChanged = true;
      }
      tracks.set(ship.mmsi, nextTrack);
    }
  }

  return { ships, tracks, changed: shipsChanged || tracksChanged };
}

/**
 * Compute the next `ships` map for an on-demand VesselFinder viewport merge,
 * without mutating the input.
 *
 * This is the add-only / AIS-preferred core behind
 * {@link ShipsActions.mergeViewportShips}. It performs a lazy copy-on-write: the
 * map is cloned only the first time a genuinely new vessel is added. A vessel
 * whose key already exists — a live AIS fix, or a VesselFinder record already
 * folded into the global feed — is SKIPPED so live AIS position/kinematics are
 * never clobbered by the coarser VF snapshot (mirrors the server-side merge
 * policy). Incoming SFL position-only blips must already be re-keyed to the
 * global feed's `vfsfl:<lat>:<lon>` scheme by the caller so they dedupe against
 * the global snapshot rather than double-rendering. Tracks are never touched —
 * VF is a coarse positional snapshot, not a kinematic feed.
 *
 * @param prevShips      - Current ships map (mmsi/synthetic-key → Ship).
 * @param viewportShips  - Densification vessels from the viewport endpoint.
 * @returns The next `ships` map and a `changed` flag. When `changed` is `false`,
 *          `ships` is the SAME reference as `prevShips`, letting the caller skip
 *          the store update entirely (no re-render).
 */
export function computeViewportMerge(
  prevShips: Map<string, Ship>,
  viewportShips: Ship[],
): { ships: Map<string, Ship>; changed: boolean } {
  let ships = prevShips;
  let changed = false;

  for (const ship of viewportShips) {
    // Existing record (AIS or already-merged VF) wins — add only new vessels.
    if (prevShips.has(ship.mmsi)) continue;
    if (!changed) {
      ships = new Map(prevShips);
      changed = true;
    }
    ships.set(ship.mmsi, ship.source ? ship : { ...ship, source: 'vesselfinder' });
  }

  return { ships, changed };
}
