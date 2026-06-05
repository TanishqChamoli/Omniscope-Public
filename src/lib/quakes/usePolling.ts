import { useCallback } from 'react';
import { useQuakesStore } from '@/store/useQuakesStore';
import { fetchQuakes } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { usePlaybackStore } from '@/store/usePlaybackStore';

const POLL_INTERVAL_MS = 60_000;

/**
 * Polls the USGS earthquake API every 60 seconds when `quakesEnabled` is true.
 *
 * Pauses when:
 * - The tab is hidden (document.visibilityState === 'hidden')
 * - The layer is disabled
 *
 * Resumes immediately when the tab becomes visible again.
 * Uses an AbortController to cancel in-flight requests on cleanup.
 * Overlap guard prevents parallel requests.
 *
 * When `windowMode` changes, the loop restarts and a fresh fetch fires
 * immediately with the new time window.
 *
 * Mount once at the app root (App.tsx).
 */
export function useQuakePolling(): void {
  const quakesEnabled = useQuakesStore((s) => s.quakesEnabled);
  const windowMode = useQuakesStore((s) => s.windowMode);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const ingestQuakes = useQuakesStore((s) => s._ingestQuakes);
  const setError = useQuakesStore((s) => s._setError);
  const setLoading = useQuakesStore((s) => s._setLoading);

  // Memoised so the fetchFn reference only changes when windowMode changes,
  // which signals usePollingLoop to restart and re-fetch immediately.
  const fetchFn = useCallback(
    (signal: AbortSignal) => fetchQuakes(windowMode, signal),
    [windowMode],
  );

  usePollingLoop({
    enabled: quakesEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn,
    onData: ingestQuakes,
    onError: setError,
    setLoading,
    label: 'quakes',
  });
}
