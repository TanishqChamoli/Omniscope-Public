import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { FlightTrack, ShipTrack } from '@/lib/playback/types';

// ---------------------------------------------------------------------------
// Speed presets + adaptive bucket sizes
// ---------------------------------------------------------------------------

/**
 * Allowed playback speed presets, expressed as **simulated minutes advanced
 * per real second**.  A value of `10` means 10 simulated minutes pass for
 * every 1 real second — a full 24 h day plays back in ~2.4 minutes.
 */
export const SPEED_PRESETS = [1, 5, 10, 30, 60] as const;

/**
 * Allowed trail-length presets (minutes) for **flight** trails in playback mode.
 * Sorted ascending; 30 min is the default.
 */
export const FLIGHT_TRAIL_MINUTE_OPTIONS = [1, 5, 15, 30, 60] as const;
export type FlightTrailMinutes = (typeof FLIGHT_TRAIL_MINUTE_OPTIONS)[number];

/**
 * Allowed trail-length presets (minutes) for **ship** trails in playback mode.
 * Ships move slowly; increments of 30 min / 1 h / 3 h.  60 min is the default.
 */
export const SHIP_TRAIL_MINUTE_OPTIONS = [30, 60, 180] as const;
export type ShipTrailMinutes = (typeof SHIP_TRAIL_MINUTE_OPTIONS)[number];
export type SpeedPreset = (typeof SPEED_PRESETS)[number];

/**
 * Simulated-time window size (minutes) for each speed preset.
 *
 * Each fetch covers this many simulated minutes in a SINGLE request.  The
 * rolling buffer keeps the previous, current, and several look-ahead windows
 * simultaneously (see {@link LOOKAHEAD_DEPTH}).  The window is chosen so a
 * real-time window lasts 5–10 real seconds (`windowMin / speed`), giving
 * ample lead time for the prefetch to arrive before it is needed.
 *
 * ```
 * 1  min/s →  10 sim-min  (plays in 10 real-s)
 * 5  min/s →  30 sim-min  (plays in  6 real-s)
 * 10 min/s →  60 sim-min  (plays in  6 real-s)
 * 30 min/s → 180 sim-min  (plays in  6 real-s)
 * 60 min/s → 300 sim-min  (plays in  5 real-s)
 * ```
 */
export const SPEED_TO_WINDOW_MINUTES: Record<SpeedPreset, number> = {
  1:   10,
  5:   30,
  10:  60,
  30: 180,
  60: 300,
} as const;

/**
 * Adaptive bucket size (seconds) for the `/api/flights/window` and
 * `/api/ships/window` endpoints, keyed by speed preset.
 *
 * **Design rationale**: `bucketSec = windowMinutes × 2`, yielding a constant
 * ~30 data points per entity per window regardless of speed.  30 points
 * provides smooth interpolation at slow speeds and is still acceptably coarse
 * at fast speeds where entities move too quickly to need fine resolution.
 *
 * ```
 * 1  min/s →  20 s  (30 pts / 10-min window)
 * 5  min/s →  60 s  (30 pts / 30-min window)
 * 10 min/s → 120 s  (30 pts / 60-min window)
 * 30 min/s → 360 s  (30 pts / 3-hr  window)
 * 60 min/s → 600 s  (30 pts / 5-hr  window)
 * ```
 */
export const SPEED_TO_BUCKET_SEC: Record<SpeedPreset, number> = {
  1:   20,
  5:   60,
  10: 120,
  30: 360,
  60: 600,
} as const;

/**
 * Number of look-ahead windows to buffer per speed preset.
 *
 * Faster speeds consume windows more quickly, so we pre-fetch more windows
 * ahead to avoid stalls.  The rolling buffer always holds 1 previous window
 * (seam anchor for backward interpolation at a boundary) + the current window
 * + `LOOKAHEAD_DEPTH[speed]` future windows.
 *
 * ```
 * 1  min/s → 2 look-ahead
 * 5  min/s → 3 look-ahead
 * 10 min/s → 3 look-ahead
 * 30 min/s → 4 look-ahead
 * 60 min/s → 5 look-ahead
 * ```
 */
export const LOOKAHEAD_DEPTH: Record<SpeedPreset, number> = {
  1:  2,
  5:  3,
  10: 3,
  30: 4,
  60: 5,
} as const;

