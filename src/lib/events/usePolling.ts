import { useCallback } from 'react';
import { useEventsStore } from '@/store/useEventsStore';
import { fetchAcledEvents, fetchGdacsEvents, fetchGdeltEvents } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';
import { usePlaybackStore } from '@/store/usePlaybackStore';

/** Events are not real-time — poll every 5 minutes. */
const POLL_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Polls /api/events/acled, /api/events/gdacs and /api/events/gdelt every 5
 * minutes when their respective sub-layers are enabled and playback is in live
 * mode.
 *
 * Uses three independent polling loops so ACLED, GDACS and GDELT can be toggled
 * individually without stopping the others. Pauses when the tab is hidden.
 *
 * Gated on `playbackMode === 'live'` (mirroring every other polling hook) so the
 * live store arrays are never overwritten while the user is scrubbing playback;
 * the PlaybackEvents sub-layer owns event rendering during playback. usePollingLoop
 * fires an immediate poll when `enabled` flips back true, so live data restores
 * instantly on return to live mode.
 *
 * Each source has its own error state (_setAcledError / _setGdacsError /
 * _setGdeltError) so a failure on one source never blanks the others' data.
 * Errors from a previous successful fetch are kept as "stale" indicators; only a
 * completely fresh session with no data AND an error shows a hard error in the
 * UI.
 *
 * Mount once at App root (App.tsx).
 */
export function useEventsPolling(): void {
  const eventsEnabled  = useEventsStore((s) => s.eventsEnabled);
  const acledEnabled   = useEventsStore((s) => s.acledEnabled);
  const gdacsEnabled   = useEventsStore((s) => s.gdacsEnabled);
  const gdeltEnabled   = useEventsStore((s) => s.gdeltEnabled);
  const playbackMode   = usePlaybackStore((s) => s.mode);
  const ingestAcled    = useEventsStore((s) => s._ingestAcled);
  const ingestGdacs    = useEventsStore((s) => s._ingestGdacs);
  const ingestGdelt    = useEventsStore((s) => s._ingestGdelt);
  const setAcledError  = useEventsStore((s) => s._setAcledError);
  const setGdacsError  = useEventsStore((s) => s._setGdacsError);
  const setGdeltError  = useEventsStore((s) => s._setGdeltError);
  const setLoading     = useEventsStore((s) => s._setLoading);

  // Stable fetch functions — empty dep arrays guarantee same reference across renders,
  // which prevents usePollingLoop from restarting its effect unnecessarily.
  const fetchAcled = useCallback((signal: AbortSignal) => fetchAcledEvents({}, signal), []);
  const fetchGdacs = useCallback((signal: AbortSignal) => fetchGdacsEvents(signal), []);
  const fetchGdelt = useCallback((signal: AbortSignal) => fetchGdeltEvents({}, signal), []);

  // Stable error callbacks — memoized so the reference never changes between renders,
  // matching the pattern used by other polling hooks (wildfires, quakes, etc.).
  // usePollingLoop already wraps these in refs, but keeping them stable avoids any
  // subtle re-render-triggered restarts and matches the rest of the codebase.
  const onAcledError = useCallback((msg: string) => setAcledError(msg), [setAcledError]);
  const onGdacsError = useCallback((msg: string) => setGdacsError(msg), [setGdacsError]);
  const onGdeltError = useCallback((msg: string) => setGdeltError(msg), [setGdeltError]);

  usePollingLoop({
    enabled: eventsEnabled && acledEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn: fetchAcled,
    onData: ingestAcled,
    onError: onAcledError,
    setLoading,
    label: 'events/acled',
  });

  usePollingLoop({
    enabled: eventsEnabled && gdacsEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn: fetchGdacs,
    onData: ingestGdacs,
    onError: onGdacsError,
    label: 'events/gdacs',
  });

  usePollingLoop({
    enabled: eventsEnabled && gdeltEnabled && playbackMode === 'live',
    intervalMs: POLL_INTERVAL_MS,
    fetchFn: fetchGdelt,
    onData: ingestGdelt,
    onError: onGdeltError,
    label: 'events/gdelt',
  });
}
