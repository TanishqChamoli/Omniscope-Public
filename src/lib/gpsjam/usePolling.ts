import { useGpsJamStore } from '@/store/useGpsJamStore';
import { fetchGpsJamHexes } from './client';
import type { GpsJamHex } from './types';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';

const POLL_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Polls GPSJam data when the layer is enabled.
 * Fetches once on enable, then refreshes every 6 hours.
 * Pauses when tab is hidden; resumes on visibility change.
 *
 * Mount once at the app root (App.tsx).
 */
export function useGpsJamPolling(): void {
  const enabled = useGpsJamStore((s) => s.gpsJamEnabled);
  const ingestHexes = useGpsJamStore((s) => s._ingestHexes);
  const setError = useGpsJamStore((s) => s._setError);
  const setLoading = useGpsJamStore((s) => s._setLoading);

  usePollingLoop<{ hexes: GpsJamHex[]; date: string }>({
    enabled,
    intervalMs: POLL_INTERVAL_MS,
    fetchFn: fetchGpsJamHexes,
    onData: ({ hexes, date }) => ingestHexes(hexes, date),
    onError: setError,
    setLoading,
    label: 'gpsjam',
  });
}