// ---------------------------------------------------------------------------
// BBox type
// ---------------------------------------------------------------------------

/**
 * Geographic bounding box used to filter server-side window queries.
 * Null in the store means the query is global (whole globe).
 */
export interface Bbox {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
}

// ---------------------------------------------------------------------------
// Day helpers (exported for testing and hook use)
// ---------------------------------------------------------------------------

const MS_PER_DAY = 24 * 60 * 60 * 1_000;

/** Flight + ship data retention window (days). Scrubbing beyond this returns no data. */
export const MAX_RETENTION_DAYS = 5;

/**
 * Returns the UTC midnight (epoch ms) of the calendar day containing `ms`.
 *
 * @example
 * dayStartMs(Date.UTC(2026, 4, 30, 14, 0, 0))
 * // → Date.UTC(2026, 4, 30, 0, 0, 0)  (midnight UTC May 30 2026)
 */
export function dayStartMs(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

/**
 * Returns the exclusive upper-bound epoch ms for the day containing `ms`
 * — i.e. UTC midnight that begins the **next** day.
 *
 * @example
 * dayEndMs(Date.UTC(2026, 4, 30, 14, 0, 0))
 * // → Date.UTC(2026, 4, 31, 0, 0, 0)
 */
export function dayEndMs(ms: number): number {
  return dayStartMs(ms) + MS_PER_DAY;
}

// ---------------------------------------------------------------------------
// Store types
// ---------------------------------------------------------------------------

interface PlaybackState {
  mode: 'live' | 'playback';
  /**
   * UTC epoch ms of the selected day's 00:00:00 boundary.
   * Always a value produced by `dayStartMs(...)`.
   */
  selectedDay: number;
  /**
   * Current playback cursor in epoch ms.
   * Clamped to `[dayStart(selectedDay), dayEnd(selectedDay))`.
   */
  currentTime: number;
  playing: boolean;
  /** Simulated minutes advanced per real second — one of {@link SPEED_PRESETS}. */
  speedMinPerSec: SpeedPreset;
  /**
   * Server-side bbox filter for all window queries.
   * `null` means the query is global (whole globe).
   * Updated by the CameraController when the globe viewport changes.
   */
  bbox: Bbox | null;
  /**
   * `true` while the current playback window chunk is being fetched.
   * Written by `usePlaybackData`; consumed by `PlaybackHUD` for the loading indicator.
   */
  dataLoading: boolean;

  // ── Playback trail settings (persisted) ──────────────────────────────────
  /** Show breadcrumb trails behind aircraft in playback mode. Default: true. */
  playbackFlightTrailsEnabled: boolean;
  /** Show breadcrumb trails behind vessels in playback mode. Default: true. */
  playbackShipTrailsEnabled: boolean;
  /**
   * Trail history length for **flights** in playback (minutes).
   * Options: {@link FLIGHT_TRAIL_MINUTE_OPTIONS} — [1, 5, 15, 30, 60].
   */
  playbackFlightTrailMinutes: number;
  /**
   * Trail history length for **ships** in playback (minutes).
   * Options: {@link SHIP_TRAIL_MINUTE_OPTIONS} — [30, 60, 180].
   * Ships move slowly so increments are in 30-min/1-h/3-h steps.
   */
  playbackShipTrailMinutes: number;

  /**
   * Current merged flight tracks from the playback cache, synced by
   * `usePlaybackData` after each cache revision.  Read by `AreaScanPanel` in
   * playback mode to compute nearby flights without duplicating fetches.
   * Not persisted — starts empty, populated once playback mode activates.
   */
  playbackFlightTracks: FlightTrack[];
  /**
   * Current merged ship tracks from the playback cache, synced by
   * `usePlaybackData` after each cache revision.  Read by `AreaScanPanel` in
   * playback mode to compute nearby ships without duplicating fetches.
   * Not persisted — starts empty, populated once playback mode activates.
   */
  playbackShipTracks: ShipTrack[];
}

interface PlaybackActions {
  setMode: (mode: 'live' | 'playback') => void;
  /**
   * Set the day to review.  The cursor resets to the day's start and
   * playback is paused.  `dayStartEpochMs` is clamped to the
   * `[oldest-retained-day, today]` window.
   */
  setSelectedDay: (dayStartEpochMs: number) => void;
  /** Move the cursor to `ms`, clamped to the selected day's `[start, end)`. */
  setCurrentTime: (ms: number) => void;
  play: () => void;
  pause: () => void;
  /** Toggle between playing and paused. */
  toggle: () => void;
  setSpeed: (speed: SpeedPreset) => void;
  setBbox: (bbox: Bbox | null) => void;
  /**
   * Sync the data-loading state from `usePlaybackData`.
   * Set to `true` while the current chunk is in-flight; `false` when cached.
   */
  _setDataLoading: (loading: boolean) => void;
  /**
   * Advance the playback cursor by `deltaRealMs` real-world milliseconds.
   *
   * Converts to simulated time: `deltaRealMs × speedMinPerSec × 60 ms/sim-min`.
   * Pauses automatically when the end of the selected day is reached.
   *
   * Called by the clock driver (e.g. `requestAnimationFrame` loop or Cesium
   * `viewer.clock.onTick`) on each frame.  No-ops when not playing or not in
   * playback mode.
   */
  _tick: (deltaRealMs: number) => void;
  /**
   * Returns the adaptive `bucketSec` for the current speed.
   * Pass this as the `bucketSec` query param to the `/window` endpoints.
   */
  getBucketSec: () => number;
  /**
   * Returns the `[dayStart, dayEnd]` epoch-ms range for the selected day.
   * `dayEnd` is exclusive (midnight of the following day).
   */
  getDayRange: () => [number, number];

  // ── Playback trail setters ────────────────────────────────────────────────
  setPlaybackFlightTrailsEnabled: (enabled: boolean) => void;
  setPlaybackShipTrailsEnabled: (enabled: boolean) => void;
  /** Set flight trail length; `minutes` must be one of {@link FLIGHT_TRAIL_MINUTE_OPTIONS}. */
  setPlaybackFlightTrailMinutes: (minutes: number) => void;
  /** Set ship trail length; `minutes` must be one of {@link SHIP_TRAIL_MINUTE_OPTIONS}. */
  setPlaybackShipTrailMinutes: (minutes: number) => void;
  /** Internal: synced by `usePlaybackData` after each cache revision. Not persisted. */
  _setPlaybackFlightTracks: (tracks: FlightTrack[]) => void;
  /** Internal: synced by `usePlaybackData` after each cache revision. Not persisted. */
  _setPlaybackShipTracks: (tracks: ShipTrack[]) => void;
}

export type PlaybackStore = PlaybackState & PlaybackActions;

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Clamp a day-start epoch ms to the valid retention window. */
function clampToRetention(dayMs: number): number {
  const todayStart = dayStartMs(Date.now());
  const oldestStart = dayStartMs(Date.now() - MAX_RETENTION_DAYS * MS_PER_DAY);
  return clamp(dayStartMs(dayMs), oldestStart, todayStart);
}

function yesterdayStart(): number {
  return dayStartMs(Date.now() - MS_PER_DAY);
}

/**
 * Value-equality check for two viewport bounding boxes.
 *
 * `setBbox` is invoked on every camera `moveEnd` with a freshly-built object
 * literal. Without this guard an unchanged viewport still produces a new `bbox`
 * reference, which retriggers the full cache-invalidation effect in
 * `usePlaybackData` — clearing every cached window and blanking all playback
 * billboards for a frame (the visible "blink"). Comparing by value lets the
 * store short-circuit no-op updates so the `bbox` reference stays stable.
 *
 * @param a - Previous bbox, or `null` for a global (whole-globe) query.
 * @param b - Incoming bbox, or `null` for a global (whole-globe) query.
 * @returns `true` when both are the same reference / both `null`, or all four
 *          edges are strictly equal.
 */
function bboxEquals(a: Bbox | null, b: Bbox | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.minLat === b.minLat &&
    a.maxLat === b.maxLat &&
    a.minLon === b.minLon &&
    a.maxLon === b.maxLon
  );
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

export const usePlaybackStore = create<PlaybackStore>()(
  persist(
    (set, get) => ({
      mode: 'live',
      selectedDay: yesterdayStart(),
      currentTime: yesterdayStart(),
      playing: false,
      speedMinPerSec: 10,
      bbox: null,
      dataLoading: false,

      playbackFlightTrailsEnabled: true,
      playbackShipTrailsEnabled:   true,
      playbackFlightTrailMinutes:  30,
      playbackShipTrailMinutes:    60,

      playbackFlightTracks: [],
      playbackShipTracks:   [],

      setMode: (mode) =>
        set((s) => ({
          mode,
          // Stop playing when switching back to live
          playing: mode === 'playback' ? s.playing : false,
          // Reset cursor to day start when entering playback
          currentTime: mode === 'playback' ? dayStartMs(s.selectedDay) : s.currentTime,
        })),

      setSelectedDay: (dayStartEpochMs) => {
        const clamped = clampToRetention(dayStartEpochMs);
        set({ selectedDay: clamped, currentTime: clamped, playing: false });
      },

      setCurrentTime: (ms) => {
        const { selectedDay } = get();
        const start = dayStartMs(selectedDay);
        const end   = dayEndMs(selectedDay);
        set({ currentTime: clamp(ms, start, end - 1) });
      },

      play:   () => set({ playing: true }),
      pause:  () => set({ playing: false }),
      toggle: () => set((s) => ({ playing: !s.playing })),

      setSpeed: (speed) => set({ speedMinPerSec: speed }),

      setBbox: (bbox) => {
        // Skip no-op updates so an unchanged viewport keeps a stable `bbox`
        // reference — prevents the full cache-invalidation blink (see bboxEquals).
        if (bboxEquals(get().bbox, bbox)) return;
        set({ bbox });
      },

      _setDataLoading: (loading) => set({ dataLoading: loading }),

      _tick: (deltaRealMs) =>
        set((s) => {
          if (!s.playing || s.mode !== 'playback') return {};
          const start = dayStartMs(s.selectedDay);
          const end   = dayEndMs(s.selectedDay);
          // speed [min/s] × 60 [s/min] × deltaRealMs [ms] = simulated ms
          const simDeltaMs = deltaRealMs * s.speedMinPerSec * 60;
          const next = s.currentTime + simDeltaMs;
          if (next >= end) {
            // Reached end of day: pause and clamp to last valid ms
            return { currentTime: end - 1, playing: false };
          }
          return { currentTime: Math.max(start, next) };
        }),

      getBucketSec: () => SPEED_TO_BUCKET_SEC[get().speedMinPerSec],

      getDayRange: () => {
        const { selectedDay } = get();
        return [dayStartMs(selectedDay), dayEndMs(selectedDay)];
      },

      setPlaybackFlightTrailsEnabled: (enabled) => set({ playbackFlightTrailsEnabled: enabled }),
      setPlaybackShipTrailsEnabled:   (enabled) => set({ playbackShipTrailsEnabled:   enabled }),
      setPlaybackFlightTrailMinutes:  (minutes) => set({ playbackFlightTrailMinutes:  minutes }),
      setPlaybackShipTrailMinutes:    (minutes) => set({ playbackShipTrailMinutes:    minutes }),

      _setPlaybackFlightTracks: (tracks) => set({ playbackFlightTracks: tracks }),
      _setPlaybackShipTracks:   (tracks) => set({ playbackShipTracks:   tracks }),
    }),
    {
      name: 'omniscope-playback-prefs',
      // v1: added playback trail preference fields.
      // v0 → v1 migration: old persisted fields (selectedDay, speedMinPerSec) are preserved;
      // new trail fields are absent in v0 data and will be filled by Zustand's
      // initial-state shallow merge, yielding their declared defaults.
      version: 1,
      migrate: (persisted: unknown): Record<string, unknown> =>
        persisted as Record<string, unknown>,
      // Persist user preferences but NOT ephemeral state
      partialize: (state) => ({
        selectedDay:                  state.selectedDay,
        speedMinPerSec:               state.speedMinPerSec,
        playbackFlightTrailsEnabled:  state.playbackFlightTrailsEnabled,
        playbackShipTrailsEnabled:    state.playbackShipTrailsEnabled,
        playbackFlightTrailMinutes:   state.playbackFlightTrailMinutes,
        playbackShipTrailMinutes:     state.playbackShipTrailMinutes,
        // Not persisted: mode (always starts live), playing, currentTime, bbox, dataLoading
      }),
    },
  ),
);
