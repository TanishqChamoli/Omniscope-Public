import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Aircraft, Trail, TrailPoint } from '@/lib/flights/types';
import {
  type FlightCategory,
  type FlightTypeFilter,
  DEFAULT_FLIGHT_TYPE_FILTER,
} from '@/lib/flights/category';

export type { FlightCategory, FlightTypeFilter } from '@/lib/flights/category';

export type { Aircraft } from '@/lib/flights/types';

const MIN_POLL_MS = 1_000;
const MAX_POLL_MS = 300_000;
const DEFAULT_POLL_MS = 5_000;

/**
 * Track-coasting grace window (ms) for live aircraft.
 *
 * airplanes.live `/v2/point` + `/v2/mil` (and the adsb.lol global feed) return
 * LIVE snapshots, and ADS-B coverage is intermittent — an aircraft regularly
 * drops out of a single poll and returns one or two polls later. Without
 * coasting, `_ingestSnapshot` would rebuild the aircraft map from only the
 * current poll, instantly removing any aircraft missing from it; the next poll
 * re-adds it. That round-trip is the visible "disappear → reappear" flicker.
 *
 * With coasting, an aircraft absent from the latest snapshot is KEPT at its
 * last-known kinematic state (dead-reckoned by the FlightLayer render tick) and
 * marked `stale` until this many ms elapse since it was last present, then
 * dropped. 60 s ≈ 12 missed 5 s polls — long enough to bridge typical coverage
 * gaps, short enough that a genuinely-departed aircraft clears promptly and
 * dead-reckoning drift stays modest (~15 km at 250 m/s, a sub-pixel offset at
 * the zoom where individual aircraft render).
 */
export const FLIGHT_COASTING_GRACE_MS = 60_000;

// Legacy client-side trail config (kept so persisted prefs can be migrated
// gracefully; no longer used for rendering — the backend now drives trails).
const MIN_TRAIL_SEC = 1;
const MAX_TRAIL_SEC = 600;
const DEFAULT_TRAIL_SEC = 60;
const MIN_TRAIL_SPEED_KTS = 1;
const MAX_TRAIL_SPEED_KTS = 500;
const DEFAULT_TRAIL_SPEED_KTS = 1;

// Backend-downsampled trail config bounds.
// windowMin  → how far back the backend query looks (minutes)
// bucketMin  → one point per this many minutes per aircraft
// At defaults (120min / 30min) each aircraft contributes at most 4 points.
const MIN_TRAIL_WINDOW_MIN = 10;
const MAX_TRAIL_WINDOW_MIN = 180;    // 3h hard cap — matches server-side clamp
const DEFAULT_TRAIL_WINDOW_MIN = 120; // 2h → ≤4 pts/plane at 30-min buckets
const MIN_TRAIL_BUCKET_MIN = 1;
const MAX_TRAIL_BUCKET_MIN = 60;
const DEFAULT_TRAIL_BUCKET_MIN = 30;

// Max trail points kept per aircraft in the client buffer.
const TRAIL_BUFFER_MAX_POINTS = 30;

/**
 * Upper bound for the minimum ground-speed filter (knots).
 *
 * 594 kn ≈ 1100 km/h — covers all commercial jets (~900 km/h cruise) with
 * headroom while trimming the old, absurd 5000 kn (≈ 9300 km/h) ceiling.
 *
 * 594 is chosen so the km/h-displayed max reads as a clean 1100:
 * `Math.round(ktsToKmh(594)) === 1100` exactly (594 × 1.852 = 1100.088).
 * Exported so the UI slider's knots max and derived km/h max stay in sync.
 */
export const MAX_GROUND_SPEED_KTS = 594;

// kts → m/s conversion for the speed-threshold check in _accumulateTrails.
const KNOTS_TO_MS = 0.514444;

// Allowed lookback windows (minutes) for the per-plane selected trail.
export const SELECTED_TRAIL_MINUTES_OPTIONS = [1, 2, 15, 30, 60, 180] as const;
const DEFAULT_SELECTED_TRAIL_MINUTES = 60;

function clampInterval(ms: number): number {
  return Math.max(MIN_POLL_MS, Math.min(MAX_POLL_MS, Math.round(ms)));
}

function clampTrailSec(sec: number): number {
  return Math.max(MIN_TRAIL_SEC, Math.min(MAX_TRAIL_SEC, Math.round(sec)));
}

