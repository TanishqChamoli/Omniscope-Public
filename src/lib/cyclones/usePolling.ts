import { useCallback } from 'react';
import { useCyclonesStore } from '@/store/useCyclonesStore';
import { fetchCyclones } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { usePlaybackStore } from '@/store/usePlaybackStore';

// The backend refreshes its NHC cache every ~15 min (NHC issues advisories on a
// ~6-hour cycle), and `/api/cyclones` is a pure cache read. We poll a touch
// faster than the cache cadence so a just-warmed snapshot surfaces promptly,
// while staying far below any cost concern (the route is in-memory).
const POLL_INTERVAL_MS = 12 * 60 * 1000;

/**
 * Polls `GET /api/cyclones` every ~12 minutes while the Cyclones layer is
 * enabled and playback is in live mode.
 *
 * Pauses when the tab is hidden or the layer is disabled, resumes on visibility,
 * and aborts in-flight requests on cleanup (an overlap guard prevents parallel
 * requests). Errors are fail-safe — the store keeps the last-good storm list.
 *
 * Mount once at the app root (App.tsx).
 */
export function useCyclonesPolling(): void {
  const cyclonesEnabled = useCyclonesStore((s) => s.cyclonesEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const ingestStorms = useCyclonesStore((s) => s._ingestStorms);
  const setError = useCyclonesStore((s) => s._setError);
  const setLoading = useCyclonesStore((s) => s._setLoading);

  const fetchFn = useCallback((signal: AbortSignal) => fetchCyclones(signal), []);

  usePollingLoop({
    enabled: cyclonesEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn,
    onData: ingestStorms,
    onError: setError,
    setLoading,
    label: 'cyclones',
  });
}
