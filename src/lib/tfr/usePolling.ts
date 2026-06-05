import { useCallback } from 'react';
import { useTfrStore } from '@/store/useTfrStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { fetchActiveTfrs } from './client';

/** TFRs change slowly (FAA list polled ~15 min upstream) — poll every 5 minutes. */
const POLL_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Polls `GET /api/tfr/active` every 5 minutes while the TFR layer is enabled and
 * playback is in LIVE mode, writing the active set into {@link useTfrStore}.
 *
 * Gated on `playbackMode === 'live'` (mirroring every other polling hook) so the
 * live store array is never overwritten while the user is scrubbing playback —
 * during playback the {@link TfrLayer} itself owns the data by fetching
 * `/api/tfr/window` for the scrubbed instant. usePollingLoop fires an immediate
 * poll when `enabled` flips back true, so live data restores instantly on return
 * to live mode. Pauses when the tab is hidden.
 *
 * Mount once at App root (App.tsx).
 */
export function useTfrPolling(): void {
  const tfrEnabled = useTfrStore((s) => s.tfrEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const ingest = useTfrStore((s) => s._ingestTfrs);
  const setError = useTfrStore((s) => s._setError);
  const setLoading = useTfrStore((s) => s._setLoading);

  const fetchFn = useCallback((signal: AbortSignal) => fetchActiveTfrs(signal), []);
  const onError = useCallback((msg: string) => setError(msg), [setError]);

  usePollingLoop({
    enabled: tfrEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn,
    onData: ingest,
    onError,
    setLoading,
    label: 'tfr/active',
  });
}
