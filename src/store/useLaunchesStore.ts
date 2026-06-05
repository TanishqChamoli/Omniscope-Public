import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Launch } from '@/lib/launches/types';

export interface LaunchesState {
  /** Master toggle. Default OFF — a niche, bounded layer (~70 markers). */
  launchesEnabled: boolean;
  /** Normalized launches from the last successful fetch (upcoming-first). */
  launches: Launch[];
  /** Epoch ms of the last successful fetch, or null. */
  lastFetchAt: number | null;
  isLoading: boolean;
  /**
   * Last fetch error message. Held alongside data so the UI can show a subtle
   * "stale" indicator (data present + error) vs a hard error (no data + error).
   */
  lastError: string | null;
  /** Marker opacity (0–1). */
  opacity: number;
  /** Currently selected launch id (drives the inspector), or null. */
  selectedLaunchId: string | null;
}

export interface LaunchesActions {
  setLaunchesEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedLaunch: (id: string | null) => void;
  _ingestLaunches: (launches: Launch[]) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
}

export type LaunchesStore = LaunchesState & LaunchesActions;

export const useLaunchesStore = create<LaunchesStore>()(
  persist(
    (set) => ({
      launchesEnabled: false,
      launches: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      opacity: 1,
      selectedLaunchId: null,

      setLaunchesEnabled: (enabled) =>
        set({
          launchesEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : {
                launches: [],
                lastFetchAt: null,
                lastError: null,
                isLoading: false,
                selectedLaunchId: null,
              }),
        }),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedLaunch: (id) => set({ selectedLaunchId: id }),

      // Fail-safe: only successful fetches overwrite `launches`; errors keep the
      // last-good list (see _setError) so a transient blip never blanks markers.
      _ingestLaunches: (launches) =>
        set({
          launches,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),
    }),
    {
      name: 'omniscope-launches-prefs',
      partialize: (state) => ({
        launchesEnabled: state.launchesEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
