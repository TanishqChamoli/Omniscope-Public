/**
 * Windowed playback data hook — viewport-bbox constrained, multi-window rolling buffer.
 *
 * Fetches time-window chunks from `/api/flights/window` and `/api/ships/window`
 * independently, gated by the LayerPanel enable flags (`useFlightsStore.flightsEnabled`
 * and `useShipsStore.shipsEnabled`).
 *
 * ## Fetch strategy
 *
 * - **Viewport-bbox always**: every request includes bbox params derived from
 *   the current camera viewport.  If bbox is unavailable (null), ALL fetches
 *   are blocked until the camera reports a valid rectangle.  A global
 *   (bbox-less) query is NEVER issued.
 *
 * - **Multi-window rolling buffer**: keeps 1 previous window (seam anchor) +
 *   the current window + `LOOKAHEAD_DEPTH[speed]` look-ahead windows
 *   simultaneously.  Tracks from the three rendering windows (prev + current +
 *   next) are *merged* per-entity before interpolation so the interpolation
 *   engine always has bracketing points across any window boundary — zero gap,
 *   zero entity pop-in/out at seams.
 *
 * - **Speed-adaptive density**: `bucketSec = windowMinutes × 2`, yielding a
 *   constant ~30 data points per entity per window regardless of speed.
 *
 * - **Earlier prefetch**: fetches start at ≥ 50 % of the current window
 *   consumed (down from 75 %) and look-ahead depth scales with
 *   `speedMinPerSec` (faster → more windows buffered ahead).
 *
 * - **Cache eviction**: windows outside `[prevWindow, current + lookahead]`
 *   are evicted from the in-memory cache to bound memory usage.
 *
 * ## Key invariant (anti-throttle)
 *
 * A **disabled** layer (via the LayerPanel toggle) makes **zero** network
 * requests and holds no cached data.  Toggling a layer off immediately aborts
 * all in-flight fetches and clears its cache.  Toggling it back on re-fetches
 * as needed.
 *
 * ## Mount
 *
 * Mount once near the app root (e.g. alongside `useSatellitePropagator` in
 * `App.tsx`).  The hook is a no-op when `mode === 'live'`.
 */

import { useEffect, useRef, useCallback, useMemo, useState } from 'react';
import {
  usePlaybackStore,
  SPEED_TO_BUCKET_SEC,
  SPEED_TO_WINDOW_MINUTES,
  LOOKAHEAD_DEPTH,
  dayStartMs,
  type Bbox,
  type SpeedPreset,
} from '@/store/usePlaybackStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useShipsStore } from '@/store/useShipsStore';
import type {
  FlightWindowResponse,
  ShipWindowResponse,
  FlightTrack,
  ShipTrack,
} from './types';
import {
  mergeFlightTracks,
  mergeShipTracks,
} from './interpolate';

/**
 * Maximum trail look-back in milliseconds — caps buffer retention.
 * Matches the largest `SHIP_TRAIL_MINUTE_OPTIONS` value (180 min).
 */
const MAX_TRAIL_MS = 180 * 60_000;

/** Minimum ms before a failed window is eligible for retry (Fix 1 — failure backoff). */
const RETRY_BACKOFF_MS                = 5_000;
/** Maximum simultaneous in-flight playback fetch calls (Fix 2 — concurrency semaphore). */
const MAX_CONCURRENT_PLAYBACK_FETCHES = 6;
/** Maximum backward-history windows scheduled per scheduling pass per layer (Fix 4). */
const MAX_BACKWARD_FETCH_WINDOWS      = 6;

// ---------------------------------------------------------------------------
// Pure helpers (exported for unit testing)
// ---------------------------------------------------------------------------

/**
 * Returns the simulated-clock duration of one fetch window in milliseconds,
 * derived from the speed preset via {@link SPEED_TO_WINDOW_MINUTES}.
 */
export function windowDurationMs(speedMinPerSec: SpeedPreset): number {
  return SPEED_TO_WINDOW_MINUTES[speedMinPerSec] * 60 * 1_000;
}