function clampTrailSpeed(kts: number): number {
  return Math.max(MIN_TRAIL_SPEED_KTS, Math.min(MAX_TRAIL_SPEED_KTS, Math.round(kts)));
}

function clampTrailWindowMin(min: number): number {
  return Math.max(MIN_TRAIL_WINDOW_MIN, Math.min(MAX_TRAIL_WINDOW_MIN, Math.round(min)));
}

function clampTrailBucketMin(min: number): number {
  return Math.max(MIN_TRAIL_BUCKET_MIN, Math.min(MAX_TRAIL_BUCKET_MIN, Math.round(min)));
}

function normalizeSelectedTrailMinutes(min: number): number {
  if (!Number.isFinite(min)) return DEFAULT_SELECTED_TRAIL_MINUTES;
  let closest: number = SELECTED_TRAIL_MINUTES_OPTIONS[0];
  for (const opt of SELECTED_TRAIL_MINUTES_OPTIONS) {
    if (Math.abs(opt - min) < Math.abs(closest - min)) closest = opt;
  }
  return closest;
}

/**
 * Clamp a minimum ground-speed filter value (knots) into the valid range.
 *
 * Rounds to a whole knot and bounds to `[0, MAX_GROUND_SPEED_KTS]`.
 * Non-finite input (NaN/Infinity from corrupt persisted state) falls back to 0.
 * Shared by the live setter and the persisted-prefs migration.
 *
 * @param kts - Candidate speed in knots.
 * @returns A whole-knot value in `[0, MAX_GROUND_SPEED_KTS]`.
 */
export function clampMinGroundSpeedKts(kts: number): number {
  if (!Number.isFinite(kts)) return 0;
  return Math.min(MAX_GROUND_SPEED_KTS, Math.max(0, Math.round(kts)));
}

export type FlightMode = 'viewport' | 'military' | 'global';

export interface FlightsState {
  flightsEnabled: boolean;
  flightMode: FlightMode;
  pollIntervalMs: number;
  aircraft: Map<string, Aircraft>;
  /**
   * Internal: wall-clock ms each aircraft was last PRESENT in an upstream
   * snapshot (icao24 → ms). Drives the coasting grace window in
   * `_ingestSnapshot`. NOT persisted and deliberately NOT read by any layer, so
   * refreshing it every poll never triggers a render resync (the `aircraft` Map
   * reference is what layers subscribe to).
   */
  _aircraftSeen: Map<string, number>;
  lastFetchAt: number | null;
  lastError: string | null;
  isPolling: boolean;
  isPaused: boolean;
  consecutiveFailures: number;
  selectedIcao24: string | null;
  cameraCenter: { lat: number; lon: number };
  /** Trail lookback window in seconds (persisted, legacy — kept for migration). */
  trailLengthSec: number;
  /** Minimum last-known ground speed (knots) for an aircraft to get a trail (persisted). */
  trailMinSpeedKts: number;
  /**
   * Backend-downsampled trail window in minutes (persisted, default 120 = 2h).
   * Controls how far back the `/api/flights/trails` query looks.
   */
  trailWindowMin: number;
  /**
   * Bucket size in minutes for the downsampled trail query (persisted, default 30).
   * One point per aircraft per bucket: at defaults ≤ 4 pts per plane.
   */
  trailBucketMin: number;
  /**
   * Sparse backend-downsampled trails per aircraft: oldest→newest TrailPoints
   * plus the aircraft's `dbFlags` bitfield for category filtering.
   * Populated by useTrailsPolling every ~30 s when globalTrailsEnabled.
   * Not persisted.
   */
  trailBuffer: Map<string, Trail>;
  /**
   * Master toggle for global trails. When false (default), no trails are
   * accumulated and none are rendered. The per-plane selected trail is
   * independent of this flag.
   */
  globalTrailsEnabled: boolean;
  /** Whether the selected aircraft's full-history trail is shown (persisted, default on). */
  selectedTrailEnabled: boolean;
  /** Selected-trail lookback window in minutes — one of {@link SELECTED_TRAIL_MINUTES_OPTIONS} (persisted). Options: [1, 2, 15, 30, 60, 180]. */
  selectedTrailMinutes: number;
  /** Whether callsign/registration labels are shown on the globe (persisted, default on). */
  flightLabelsEnabled: boolean;
  /** Per-category visibility filter — which aircraft types to render (persisted, all on by default). */
  flightTypeFilter: FlightTypeFilter;
  /**
   * Minimum ground speed (knots) for an aircraft to be rendered.
   * 0 = show all (default). Values > 0 hide parked/taxiing aircraft.
   * Applied in both live mode and playback mode.
   */
  minGroundSpeedKts: number;
}

