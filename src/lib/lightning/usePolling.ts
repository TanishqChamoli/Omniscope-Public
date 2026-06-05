import { useEffect, useRef } from 'react';
import { useLightningStore } from '@/store/useLightningStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { fetchRecentStrikes } from './client';
import { advanceSince } from './types';

/**
 * Poll cadence. Lightning is streamed via a `since` cursor (each poll fetches
 * only strikes newer than the last), so a tight 6 s interval keeps flashes
 * arriving close to real time while staying a polite single reader of the
 * shared server-side relay buffer.
 */
const POLL_INTERVAL_MS = 6_000;

/**
 * Streams recent lightning strikes from `GET /api/lightning/recent` while the
 * Lightning layer is enabled AND playback is in live mode.
 *
 * Maintains a `since` cursor (held in a ref so advancing it never restarts the
 * loop): the first poll omits `since` to take the whole retention window and
 * establish the cursor, then each subsequent poll advances it to the newest
 * strike `ts` received so only NEW strikes arrive (see {@link advanceSince}).
 *
 * Pauses when the tab is hidden, aborts in-flight requests on cleanup, and skips
 * entirely in playback mode (lightning is live-only). On disable / entering
 * playback it resets the cursor and clears live flashes so re-enabling starts
 * fresh. Errors are fail-safe — the cursor and any fading flashes are preserved.
 *
 * Mount once at the app root (App.tsx).
 */
export function useLightningPolling(): void {
  const enabled = useLightningStore((s) => s.lightningEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);

  const sinceRef = useRef<number | null>(null);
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
    const active = enabled && playbackMode === 'live';

    if (!active) {
      clearTimer();
      abortInFlight();
      // Reset the cursor + clear flashes so a later re-enable (or return to live)
      // starts from a clean whole-window poll rather than a stale cursor.
      sinceRef.current = null;
      useLightningStore.getState()._clearFlashes();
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

      useLightningStore.getState()._setLoading(true);

      try {
        const resp = await fetchRecentStrikes(sinceRef.current, controller.signal);
        if (!mountedRef.current) return;
        useLightningStore.getState()._ingest(resp);
        sinceRef.current = advanceSince(sinceRef.current, resp.strikes);
      } catch (err: unknown) {
        if (!mountedRef.current) return;
        if (controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Unknown lightning error';
        useLightningStore.getState()._setError(msg);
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
      const s = useLightningStore.getState();
      if (!s.lightningEnabled || usePlaybackStore.getState().mode !== 'live') return;
      timerRef.current = setTimeout(poll, POLL_INTERVAL_MS);
    }

    function handleVisibilityChange() {
      if (
        document.visibilityState === 'visible' &&
        useLightningStore.getState().lightningEnabled &&
        usePlaybackStore.getState().mode === 'live'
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
  }, [enabled, playbackMode]);
}
