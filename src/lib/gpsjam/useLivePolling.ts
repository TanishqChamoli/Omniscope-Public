import { useEffect, useRef } from 'react';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { fetchLiveJammingHexes } from './client';

/** Poll cadence. The collector writes a new window every ~5 min; polling every
 *  minute keeps the freshness label and hexes responsive without hammering. */
const POLL_INTERVAL_MS = 60_000;

/** Rolling window length requested from the live endpoint (minutes). */
const LIVE_WINDOW_MINUTES = 15;

/**
 * Polls the live GPS-jamming endpoint (`/api/gpsjam/live`) while the layer is
 * enabled AND the active source is `local`. Fetches once on activation, then
 * refreshes every minute. Pauses when the tab is hidden and resumes on focus.
 *
 * Mounted inside `<GpsJamLayer>` so it lives and dies with the layer — no
 * App-root wiring needed. A no-op whenever the source is `external` (the
 * existing daily GPSJam polling owns that case).
 */
export function useLiveJammingPolling(): void {
  const enabled = useGpsJamStore((s) => s.gpsJamEnabled);
  const source = useGpsJamStore((s) => s.source);
  const ingest = useGpsJamStore((s) => s._ingestLiveHexes);
  const setError = useGpsJamStore((s) => s._setLiveError);
  const setLoading = useGpsJamStore((s) => s._setLiveLoading);

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const inFlightRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const active = enabled && source === 'local';
    if (!active) {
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

      setLoading(true);

      try {
        const { hexes, updatedAt } = await fetchLiveJammingHexes(
          LIVE_WINDOW_MINUTES,
          controller.signal,
        );
        if (!mountedRef.current) return;
        ingest(hexes, updatedAt);
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Unknown live GPS-jamming error';
        setError(msg);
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
      const s = useGpsJamStore.getState();
      if (!s.gpsJamEnabled || s.source !== 'local') return;
      timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
    }

    function handleVisibilityChange() {
      const s = useGpsJamStore.getState();
      if (
        document.visibilityState === 'visible' &&
        s.gpsJamEnabled &&
        s.source === 'local'
      ) {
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
  }, [enabled, source, ingest, setError, setLoading]);
}