export interface FlightsActions {
  setFlightsEnabled: (enabled: boolean) => void;
  setFlightMode: (mode: FlightMode) => void;
  setPollIntervalMs: (ms: number) => void;
  setCameraCenter: (lat: number, lon: number) => void;
  _ingestSnapshot: (snapshot: { time: number; aircraft: Aircraft[] }) => void;
  _setError: (msg: string | null) => void;
  _setPolling: (polling: boolean) => void;
  _setPaused: (paused: boolean) => void;
  _recordFailure: () => number;
  _resetFailures: () => void;
  resumePolling: () => void;
  setSelectedAircraft: (icao24: string | null) => void;
  setAircraft: (aircraft: Map<string, Aircraft>) => void;
  setTrailLength: (sec: number) => void;
  setTrailMinSpeed: (kts: number) => void;
  setTrailWindowMin: (min: number) => void;
  setTrailBucketMin: (min: number) => void;
  /**
   * Replace the global trail buffer with fresh backend-downsampled data.
   * Called by useTrailsPolling after each successful `/api/flights/trails` fetch.
   * Each Trail includes `dbFlags` for category filtering; points must be oldest→newest.
   */
  _setGlobalTrails: (trails: Map<string, Trail>) => void;
  /**
   * No-op: dense per-poll client accumulation has been retired in favour of
   * backend-downsampled trails (useTrailsPolling).  Preserved so usePolling.ts
   * can still call it without a type error until that hook is updated.
   */
  _accumulateTrails: () => void;
  setGlobalTrailsEnabled: (enabled: boolean) => void;
  setSelectedTrailEnabled: (enabled: boolean) => void;
  setSelectedTrailMinutes: (minutes: number) => void;
  setFlightLabelsEnabled: (enabled: boolean) => void;
  /** Toggle a single category on or off in the type filter. */
  setFlightTypeFilter: (category: FlightCategory, enabled: boolean) => void;
  /** Set the minimum ground-speed visibility threshold in knots (0 = show all). */
  setMinGroundSpeedKts: (kts: number) => void;
}

export type FlightsStore = FlightsState & FlightsActions;

/**
 * Migrate persisted flight prefs across store versions.
 *
 * Mutates and returns the persisted object (zustand persist contract).
 * Exported for unit testing.
 *
 * - v<1: backfill `trailBucketMin` → 30 (perf default change).
 * - v<2: backfill `minGroundSpeedKts` → 0 (filter introduced).
 * - v<3: clamp `minGroundSpeedKts` into `[0, MAX_GROUND_SPEED_KTS]` after the
 *        slider ceiling dropped from 5000→594 kn, so old high values (or the
 *        former absurd ceiling) don't leave the slider stuck off-scale.
 *
 * @param persisted - Raw persisted state (shape depends on the stored version).
 * @param version   - Version of the persisted payload.
 * @returns The migrated partial state.
 */
export function migrateFlightsPrefs(persisted: unknown, version: number): Partial<FlightsState> {
  if (version < 1 && typeof persisted === 'object' && persisted !== null) {
    (persisted as Record<string, unknown>).trailBucketMin = 30;
  }
  if (version < 2 && typeof persisted === 'object' && persisted !== null) {
    (persisted as Record<string, unknown>).minGroundSpeedKts = 0;
  }
  if (version < 3 && typeof persisted === 'object' && persisted !== null) {
    const p = persisted as Record<string, unknown>;
    if (typeof p.minGroundSpeedKts === 'number') {
      p.minGroundSpeedKts = clampMinGroundSpeedKts(p.minGroundSpeedKts);
    }
  }
  return persisted as Partial<FlightsState>;
}