/**
 * Snaps `t` to the start of the window it falls in, relative to `dayStart`.
 *
 * Windows are aligned to `dayStart` and each covers `windowMs` of simulated
 * time.  A cursor anywhere in `[dayStart + n·W, dayStart + (n+1)·W)` maps to
 * `dayStart + n·W`.
 *
 * @param t        - Simulated cursor (epoch ms).
 * @param dayStart - UTC midnight epoch ms of the selected day.
 * @param windowMs - Window duration returned by {@link windowDurationMs}.
 */
export function windowStartOf(t: number, dayStart: number, windowMs: number): number {
  const offset = Math.max(0, t - dayStart);
  return dayStart + Math.floor(offset / windowMs) * windowMs;
}

/**
 * Returns `true` when the prefetch for the *next* window should be queued —
 * i.e. when the cursor has consumed ≥ 50 % of the current window.
 *
 * Triggering at 50 % (vs the old 75 %) gives a larger lead-time budget,
 * which is especially important at high speeds where a window covers only
 * 5–10 real seconds.
 *
 * @param currentTime - Simulated cursor (epoch ms).
 * @param windowStart - Start of the current window (from {@link windowStartOf}).
 * @param windowMs    - Window duration.
 */
export function prefetchTriggered(
  currentTime: number,
  windowStart: number,
  windowMs: number,
): boolean {
  return currentTime - windowStart >= 0.5 * windowMs;
}

/**
 * Returns the number of look-ahead windows to pre-fetch for the given speed,
 * derived from {@link LOOKAHEAD_DEPTH}.
 *
 * Higher speeds consume windows faster and therefore need a deeper buffer to
 * avoid stalls between window transitions.
 *
 * @param speedMinPerSec - Current playback speed preset.
 */
export function lookaheadWindowCount(speedMinPerSec: SpeedPreset): number {
  return LOOKAHEAD_DEPTH[speedMinPerSec];
}

/**
 * Guard that MUST be true before scheduling any window fetch.
 *
 * Prevents global (bbox-less) queries — the primary anti-throttle invariant.
 *
 * @param bbox         - Current viewport bbox from the store.  `null` means
 *                       the camera has not yet reported a valid rectangle.
 * @param layerEnabled - Whether the layer's toggle is on.
 */
