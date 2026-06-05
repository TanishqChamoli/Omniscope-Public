import { useEffect, useRef } from 'react';
import { useFlightsStore } from '@/store/useFlightsStore';
import { fetchAircraftStates, fetchGlobalFlights, AirplanesFetchError } from './client';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useViewportStore } from '@/store/useViewportStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { MAX_VIEWPORT_RADIUS_NM, VIEWPORT_REFETCH_DEBOUNCE_MS } from '@/lib/viewport/constants';

const MAX_BACKOFF_MS = 5 * 60 * 1000;
const CONSECUTIVE_FAILURE_THRESHOLD = 3;
const DEBOUNCE_MS = 600;

/**
 * Minimum poll interval enforced while GLOBAL mode is active.
 *
 * GLOBAL hits adsb.lol's free public endpoint (~1MB per call), so we floor the
 * interval at 10s to stay courteous. The user can still slow it down further
 * via the stepper, but not below this floor while GLOBAL is selected.
 */
const GLOBAL_MIN_POLL_MS = 10_000;

/**
 * Resolve the effective poll interval. When the current request resolves to a
 * GLOBAL fetch (global mode, or viewport mode zoomed out to the whole globe)
 * the interval is floored at {@link GLOBAL_MIN_POLL_MS} to bound the ~1 MB
 * payload; otherwise the raw value is used unchanged.
 */
function effectivePollMs(globalFetch: boolean, rawMs: number): number {
  return globalFetch ? Math.max(rawMs, GLOBAL_MIN_POLL_MS) : rawMs;
}

/**
 * Whether the current flight mode resolves to a GLOBAL fetch right now.
 * Viewport mode falls back to a global fetch when the whole globe is visible
 * (a point query would otherwise need a near-global radius), or when the user
 * has opted into loading everything globally.
 */
function resolvesToGlobalFetch(): boolean {
  if (useDisplaySettingsStore.getState().loadAllGlobally) return true;
  const mode = useFlightsStore.getState().flightMode;
  if (mode === 'global') return true;
  if (mode === 'viewport') return useViewportStore.getState().wholeGlobe;
  return false;
}

/**
 * Activates airplanes.live polling when `flightsEnabled` is true.
 *
 * Supports three modes:
 * - 'military': all military aircraft worldwide via airplanes.live /v2/mil
 * - 'viewport': aircraft near the camera center via airplanes.live /v2/point/{lat}/{lon}/{radius}
 * - 'global': every aircraft worldwide (~8k) via adsb.lol /v2/point/0/0/10000 (polled no faster than 10s)
 *
 * **Debounce semantics:** The raw `pollIntervalMs` from the store updates
 * immediately (so the UI stepper feels responsive), but the polling effect
 * only reacts to a *debounced* copy (600 ms settle time).
 *
 * **Timeout:** Every fetch is guarded by an AbortController that fires
 * after `min(pollInterval, 30 000) ms`.
 *
 * **Overlap guard:** If a fetch is still in flight when the next tick
 * fires, the tick is skipped (no parallel requests).
 *
 * **Auto-pause:** After 3 consecutive failures, polling pauses
 * automatically and the UI shows a "paused" state with a resume button.
 *
 * Mount this once at the app root (App.tsx).
 */
