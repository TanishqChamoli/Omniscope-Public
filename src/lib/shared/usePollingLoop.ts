import { useEffect, useRef } from 'react';

/**
 * Options for the {@link usePollingLoop} hook.
 *
 * @template T - The type returned by `fetchFn` on each successful poll.
 */
export interface PollingLoopOptions<T> {
  /**
   * Whether the polling loop should run.
   * Setting to `false` immediately pauses polling and aborts any in-flight request.
   */
  enabled: boolean;

  /**
   * Milliseconds between the completion of one fetch and the start of the next.
   * Changing this value causes the loop to restart with the new interval.
   */
  intervalMs: number;

  /**
   * Async function executed on each poll tick.
   * Receives an `AbortSignal` — honour it by passing to `fetch()`.
   *
   * **Stability:** pass a stable reference (or `useCallback`-memoized function) to
   * avoid restarting the loop on every render.  The loop effect lists `fetchFn` as
   * a dependency, so a new reference will trigger an immediate re-fetch (useful when
   * a parameter like a time-window changes).
   */
  fetchFn: (signal: AbortSignal) => Promise<T>;

  /**
   * Called with the resolved value when `fetchFn` succeeds.
   * Updated via ref — changes do not restart the loop.
   */
  onData: (data: T) => void;

  /**
   * Called with a human-readable error message when `fetchFn` rejects with a
   * non-abort error.  Updated via ref — changes do not restart the loop.
   */
  onError?: (msg: string) => void;

  /**
   * Called with `true` immediately before each fetch starts and the generic hook
   * does NOT call it with `false` — each layer controls its own loading semantics.
   * Updated via ref — changes do not restart the loop.
   */
  setLoading?: (loading: boolean) => void;

  /**
   * Optional label used in debug output (e.g. `'quakes'`).
   * Has no runtime effect — purely for developer ergonomics.
   */
  label?: string;
}

/**
 * Generic interval-poll hook shared by data-layer hooks (quakes, wildfires,
 * volcanoes, gpsjam, …).
 *
 * Behaviour contract (identical to the original per-layer hooks):
 * - Fires an immediate poll on mount / when `enabled` flips to `true`.
 * - Schedules the next poll `intervalMs` after the *completion* of the previous one.
 * - **Overlap guard:** if a fetch is still in flight when the next tick fires, the
 *   tick is skipped (no parallel requests).
 * - **Tab pause:** skips the fetch (but still schedules the next tick) when
 *   `document.visibilityState === 'hidden'`.  Resumes immediately when the tab
 *   becomes visible again.
 * - **Abort on disable / unmount:** uses `AbortController` to cancel in-flight
 *   requests; clears the timer on cleanup.
 *
 * @example
 * ```ts
 * usePollingLoop({
 *   enabled: myStore.enabled,
 *   intervalMs: 60_000,
 *   fetchFn: fetchMyData,
 *   onData: (d) => myStore.ingest(d),
 *   onError: (msg) => myStore.setError(msg),
 *   setLoading: myStore.setLoading,
 *   label: 'my-layer',
 * });
 * ```
 */
export function usePollingLoop<T>({
  enabled,
  intervalMs,
  fetchFn,
  onData,
  onError,
  setLoading,
  label: _label,
}: PollingLoopOptions<T>): void {
  // --- stable refs for callbacks (updates don't restart the loop) ---
  const onDataRef = useRef(onData);
  const onErrorRef = useRef(onError);
  const setLoadingRef = useRef(setLoading);
  useEffect(() => { onDataRef.current = onData; }, [onData]);
  useEffect(() => { onErrorRef.current = onError; }, [onError]);
  useEffect(() => { setLoadingRef.current = setLoading; }, [setLoading]);

  // Ref that always reflects the latest `enabled` value, used inside async
  // callbacks where the closure over `enabled` would be stale.
  const enabledRef = useRef(enabled);
  useEffect(() => { enabledRef.current = enabled; }, [enabled]);

  const mountedRef = useRef(true);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // --- main polling effect ---
  // Restarts when `enabled`, `intervalMs`, or `fetchFn` changes.
  // A new `fetchFn` reference (e.g. via useCallback when a query param changes)
  // triggers an immediate re-fetch — which is the desired behaviour.
  useEffect(() => {
    if (!enabled) {
      clearTimer();
      abortInFlight();
      return;
    }

    poll();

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

    async function poll() {
      if (!mountedRef.current) return;
      if (inFlightRef.current) return;

      if (document.visibilityState === 'hidden') {
        scheduleNext();
        return;
      }

      inFlightRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;

      setLoadingRef.current?.(true);

      try {
        const data = await fetchFn(controller.signal);
        if (!mountedRef.current) return;
        onDataRef.current(data);
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Fetch error';
        onErrorRef.current?.(msg);
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) {
          scheduleNext();
        }
      }
    }

    function scheduleNext() {
      clearTimer();
      if (!mountedRef.current) return;
      if (!enabledRef.current) return;
      timerRef.current = setTimeout(poll, intervalMs);
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible' && enabledRef.current) {
        clearTimer();
        if (!inFlightRef.current) poll();
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearTimer();
      abortInFlight();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, intervalMs, fetchFn]);
}
