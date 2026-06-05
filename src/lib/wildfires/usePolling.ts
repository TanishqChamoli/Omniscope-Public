import { useEffect } from 'react';
import { useWildfiresStore } from '@/store/useWildfiresStore';
import { fetchWildfires, hasFirmsApiKey } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { usePlaybackStore } from '@/store/usePlaybackStore';

const POLL_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

/**
 * Polls NASA FIRMS every hour when `wildfiresEnabled` is true.
 *
 * Pauses when the tab is hidden and resumes on visibility change.
 * Uses AbortController to cancel in-flight requests on cleanup.
 * Overlap guard prevents parallel requests.
 *
 * If `VITE_FIRMS_API_KEY` is absent, polling is suppressed and an error is set.
 *
 * Mount once at the app root (App.tsx).
 */
export function useWildfirePolling(): void {
  const wildfiresEnabled = useWildfiresStore((s) => s.wildfiresEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const ingestWildfires = useWildfiresStore((s) => s._ingestWildfires);
  const setError = useWildfiresStore((s) => s._setError);
  const setLoading = useWildfiresStore((s) => s._setLoading);

  // Surface a human-readable error when the layer is enabled but the key is absent.
  useEffect(() => {
    if (wildfiresEnabled && !hasFirmsApiKey()) {
      setError('VITE_FIRMS_API_KEY not set or empty');
    }
  }, [wildfiresEnabled, setError]);

  usePollingLoop({
    enabled: wildfiresEnabled && hasFirmsApiKey() && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn: fetchWildfires,
    onData: ingestWildfires,
    onError: setError,
    setLoading,
    label: 'wildfires',
  });
}
