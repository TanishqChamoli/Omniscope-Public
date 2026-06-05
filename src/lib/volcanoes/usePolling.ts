import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { fetchVolcanoes } from './client';
import type { VolcanoFetchResult } from './client';
import { usePollingLoop } from '@/lib/shared/usePollingLoop';

const POLL_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours

/**
 * Polls volcano data sources every 4 hours when `volcanoesEnabled` is true.
 *
 * Pauses when the tab is hidden and resumes immediately on visibility.
 * Uses AbortController for cancellation and overlap guards.
 *
 * Mount once at the app root (App.tsx).
 */
export function useVolcanoPolling(): void {
  const volcanoesEnabled = useVolcanoesStore((s) => s.volcanoesEnabled);
  const ingestVolcanoes = useVolcanoesStore((s) => s._ingestVolcanoes);
  const setError = useVolcanoesStore((s) => s._setError);
  const setLoading = useVolcanoesStore((s) => s._setLoading);

  usePollingLoop<VolcanoFetchResult>({
    enabled: volcanoesEnabled,
    intervalMs: POLL_INTERVAL_MS,
    fetchFn: fetchVolcanoes,
    onData: ({ volcanoes, isFallback, failReasons }) =>
      ingestVolcanoes(volcanoes, isFallback, failReasons),
    onError: setError,
    setLoading,
    label: 'volcanoes',
  });
}