export const useFlightsStore = create<FlightsStore>()(
  persist(
    (set, get) => ({
      flightsEnabled: false,
      flightMode: 'military' as FlightMode,
      pollIntervalMs: DEFAULT_POLL_MS,
      aircraft: new Map(),
      _aircraftSeen: new Map<string, number>(),
      lastFetchAt: null,
      lastError: null,
      isPolling: false,
      isPaused: false,
      consecutiveFailures: 0,
      selectedIcao24: null,
      cameraCenter: { lat: 40, lon: -74 },
      trailLengthSec: DEFAULT_TRAIL_SEC,
      trailMinSpeedKts: DEFAULT_TRAIL_SPEED_KTS,
      trailWindowMin: DEFAULT_TRAIL_WINDOW_MIN,
      trailBucketMin: DEFAULT_TRAIL_BUCKET_MIN,
      trailBuffer: new Map<string, Trail>(),
      globalTrailsEnabled: false,
      selectedTrailEnabled: true,
      selectedTrailMinutes: DEFAULT_SELECTED_TRAIL_MINUTES,
      flightLabelsEnabled: true,
      flightTypeFilter: { ...DEFAULT_FLIGHT_TYPE_FILTER },
      minGroundSpeedKts: 0,

      setFlightsEnabled: (enabled) =>
        set({
          flightsEnabled: enabled,
          ...(enabled
            ? { isPaused: false, consecutiveFailures: 0 }
            : { aircraft: new Map<string, Aircraft>(), _aircraftSeen: new Map<string, number>(), trailBuffer: new Map<string, Trail>(), lastFetchAt: null, lastError: null, isPolling: false, isPaused: false, consecutiveFailures: 0 }),
        }),

      setFlightMode: (mode) =>
        set({ flightMode: mode, aircraft: new Map(), _aircraftSeen: new Map<string, number>(), trailBuffer: new Map<string, Trail>(), lastFetchAt: null }),

      setPollIntervalMs: (ms) => set({ pollIntervalMs: clampInterval(ms) }),

      setCameraCenter: (lat, lon) => set({ cameraCenter: { lat, lon } }),

      _ingestSnapshot: ({ time, aircraft }) =>
        set((state) => {
          // Track-coasting merge: aircraft present in this snapshot are live;
          // aircraft absent but seen within FLIGHT_COASTING_GRACE_MS are kept at
          // their last-known state (marked `stale`) so a single missed poll no
          // longer blinks them off the globe; aircraft absent past the grace are
          // dropped. The seen-times live in the non-reactive `_aircraftSeen` map
          // so refreshing them never forces a layer resync.
          const { aircraft: nextMap, seen, changed } = coalesceAircraftSnapshot(
            state.aircraft,
            state._aircraftSeen,
            aircraft,
            { nowMs: time, graceMs: FLIGHT_COASTING_GRACE_MS },
          );

          // #7 — content identical to what's already rendered. Keep the EXISTING
          // `aircraft` Map reference so nothing that reads it re-renders.
          if (!changed) {
            if (
              state.lastFetchAt === time &&
              state.lastError === null &&
              state.consecutiveFailures === 0
            ) {
              // Exact-duplicate poll (same time too): seen-times are unchanged.
              // Same reference → Object.is(next, state) → zustand notifies nobody.
              return state;
            }
            // Refresh the seen-map (so the coasting clock tracks the latest poll)
            // and the liveness scalars, keeping the SAME `aircraft` reference so
            // aircraft selectors stay referentially stable and don't resync.
            return { _aircraftSeen: seen, lastFetchAt: time, lastError: null, consecutiveFailures: 0 };
          }

          // Content changed (add / move / stale-flip / drop): publish the fresh
          // coalesced Map so subscribers pick up the update.
          return { aircraft: nextMap, _aircraftSeen: seen, lastFetchAt: time, lastError: null, consecutiveFailures: 0 };
        }),

      _accumulateTrails: () => {
        // Retired: dense per-poll client accumulation is replaced by
        // backend-downsampled trails fetched by useTrailsPolling.
        // Kept as a no-op so usePolling.ts compiles without changes.
      },

      _setGlobalTrails: (trails) => set({ trailBuffer: trails }),

      setTrailLength: (sec) => set({ trailLengthSec: clampTrailSec(sec) }),

      setTrailMinSpeed: (kts) => set({ trailMinSpeedKts: clampTrailSpeed(kts) }),

      setTrailWindowMin: (min) => set({ trailWindowMin: clampTrailWindowMin(min) }),

      setTrailBucketMin: (min) => set({ trailBucketMin: clampTrailBucketMin(min) }),

      _setError: (msg) => set({ lastError: msg }),

      _setPolling: (polling) => set({ isPolling: polling }),

      _setPaused: (paused) => set({ isPaused: paused }),

      _recordFailure: () => {
        const next = get().consecutiveFailures + 1;
        set({ consecutiveFailures: next });
        return next;
      },

      _resetFailures: () => set({ consecutiveFailures: 0 }),

      resumePolling: () => set({ isPaused: false, consecutiveFailures: 0, lastError: null }),

      setSelectedAircraft: (icao24) => set({ selectedIcao24: icao24 }),

      setAircraft: (aircraft) =>
        set(() => {
          // Stamp every injected aircraft as just-seen so the next poll's
          // coasting pass doesn't immediately treat them as stale/expired.
          const now = Date.now();
          const seen = new Map<string, number>();
          for (const icao24 of aircraft.keys()) seen.set(icao24, now);
          return { aircraft, _aircraftSeen: seen };
        }),

      setGlobalTrailsEnabled: (enabled) =>
        set((state) => ({
          globalTrailsEnabled: enabled,
          // Clear the buffer when toggling OFF so stale trails don't reappear.
          trailBuffer: enabled ? state.trailBuffer : new Map<string, Trail>(),
        })),

      setSelectedTrailEnabled: (enabled) => set({ selectedTrailEnabled: enabled }),

      setSelectedTrailMinutes: (minutes) =>
        set({ selectedTrailMinutes: normalizeSelectedTrailMinutes(minutes) }),

      setFlightLabelsEnabled: (enabled) => set({ flightLabelsEnabled: enabled }),

      setFlightTypeFilter: (category, enabled) =>
        set((state) => ({
          flightTypeFilter: { ...state.flightTypeFilter, [category]: enabled },
        })),

      setMinGroundSpeedKts: (kts) =>
        set({ minGroundSpeedKts: clampMinGroundSpeedKts(kts) }),
    }),
    {
      name: 'omniscope-flights-prefs',
      // v1: trailBucketMin default changed 10→30 (perf). Existing users who
      // never touched this setting are migrated so they get the faster default.
      // v2: minGroundSpeedKts added (default 0 = show all aircraft).
      // v3: flight speed filter max reduced 5000→594 kn (≈ 9300→1100 km/h).
      //     Persisted values above the new ceiling are clamped down so the
      //     slider isn't stuck off-scale.
      version: 3,
      migrate: migrateFlightsPrefs,
      partialize: (state) => ({
        flightsEnabled: state.flightsEnabled,
        flightMode: state.flightMode,
        pollIntervalMs: state.pollIntervalMs,
        trailLengthSec: state.trailLengthSec,
        trailMinSpeedKts: state.trailMinSpeedKts,
        trailWindowMin: state.trailWindowMin,
        trailBucketMin: state.trailBucketMin,
        globalTrailsEnabled: state.globalTrailsEnabled,
        selectedTrailEnabled: state.selectedTrailEnabled,
        selectedTrailMinutes: state.selectedTrailMinutes,
        flightLabelsEnabled: state.flightLabelsEnabled,
        flightTypeFilter: state.flightTypeFilter,
        minGroundSpeedKts: state.minGroundSpeedKts,
      }),
    }
  )
);