export function useFlightsPolling(): void {
  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const flightMode = useFlightsStore((s) => s.flightMode);
  const pollIntervalMs = useFlightsStore((s) => s.pollIntervalMs);
  const isPaused = useFlightsStore((s) => s.isPaused);
  const ingestSnapshot = useFlightsStore((s) => s._ingestSnapshot);
  const setError = useFlightsStore((s) => s._setError);
  const setPolling = useFlightsStore((s) => s._setPolling);
  const setPaused = useFlightsStore((s) => s._setPaused);
  const recordFailure = useFlightsStore((s) => s._recordFailure);
  const accumulateTrails = useFlightsStore((s) => s._accumulateTrails);
  // Pause live polling while in playback mode to avoid unnecessary upstream requests
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');
  // Bumped on every camera settle; drives the debounced viewport refetch below.
  const viewportRevision = useViewportStore((s) => s.revision);
  // Opt-in: load every flight globally regardless of viewport. Toggling it
  // triggers an immediate refetch (effect below) so the change is visible at once.
  const loadAllGlobally = useDisplaySettingsStore((s) => s.loadAllGlobally);

  const debouncedInterval = useDebouncedValue(pollIntervalMs, DEBOUNCE_MS);
  const debouncedViewportRevision = useDebouncedValue(
    viewportRevision,
    VIEWPORT_REFETCH_DEBOUNCE_MS,
  );

  const backoffRef = useRef(debouncedInterval);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);
  const lastFetchStartRef = useRef<number>(0);
  /** Latest `poll` fn, exposed so the viewport-refetch effect can trigger it. */
  const pollRef = useRef<(() => void) | null>(null);
  /** Skips the viewport-refetch on the very first settle (initial poll covers it). */
  const viewportRefetchPrimedRef = useRef(false);
  /** Skips the load-all refetch on the initial mount (initial poll covers it). */
  const loadAllPrimedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!flightsEnabled || isPaused || isPlayback) {
      clearTimer();
      abortInFlight();
      setPolling(false);
      return;
    }

    const isInitialSetup = useFlightsStore.getState().lastFetchAt === null;
    backoffRef.current = effectivePollMs(resolvesToGlobalFetch(), debouncedInterval);

    if (isInitialSetup) {
      poll();
    } else {
      scheduleBasedOnLastFetch();
    }

    function scheduleBasedOnLastFetch() {
      const lastFetchAt = useFlightsStore.getState().lastFetchAt;
      if (lastFetchAt === null) {
        poll();
        return;
      }

      const elapsedMs = (Date.now() / 1000 - lastFetchAt) * 1000;
      const remainingMs = backoffRef.current - elapsedMs;

      if (remainingMs <= 0) {
        poll();
      } else {
        clearTimer();
        timerRef.current = setTimeout(poll, remainingMs);
      }
    }

    async function poll() {
      if (!mountedRef.current) return;
      if (inFlightRef.current) return;

      if (document.visibilityState === 'hidden' || !navigator.onLine) {
        scheduleNext();
        return;
      }

      inFlightRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;

      const timeoutMs = Math.min(backoffRef.current, 30_000);
      const timeoutId = setTimeout(() => controller.abort('timeout'), timeoutMs);

      setPolling(true);
      lastFetchStartRef.current = Date.now();

      try {
        const state = useFlightsStore.getState();
        let result;
        if (state.flightMode === 'military') {
          result = await fetchAircraftStates({ endpoint: 'mil', signal: controller.signal });
        } else if (state.flightMode === 'global') {
          result = await fetchGlobalFlights({ signal: controller.signal });
        } else {
          // Viewport mode — size a point query to the live camera viewport.
          // When zoomed out to the whole globe (or the user opted into loading
          // everything globally, or the viewport radius isn't valid yet) the
          // radius would approach a global query, so fall back to the single
          // global fetch rather than a degenerate point query that returns ~none.
          const vp = useViewportStore.getState();
          const loadAll = useDisplaySettingsStore.getState().loadAllGlobally;
          result = (loadAll || vp.wholeGlobe || !(vp.radiusNm > 0))
            ? await fetchGlobalFlights({ signal: controller.signal })
            : await fetchAircraftStates({
                endpoint: 'point',
                center: vp.center,
                radiusNm: Math.min(Math.ceil(vp.radiusNm), MAX_VIEWPORT_RADIUS_NM),
                signal: controller.signal,
              });
        }
        if (!mountedRef.current) return;

        ingestSnapshot(result);
        accumulateTrails();
        backoffRef.current = effectivePollMs(
          resolvesToGlobalFetch(),
          useFlightsStore.getState().pollIntervalMs
        );
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        if (controller.signal.aborted && !useFlightsStore.getState().flightsEnabled) return;

        const msg = err instanceof Error ? err.message : 'Unknown fetch error';
        setError(msg);

        if (err instanceof AirplanesFetchError && err.status === 429) {
          backoffRef.current = Math.min(60_000, MAX_BACKOFF_MS);
        } else {
          backoffRef.current = Math.min(backoffRef.current * 2, MAX_BACKOFF_MS);
        }

        const failures = recordFailure();
        if (failures >= CONSECUTIVE_FAILURE_THRESHOLD) {
          setPaused(true);
          setError('Upstream unreachable · paused');
          return;
        }
      } finally {
        clearTimeout(timeoutId);
        inFlightRef.current = false;
        if (mountedRef.current) {
          setPolling(false);
          scheduleNext();
        }
      }
    }

    function scheduleNext() {
      clearTimer();
      if (!mountedRef.current) return;
      const state = useFlightsStore.getState();
      if (!state.flightsEnabled || state.isPaused) return;
      timerRef.current = setTimeout(poll, backoffRef.current);
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible' && useFlightsStore.getState().flightsEnabled && !useFlightsStore.getState().isPaused) {
        clearTimer();
        if (!inFlightRef.current) poll();
      }
    }

    function handleOnline() {
      const state = useFlightsStore.getState();
      if (state.flightsEnabled && !state.isPaused) {
        clearTimer();
        if (!inFlightRef.current) poll();
      }
    }

    pollRef.current = poll;
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('online', handleOnline);

    return () => {
      pollRef.current = null;
      clearTimer();
      abortInFlight();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('online', handleOnline);
    };
  }, [flightsEnabled, flightMode, isPaused, isPlayback, debouncedInterval, ingestSnapshot, setError, setPolling, setPaused, recordFailure, accumulateTrails]);

  // Viewport-driven refetch: when the camera settles (debounced) and we're in
  // viewport mode, trigger an extra poll so the in-view aircraft set refreshes
  // promptly on pan/zoom instead of waiting for the next cadence tick. The
  // poll() overlap guard + scheduleNext keep this from spamming the API.
  useEffect(() => {
    if (!viewportRefetchPrimedRef.current) {
      // Skip the initial settle — the main effect already issued the first poll.
      viewportRefetchPrimedRef.current = true;
      return;
    }
    const state = useFlightsStore.getState();
    if (!state.flightsEnabled || state.isPaused) return;
    if (usePlaybackStore.getState().mode === 'playback') return;
    if (state.flightMode !== 'viewport') return;
    pollRef.current?.();
  }, [debouncedViewportRevision]);

  // Load-all-globally toggle: refetch immediately when the user flips it so the
  // global ↔ viewport set swaps without waiting for the next cadence tick.
  useEffect(() => {
    if (!loadAllPrimedRef.current) {
      loadAllPrimedRef.current = true;
      return;
    }
    const state = useFlightsStore.getState();
    if (!state.flightsEnabled || state.isPaused) return;
    if (usePlaybackStore.getState().mode === 'playback') return;
    pollRef.current?.();
  }, [loadAllGlobally]);

  function clearTimer() {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }

  function abortInFlight() {
    if (abortRef.current) {
      abortRef.current.abort('cleanup');
      abortRef.current = null;
    }
    inFlightRef.current = false;
  }
}
