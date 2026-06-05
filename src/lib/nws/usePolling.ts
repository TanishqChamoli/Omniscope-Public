import { useCallback } from 'react';
import { useNwsStore } from '@/store/useNwsStore';
import { fetchNwsAlerts } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { usePlaybackStore } from '@/store/usePlaybackStore';

// NWS active alerts update on the order of minutes; 5 minutes is responsive
// without hammering the free public endpoint.
const POLL_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Polls the NOAA / NWS active-alerts API every 5 minutes when `nwsEnabled`
 * is true and playback is in live mode.
 *
 * Pauses when the tab is hidden or the layer is disabled, and resumes
 * immediately when visible again. Uses an AbortController to cancel
 * in-flight requests on cleanup, with an overlap guard against parallel
 * requests.
 *
 * Mount once at the app root (App.tsx).
 */
export function useNwsPolling(): void {
  const nwsEnabled = useNwsStore((s) => s.nwsEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const ingestAlerts = useNwsStore((s) => s._ingestAlerts);
  const setError = useNwsStore((s) => s._setError);
  const setLoading = useNwsStore((s) => s._setLoading);

  const fetchFn = useCallback((signal: AbortSignal) => fetchNwsAlerts(signal), []);

  usePollingLoop({
    enabled: nwsEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn,
    onData: ingestAlerts,
    onError: setError,
    setLoading,
    label: 'nws-alerts',
  });
}