// ---------------------------------------------------------------------------
// Pure helpers: snapshot diffing for no-op poll de-duplication (#3 / #7).
// Exported for unit testing without requiring the zustand store.
// ---------------------------------------------------------------------------

/**
 * Field-by-field equality for two {@link Aircraft} records.
 *
 * Compares every field that affects rendering or dead-reckoning — position,
 * kinematics (velocity / heading / vertical rate), category flags, identity,
 * and `lastContact` (the interpolation base time). Two aircraft are considered
 * equal only when ALL of these match, so a real update is never mistaken for a
 * no-op.
 *
 * @param a - First aircraft record.
 * @param b - Second aircraft record.
 * @returns `true` when every compared field is strictly equal.
 */
export function aircraftEquals(a: Aircraft, b: Aircraft): boolean {
  return (
    a.icao24 === b.icao24 &&
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.altitudeM === b.altitudeM &&
    a.velocityMS === b.velocityMS &&
    a.heading === b.heading &&
    a.verticalRateMS === b.verticalRateMS &&
    a.onGround === b.onGround &&
    a.lastContact === b.lastContact &&
    a.callsign === b.callsign &&
    a.registration === b.registration &&
    a.aircraftType === b.aircraftType &&
    a.category === b.category &&
    a.squawk === b.squawk &&
    a.isMilitary === b.isMilitary &&
    a.isInteresting === b.isInteresting &&
    a.originCountry === b.originCountry &&
    // Coasting flag: a fresh↔stale transition must re-render (to dim / un-dim).
    // `undefined` and `false` both mean "live", so normalise before comparing
    // to avoid a spurious "changed" when a feed aircraft (stale undefined) meets
    // a refreshed one (stale false).
    (a.stale ?? false) === (b.stale ?? false)
  );
}

