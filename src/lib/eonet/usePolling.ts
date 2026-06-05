import { useCallback } from 'react';
import { useEonetStore } from '@/store/useEonetStore';
import { fetchEonetEvents } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { usePlaybackStore } from '@/store/usePlaybackStore';

// EONET events update slowly (storm tracks, wildfires); 10 minutes is ample.
const POLL_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Polls the NASA EONET API every 10 minutes when `eonetEnabled` is true
 * and playback is in live mode.
 *
 * Pauses when the tab is hidden or the layer is disabled, and resumes
 * immediately when visible again. Uses an AbortController to cancel
 * in-flight requests on cleanup, with an overlap guard against parallel
 * requests.
 *
 * Mount once at the app root (App.tsx).
 */
export function useEonetPolling(): void {
  const eonetEnabled = useEonetStore((s) => s.eonetEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const ingestEvents = useEonetStore((s) => s._ingestEvents);
  const setError = useEonetStore((s) => s._setError);
  const setLoading = useEonetStore((s) => s._setLoading);

  const fetchFn = useCallback((signal: AbortSignal) => fetchEonetEvents(signal), []);

  usePollingLoop({
    enabled: eonetEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn,
    onData: ingestEvents,
    onError: setError,
    setLoading,
    label: 'eonet',
  });
}