export function canScheduleFetch(bbox: Bbox | null, layerEnabled: boolean): boolean {
  return bbox !== null && layerEnabled;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PlaybackPositions {
  /**
   * `true` while the current window is in-flight for any enabled layer.
   * The consuming layer can show a loading indicator or hold the last frame.
   */
  isLoading: boolean;
  /**
   * Merged raw flight tracks from all cached windows (trail history buffer).
   * Each track's `points` array spans from the oldest retained window to the
   * newest look-ahead window; sorted ascending by `ts`.
   * Used by {@link PlaybackTrails} to render breadcrumb polylines and by
   * {@link PlaybackLayer}'s `onTick` for per-frame position interpolation.
   * Only updates when new windows are fetched (not on every `currentTime` tick).
   */
  flightTracks: FlightTrack[];
  /**
   * Merged raw ship tracks from all cached windows (trail history buffer).
   * Same semantics as {@link flightTracks}.
   */
  shipTracks: ShipTrack[];
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function usePlaybackData(): PlaybackPositions {
  const mode           = usePlaybackStore((s) => s.mode);
  const currentTime    = usePlaybackStore((s) => s.currentTime);
  const selectedDay    = usePlaybackStore((s) => s.selectedDay);
  const speedMinPerSec = usePlaybackStore((s) => s.speedMinPerSec);
  const bbox           = usePlaybackStore((s) => s.bbox);
  const getDayRange    = usePlaybackStore((s) => s.getDayRange);
  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const flightTypeFilter = useFlightsStore((s) => s.flightTypeFilter);
  const shipsEnabled   = useShipsStore((s) => s.shipsEnabled);

  // Trail settings — drive eviction boundary + trail-history backward-fetch
  const playbackFlightTrailsEnabled = usePlaybackStore((s) => s.playbackFlightTrailsEnabled);
  const playbackShipTrailsEnabled   = usePlaybackStore((s) => s.playbackShipTrailsEnabled);
  const playbackFlightTrailMinutes  = usePlaybackStore((s) => s.playbackFlightTrailMinutes);
  const playbackShipTrailMinutes    = usePlaybackStore((s) => s.playbackShipTrailMinutes);

  // Per-layer caches keyed by window-start epoch ms
  const flightCacheRef    = useRef<Map<number, FlightTrack[]>>(new Map());
  const shipCacheRef      = useRef<Map<number, ShipTrack[]>>(new Map());
  // In-flight fetches per layer
  const flightInflightRef = useRef<Map<number, AbortController>>(new Map());
  const shipInflightRef   = useRef<Map<number, AbortController>>(new Map());

  // Fix 1: failure backoff — windowStart → last-failure timestamp (ms).
  // Prevents immediate 60-fps retry of failed windows (RETRY_BACKOFF_MS = 5 s).
  const flightFailedRef   = useRef<Map<number, number>>(new Map());
  const shipFailedRef     = useRef<Map<number, number>>(new Map());

  // Fix 2: concurrency semaphore — tracks active fetch count + deferred thunk queue.
  // At most MAX_CONCURRENT_PLAYBACK_FETCHES fetches run simultaneously; the rest queue.
  const playbackActiveRef = useRef(0);
  const playbackQueueRef  = useRef<Array<() => void>>([]);

  // Fix 3: window-key gate — skips scheduling effect re-runs when the fetch
  // frontier (window start + trail depth + layer enable states) is unchanged.
  // Encodes layer states so toggling a layer on/off correctly triggers a new pass.
  const prevWindowKeyRef  = useRef<string | null>(null);

  // Bumped after each cache write to wake up the useMemo below
  const [revision, setRevision] = useState(0);
  const bumpRevision = useCallback(() => setRevision((r) => r + 1), []);

  // -------------------------------------------------------------------------
  // Full cache invalidation when query dimensions change
  // -------------------------------------------------------------------------

  useEffect(() => {
    for (const ctrl of flightInflightRef.current.values()) ctrl.abort('invalidated');
    for (const ctrl of shipInflightRef.current.values()) ctrl.abort('invalidated');
    flightInflightRef.current.clear();
    shipInflightRef.current.clear();
    flightCacheRef.current.clear();
    shipCacheRef.current.clear();
    flightFailedRef.current.clear();
    shipFailedRef.current.clear();
    playbackQueueRef.current = [];
    playbackActiveRef.current = 0;
    prevWindowKeyRef.current = null;
    bumpRevision();
  }, [selectedDay, bbox, speedMinPerSec, bumpRevision]);

  // -------------------------------------------------------------------------
  // Layer-disable: abort in-flight + clear that layer's cache immediately
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (!flightsEnabled) {
      for (const ctrl of flightInflightRef.current.values()) ctrl.abort('layer-disabled');
      flightInflightRef.current.clear();
      flightCacheRef.current.clear();
      flightFailedRef.current.clear();
      bumpRevision();
    }
  }, [flightsEnabled, bumpRevision]);

  useEffect(() => {
    if (!shipsEnabled) {
      for (const ctrl of shipInflightRef.current.values()) ctrl.abort('layer-disabled');
      shipInflightRef.current.clear();
      shipCacheRef.current.clear();
      shipFailedRef.current.clear();
      bumpRevision();
    }
  }, [shipsEnabled, bumpRevision]);

  // When flightTypeFilter changes, cached flight windows no longer reflect the
  // active category set — invalidate and refetch with the updated flags param.
  useEffect(() => {
    for (const ctrl of flightInflightRef.current.values()) ctrl.abort('type-filter-changed');
    flightInflightRef.current.clear();
    flightCacheRef.current.clear();
    flightFailedRef.current.clear();
    prevWindowKeyRef.current = null;
    bumpRevision();
  }, [flightTypeFilter, bumpRevision]);

  // -------------------------------------------------------------------------
  // Chunk fetchers — one per layer (no cross-layer coupling)
  // -------------------------------------------------------------------------

  /**
   * Fetches a single window of flight data.
   *
   * @param windowStart - Window start epoch ms (snapped to window boundary).
   * @param windowMs    - Window duration ms (speed-derived).
   * @param bucketSec   - Time-bucket granularity for the query.
   * @param signal      - AbortSignal tied to this window's AbortController.
   */
  const fetchFlightChunk = useCallback(
    async (
      windowStart: number,
      windowMs: number,
      bucketSec: number,
      signal: AbortSignal,
    ): Promise<void> => {
      try {
        const [dayStart, dayEnd] = getDayRange();
        if (windowStart < dayStart || windowStart >= dayEnd) return;

        const windowEnd = Math.min(windowStart + windowMs, dayEnd);
        const params = new URLSearchParams({
          start:     String(windowStart),
          end:       String(windowEnd),
          bucketSec: String(bucketSec),
          // bbox is always present — guaranteed by canScheduleFetch guard in caller
          minLat:    String(bbox!.minLat),
          maxLat:    String(bbox!.maxLat),
          minLon:    String(bbox!.minLon),
          maxLon:    String(bbox!.maxLon),
        });

        // Append flags when not all categories are enabled so the server pre-filters.
        // When all are enabled the param is omitted for backward compatibility.
        const allCategoryKeys = Object.keys(flightTypeFilter) as (keyof typeof flightTypeFilter)[];
        const enabledCats = allCategoryKeys.filter((c) => flightTypeFilter[c]);
        if (enabledCats.length < allCategoryKeys.length) {
          params.set('flags', enabledCats.join(','));
        }

        const res = await fetch(`/api/flights/window?${params.toString()}`, { signal });
        if (signal.aborted) return;
        if (!res.ok) throw new Error(`flights/window returned ${res.status} ${res.statusText}`);
        const json = await res.json() as FlightWindowResponse;
        if (signal.aborted) return;
        flightCacheRef.current.set(windowStart, json.tracks);
        flightInflightRef.current.delete(windowStart);
        flightFailedRef.current.delete(windowStart);
        bumpRevision();
      } catch (err) {
        if (!signal.aborted) {
          console.error(
            `[Playback] Flight window failed @ ${new Date(windowStart).toISOString()}:`,
            err instanceof Error ? err.message : err,
          );
          flightInflightRef.current.delete(windowStart);
          flightFailedRef.current.set(windowStart, Date.now());
        }
      } finally {
        // Semaphore drain: release one active slot and start the next queued fetch.
        if (playbackActiveRef.current > 0) playbackActiveRef.current--;
        const next = playbackQueueRef.current.shift();
        if (next) { playbackActiveRef.current++; next(); }
      }
    },
    [bbox, getDayRange, bumpRevision, flightTypeFilter],
  );

  /**
   * Fetches a single window of ship data.
   *
   * @param windowStart - Window start epoch ms (snapped to window boundary).
   * @param windowMs    - Window duration ms (speed-derived).
   * @param bucketSec   - Time-bucket granularity for the query.
   * @param signal      - AbortSignal tied to this window's AbortController.
   */
  const fetchShipChunk = useCallback(
    async (
      windowStart: number,
      windowMs: number,
      bucketSec: number,
      signal: AbortSignal,
    ): Promise<void> => {
      try {
        const [dayStart, dayEnd] = getDayRange();
        if (windowStart < dayStart || windowStart >= dayEnd) return;

        const windowEnd = Math.min(windowStart + windowMs, dayEnd);
        const params = new URLSearchParams({
          start:     String(windowStart),
          end:       String(windowEnd),
          bucketSec: String(bucketSec),
          // bbox is always present — guaranteed by canScheduleFetch guard in caller
          minLat:    String(bbox!.minLat),
          maxLat:    String(bbox!.maxLat),
          minLon:    String(bbox!.minLon),
          maxLon:    String(bbox!.maxLon),
        });

        const res = await fetch(`/api/ships/window?${params.toString()}`, { signal });
        if (signal.aborted) return;
        if (!res.ok) throw new Error(`ships/window returned ${res.status} ${res.statusText}`);
        const json = await res.json() as ShipWindowResponse;
        if (signal.aborted) return;
        shipCacheRef.current.set(windowStart, json.tracks);
        shipInflightRef.current.delete(windowStart);
        shipFailedRef.current.delete(windowStart);
        bumpRevision();
      } catch (err) {
        if (!signal.aborted) {
          console.error(
            `[Playback] Ship window failed @ ${new Date(windowStart).toISOString()}:`,
            err instanceof Error ? err.message : err,
          );
          shipInflightRef.current.delete(windowStart);
          shipFailedRef.current.set(windowStart, Date.now());
        }
      } finally {
        // Semaphore drain: release one active slot and start the next queued fetch.
        if (playbackActiveRef.current > 0) playbackActiveRef.current--;
        const next = playbackQueueRef.current.shift();
        if (next) { playbackActiveRef.current++; next(); }
      }
    },
    [bbox, getDayRange, bumpRevision],
  );

  // -------------------------------------------------------------------------
  // Fetch scheduling — rolling buffer: 1 prev + current + N look-ahead.
  //
  // Invariants:
  //   1. bbox MUST be non-null (canScheduleFetch guards both layers).
  //   2. Layer must be enabled (canScheduleFetch guards both layers).
  //   3. At most MAX_CONCURRENT_PLAYBACK_FETCHES windows in-flight across both
  //      layers simultaneously; excess fetches are queued (Fix 2 semaphore).
  //   4. Failed windows are blocked from retry for RETRY_BACKOFF_MS (Fix 1).
  //   5. At most MAX_BACKWARD_FETCH_WINDOWS backward windows scheduled per pass
  //      per layer (Fix 4); eviction math is unaffected.
  //   6. Cached windows outside [keepMin, keepMax] are evicted.
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (mode !== 'playback') return;

    const bucketSec = SPEED_TO_BUCKET_SEC[speedMinPerSec];
    const wMs       = windowDurationMs(speedMinPerSec);
    const [dayStart, dayEnd] = getDayRange();
    const lookahead = lookaheadWindowCount(speedMinPerSec);

    const clampedTime = Math.max(dayStart, Math.min(dayEnd - 1, currentTime));
    const wStart      = windowStartOf(clampedTime, dayStart, wMs);
    const prevWStart  = wStart - wMs;

    // Trail history: how far back to retain cached windows.
    // Cap at MAX_TRAIL_MS regardless of user setting to bound memory.
    const maxTrailMs = Math.min(
      MAX_TRAIL_MS,
      Math.max(
        playbackFlightTrailsEnabled ? playbackFlightTrailMinutes * 60_000 : 0,
        playbackShipTrailsEnabled   ? playbackShipTrailMinutes   * 60_000 : 0,
      ),
    );

    // Fix 3: suppress re-runs when the scheduling frontier is unchanged.
    // The key encodes window start + trail depth + which layers are active so
    // that toggling a layer on/off correctly triggers a fresh scheduling pass.
    // prevWindowKeyRef is reset to null by the invalidation effect and by the
    // flightTypeFilter effect, so the first post-invalidation pass always runs.
    const windowKey = `${wStart}:${maxTrailMs}:${flightsEnabled ? 1 : 0}:${shipsEnabled ? 1 : 0}`;
    if (windowKey === prevWindowKeyRef.current) return;
    prevWindowKeyRef.current = windowKey;

    // Eviction bounds — keep prev + current + all lookahead windows, PLUS the
    // trail-history buffer going back maxTrailMs from the current cursor.
    const trailKeepMin = maxTrailMs > 0
      ? Math.max(dayStart, currentTime - maxTrailMs - wMs)
      : Math.max(dayStart, prevWStart);
    const keepMin = Math.min(Math.max(dayStart, prevWStart), trailKeepMin);
    const keepMax = wStart + lookahead * wMs;

    // Fix 2: fire fetch immediately when under the semaphore limit, queue otherwise.
    function scheduleOrQueue(fn: () => void): void {
      if (playbackActiveRef.current < MAX_CONCURRENT_PLAYBACK_FETCHES) {
        playbackActiveRef.current++;
        fn();
      } else {
        playbackQueueRef.current.push(fn);
      }
    }

    // Fix 1: a window is eligible for fetching when: not cached, not in-flight,
    // and not within the failure backoff window.
    const now = Date.now();
    function flightFetchable(ws: number): boolean {
      if (flightCacheRef.current.has(ws) || flightInflightRef.current.has(ws)) return false;
      const failedAt = flightFailedRef.current.get(ws);
      return failedAt === undefined || now - failedAt > RETRY_BACKOFF_MS;
    }
    function shipFetchable(ws: number): boolean {
      if (shipCacheRef.current.has(ws) || shipInflightRef.current.has(ws)) return false;
      const failedAt = shipFailedRef.current.get(ws);
      return failedAt === undefined || now - failedAt > RETRY_BACKOFF_MS;
    }

    if (canScheduleFetch(bbox, flightsEnabled)) {
      // Previous window: seam anchor so interpolation has a lo-bracket at the boundary.
      if (prevWStart >= dayStart && flightFetchable(prevWStart)) {
        const ctrl = new AbortController();
        flightInflightRef.current.set(prevWStart, ctrl);
        scheduleOrQueue(() => fetchFlightChunk(prevWStart, wMs, bucketSec, ctrl.signal));
      }
      // Current + N look-ahead windows.
      for (let i = 0; i <= lookahead; i++) {
        const ws = wStart + i * wMs;
        if (ws >= dayEnd) break;
        if (flightFetchable(ws)) {
          const ctrl = new AbortController();
          flightInflightRef.current.set(ws, ctrl);
          scheduleOrQueue(() => fetchFlightChunk(ws, wMs, bucketSec, ctrl.signal));
        }
      }
      // Trail-history backward-fetch: schedule at most MAX_BACKWARD_FETCH_WINDOWS
      // uncached windows in [trailKeepMin, prevWStart) per pass (Fix 4 — only the
      // SCHEDULING is capped; eviction math via keepMin is unchanged).
      if (maxTrailMs > 0) {
        let backwardScheduled = 0;
        for (
          let ws = keepMin;
          ws < prevWStart && backwardScheduled < MAX_BACKWARD_FETCH_WINDOWS;
          ws += wMs
        ) {
          if (ws < dayStart || ws >= dayEnd) continue;
          if (flightFetchable(ws)) {
            backwardScheduled++;
            const ctrl = new AbortController();
            flightInflightRef.current.set(ws, ctrl);
            scheduleOrQueue(() => fetchFlightChunk(ws, wMs, bucketSec, ctrl.signal));
          }
        }
      }
      // Evict cached windows that have scrolled out of the rolling buffer.
      let flightEvicted = false;
      for (const key of Array.from(flightCacheRef.current.keys())) {
        if (key < keepMin || key > keepMax) { flightCacheRef.current.delete(key); flightEvicted = true; }
      }
      if (flightEvicted) bumpRevision();
    }

    if (canScheduleFetch(bbox, shipsEnabled)) {
      if (prevWStart >= dayStart && shipFetchable(prevWStart)) {
        const ctrl = new AbortController();
        shipInflightRef.current.set(prevWStart, ctrl);
        scheduleOrQueue(() => fetchShipChunk(prevWStart, wMs, bucketSec, ctrl.signal));
      }
      for (let i = 0; i <= lookahead; i++) {
        const ws = wStart + i * wMs;
        if (ws >= dayEnd) break;
        if (shipFetchable(ws)) {
          const ctrl = new AbortController();
          shipInflightRef.current.set(ws, ctrl);
          scheduleOrQueue(() => fetchShipChunk(ws, wMs, bucketSec, ctrl.signal));
        }
      }
      // Trail-history backward-fetch for ships (capped at MAX_BACKWARD_FETCH_WINDOWS).
      if (maxTrailMs > 0) {
        let backwardScheduled = 0;
        for (
          let ws = keepMin;
          ws < prevWStart && backwardScheduled < MAX_BACKWARD_FETCH_WINDOWS;
          ws += wMs
        ) {
          if (ws < dayStart || ws >= dayEnd) continue;
          if (shipFetchable(ws)) {
            backwardScheduled++;
            const ctrl = new AbortController();
            shipInflightRef.current.set(ws, ctrl);
            scheduleOrQueue(() => fetchShipChunk(ws, wMs, bucketSec, ctrl.signal));
          }
        }
      }
      let shipEvicted = false;
      for (const key of Array.from(shipCacheRef.current.keys())) {
        if (key < keepMin || key > keepMax) { shipCacheRef.current.delete(key); shipEvicted = true; }
      }
      if (shipEvicted) bumpRevision();
    }
  // fetchFlightChunk / fetchShipChunk intentionally omitted from deps (Fix 5):
  // their upstream deps — bbox, flightTypeFilter — already appear in this array
  // or trigger the invalidation / type-filter effects which reset prevWindowKeyRef
  // so the next scheduling pass runs fresh.  Including the callback refs caused
  // phantom re-runs on every bbox change via function-identity churn.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    mode,
    currentTime,
    speedMinPerSec,
    bbox,
    flightsEnabled,
    shipsEnabled,
    getDayRange,
    flightTypeFilter,
    playbackFlightTrailsEnabled,
    playbackShipTrailsEnabled,
    playbackFlightTrailMinutes,
    playbackShipTrailMinutes,
  ]);

  // -------------------------------------------------------------------------
  // Cleanup on unmount
  // -------------------------------------------------------------------------

  useEffect(() => {
    return () => {
      for (const ctrl of flightInflightRef.current.values()) ctrl.abort('unmount');
      for (const ctrl of shipInflightRef.current.values()) ctrl.abort('unmount');
    };
  }, []);

  // -------------------------------------------------------------------------
  // Merged tracks for the trail buffer — recomputed only when cache changes
  // (NOT on every currentTime tick), so PlaybackTrails gets a stable reference
  // between cache updates, and PlaybackLayer's onTick reads fresh merged tracks
  // without triggering React re-renders.
  // -------------------------------------------------------------------------

  const tracksMemo = useMemo((): { flightTracks: FlightTrack[]; shipTracks: ShipTrack[] } => {
    if (mode !== 'playback') return { flightTracks: [], shipTracks: [] };

    // Merge ALL currently-cached windows (trail history + current + look-ahead)
    // into a single per-entity track. PlaybackTrails filters by ts ≤ currentTime.
    // PlaybackLayer's onTick calls buildFlightPositionsAt on these merged tracks.
    const allFlightWindows = Array.from(flightCacheRef.current.values());
    const allShipWindows   = Array.from(shipCacheRef.current.values());

    return {
      flightTracks: allFlightWindows.length > 0 ? mergeFlightTracks(allFlightWindows) : [],
      shipTracks:   allShipWindows.length   > 0 ? mergeShipTracks(allShipWindows)     : [],
    };
  // revision is the only cache-change signal; currentTime is intentionally excluded
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, revision]);

  // -------------------------------------------------------------------------
  // Loading-state derivation — cheap O(1) check, runs on every tick
  // (currentTime changes the relevant window boundary occasionally)
  // -------------------------------------------------------------------------

  const positions = useMemo((): { isLoading: boolean } => {
    if (mode !== 'playback') return { isLoading: false };

    const wMs      = windowDurationMs(speedMinPerSec);
    const dayStart = dayStartMs(selectedDay);
    const wStart   = windowStartOf(currentTime, dayStart, wMs);

    const flightCache = flightCacheRef.current;
    const flightLoading = flightsEnabled && !flightCache.has(wStart) && flightInflightRef.current.has(wStart);
    const shipCache   = shipCacheRef.current;
    const shipLoading   = shipsEnabled   && !shipCache.has(wStart)   && shipInflightRef.current.has(wStart);

    return { isLoading: flightLoading || shipLoading };
  // revision gates cache reads — cacheRef itself doesn't trigger re-renders
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, currentTime, selectedDay, speedMinPerSec, flightsEnabled, shipsEnabled, revision]);

  // Sync loading state to the store so PlaybackHUD can read it without
  // needing a separate usePlaybackData() call.
  useEffect(() => {
    usePlaybackStore.getState()._setDataLoading(positions.isLoading);
  }, [positions.isLoading]);

  // Sync tracks to the store so AreaScanPanel can compute nearby playback
  // entities without calling usePlaybackData() a second time (which would
  // trigger duplicate fetches).
  useEffect(() => {
    usePlaybackStore.getState()._setPlaybackFlightTracks(tracksMemo.flightTracks);
  }, [tracksMemo.flightTracks]);

  useEffect(() => {
    usePlaybackStore.getState()._setPlaybackShipTracks(tracksMemo.shipTracks);
  }, [tracksMemo.shipTracks]);

  return {
    isLoading:    positions.isLoading,
    flightTracks: tracksMemo.flightTracks,
    shipTracks:   tracksMemo.shipTracks,
  };
}