/**
 * Determine whether an incoming aircraft snapshot differs from the current map.
 *
 * Returns `true` when the snapshot adds, removes, or changes any aircraft;
 * `false` only when the snapshot is content-identical to `prev`. Used by
 * {@link FlightsActions._ingestSnapshot} to skip the wholesale Map rebuild (and
 * the broad subscriber invalidation it triggers) on a no-op poll.
 *
 * Returns early on the first detected difference, so the common "something
 * moved" case is cheap; the full scan only runs when the snapshot is identical.
 *
 * @param prev - Current aircraft map (icao24 → Aircraft).
 * @param next - Incoming aircraft array from the latest poll.
 * @returns `true` when `next` differs from `prev`; `false` when identical.
 */
export function aircraftSnapshotChanged(prev: Map<string, Aircraft>, next: Aircraft[]): boolean {
  if (prev.size !== next.length) return true;
  const seen = new Set<string>();
  for (const ac of next) {
    seen.add(ac.icao24);
    const old = prev.get(ac.icao24);
    if (!old || !aircraftEquals(old, ac)) return true;
  }
  // Equal counts but a duplicate hex in `next` would mean some prev key is
  // absent — treat that as a change so we never drop a removal.
  return seen.size !== prev.size;
}

// ---------------------------------------------------------------------------
// Pure helper: track-coasting snapshot merge (the flicker fix).
// Exported for unit testing without requiring the zustand store.
// ---------------------------------------------------------------------------

/** Result of {@link coalesceAircraftSnapshot}. */
export interface AircraftCoalesceResult {
  /**
   * Next aircraft map: every aircraft from the snapshot (live) plus any previous
   * aircraft still inside the coasting grace window (marked `stale`). Always a
   * NEW Map instance; callers decide whether to publish it based on `changed`.
   */
  aircraft: Map<string, Aircraft>;
  /** Next seen-times map (icao24 → wall-clock ms last present in a snapshot). */
  seen: Map<string, number>;
  /**
   * `true` when the next aircraft map differs in membership or any rendered
   * field from `prevAircraft` (so the caller should publish the new Map);
   * `false` when content-identical (caller keeps the old Map reference to avoid
   * a needless resync).
   */
  changed: boolean;
}

/** Membership + field diff between the previous map and the coalesced one. */
function aircraftMapChanged(prev: Map<string, Aircraft>, next: Map<string, Aircraft>): boolean {
  if (prev.size !== next.size) return true;
  for (const [icao24, ac] of next) {
    const old = prev.get(icao24);
    if (!old || !aircraftEquals(old, ac)) return true;
  }
  return false;
}

/**
 * Merge a fresh aircraft snapshot into the previous map with TRACK COASTING.
 *
 * This is the core of the disappear→reappear flicker fix. The upstream feeds
 * (airplanes.live / adsb.lol) are LIVE snapshots and ADS-B coverage is
 * intermittent, so an aircraft frequently drops out of a single poll and
 * returns a poll or two later. A naive "rebuild the map from this poll" drops
 * it instantly and the next poll re-adds it — the visible blink.
 *
 * Coasting rules:
 * - **Present in `next`** → live. Emitted as-is (the `stale` flag cleared if it
 *   had been set), and its seen-time stamped to `nowMs`.
 * - **Absent from `next`, last seen < `graceMs` ago** → coasted. The previous
 *   record is kept and marked `stale` (renderers dim it; the FlightLayer tick
 *   keeps dead-reckoning its position from `lastContact` + velocity/heading).
 *   Its original seen-time is preserved so the grace clock keeps counting.
 * - **Absent from `next`, last seen ≥ `graceMs` ago** → dropped.
 *
 * A `nowMs`-stamped fallback is derived from `lastContact` when an aircraft has
 * no recorded seen-time (e.g. first ingest after `setAircraft`), so nothing is
 * coasted forever by accident.
 *
 * Because an EMPTY `next` simply means "every current aircraft is absent this
 * poll", coasting also doubles as the transient-empty-poll guard: a one-off
 * empty/partial response keeps the existing aircraft for the grace window
 * instead of wiping the globe, then clears them only if the outage persists.
 *
 * Does NOT mutate its inputs.
 *
 * @param prevAircraft - Current aircraft map (icao24 → Aircraft).
 * @param prevSeen     - Current seen-times map (icao24 → wall-clock ms).
 * @param next         - Incoming aircraft array from the latest poll.
 * @param opts.nowMs   - Poll wall-clock time (ms) used to stamp/age seen-times.
 * @param opts.graceMs - Coasting grace window (ms); see {@link FLIGHT_COASTING_GRACE_MS}.
 * @returns The next aircraft + seen maps and a `changed` flag.
 */
