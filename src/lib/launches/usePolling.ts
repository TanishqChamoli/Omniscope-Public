import { useCallback } from 'react';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { fetchLaunches } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { usePlaybackStore } from '@/store/usePlaybackStore';

// The backend refreshes its LL2 cache every ~15 min (LL2's free tier is rate
// limited to ~15 req/hr), and `/api/launches` is a pure cache read. Polling
// faster than the cache cadence would only re-serve identical snapshots, so we
// match it at 15 min.
const POLL_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Polls `GET /api/launches` every ~15 minutes while the Launches layer is
 * enabled and playback is in live mode.
 *
 * Pauses when the tab is hidden or the layer is disabled, resumes on visibility,
 * and aborts in-flight requests on cleanup (an overlap guard prevents parallel
 * requests). Errors are fail-safe — the store keeps the last-good launch list.
 *
 * Mount once at the app root (App.tsx).
 */
export function useLaunchesPolling(): void {
  const launchesEnabled = useLaunchesStore((s) => s.launchesEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const ingestLaunches = useLaunchesStore((s) => s._ingestLaunches);
  const setError = useLaunchesStore((s) => s._setError);
  const setLoading = useLaunchesStore((s) => s._setLoading);

  const fetchFn = useCallback((signal: AbortSignal) => fetchLaunches(signal), []);

  usePollingLoop({
    enabled: launchesEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn,
    onData: ingestLaunches,
    onError: setError,
    setLoading,
    label: 'launches',
  });
}