export function coalesceAircraftSnapshot(
  prevAircraft: Map<string, Aircraft>,
  prevSeen: Map<string, number>,
  next: Aircraft[],
  opts: { nowMs: number; graceMs: number },
): AircraftCoalesceResult {
  const { nowMs, graceMs } = opts;
  const aircraft = new Map<string, Aircraft>();
  const seen = new Map<string, number>();

  // PASS 1 — every aircraft present in the snapshot is LIVE. Clear any stale
  // flag carried over from a prior coasting period and stamp it just-seen.
  for (const ac of next) {
    aircraft.set(ac.icao24, ac.stale ? { ...ac, stale: false } : ac);
    seen.set(ac.icao24, nowMs);
  }

  // PASS 2 — previous aircraft absent from the snapshot are coasted until the
  // grace window elapses, then dropped.
  for (const [icao24, prevAc] of prevAircraft) {
    if (aircraft.has(icao24)) continue; // refreshed as live above
    const lastSeen = prevSeen.get(icao24) ?? prevAc.lastContact * 1000;
    if (nowMs - lastSeen < graceMs) {
      aircraft.set(icao24, prevAc.stale ? prevAc : { ...prevAc, stale: true });
      seen.set(icao24, lastSeen); // preserve the original last-present time
    }
    // else: grace expired → omit from both maps (dropped).
  }

  return { aircraft, seen, changed: aircraftMapChanged(prevAircraft, aircraft) };
}

// ---------------------------------------------------------------------------
// Pure helper: accumulate one poll tick into a trail buffer.
// Extracted for unit testing without requiring the zustand store.
// ---------------------------------------------------------------------------

/**
 * Compute the next trail buffer given a current buffer, an aircraft map, and
 * trail configuration. Does NOT mutate its inputs.
 *
 * @param buffer - Current trail buffer (hex → newest→oldest points)
 * @param aircraft - Latest live aircraft map
 * @param opts.trailLengthSec - Lookback window in seconds
 * @param opts.trailMinSpeedKts - Minimum speed filter in knots
 * @param opts.nowMs - Current epoch ms (defaults to Date.now())
 * @returns A new Map with accumulated, pruned, and capped trail points
 */
export function accumulateTrailBuffer(
  buffer: Map<string, TrailPoint[]>,
  aircraft: Map<string, Aircraft>,
  opts: { trailLengthSec: number; trailMinSpeedKts: number; nowMs?: number },
): Map<string, TrailPoint[]> {
  const { trailLengthSec, trailMinSpeedKts, nowMs = Date.now() } = opts;
  const cutoffMs = nowMs - trailLengthSec * 1_000;
  const minSpeedMS = trailMinSpeedKts * KNOTS_TO_MS;

  const next = new Map(buffer);

  for (const [hex, ac] of aircraft) {
    if (ac.velocityMS == null || ac.velocityMS < minSpeedMS) {
      next.delete(hex);
      continue;
    }
    const point: TrailPoint = { ts: nowMs, latitude: ac.latitude, longitude: ac.longitude };
    const prev = next.get(hex) ?? [];
    next.set(
      hex,
      [point, ...prev].filter((p) => p.ts >= cutoffMs).slice(0, TRAIL_BUFFER_MAX_POINTS),
    );
  }

  for (const hex of next.keys()) {
    if (!aircraft.has(hex)) next.delete(hex);
  }

  return next;
}
