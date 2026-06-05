import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Storm } from '@/lib/cyclones/types';

export interface CyclonesState {
  /** Master toggle. Default OFF — a niche, bounded layer (often zero storms). */
  cyclonesEnabled: boolean;
  /** Normalized active storms from the last successful fetch (possibly empty). */
  storms: Storm[];
  /** Epoch ms of the last successful fetch, or null. */
  lastFetchAt: number | null;
  isLoading: boolean;
  /**
   * Last fetch error message. Held alongside data so the UI can show a subtle
   * "stale" indicator (data present + error) vs a hard error (no data + error).
   */
  lastError: string | null;
  /** Marker / cone / track opacity (0–1). */
  opacity: number;
  /** Currently selected storm id (drives the inspector), or null. */
  selectedStormId: string | null;
}

export interface CyclonesActions {
  setCyclonesEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedStorm: (id: string | null) => void;
  _ingestStorms: (storms: Storm[]) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
}

export type CyclonesStore = CyclonesState & CyclonesActions;

export const useCyclonesStore = create<CyclonesStore>()(
  persist(
    (set) => ({
      cyclonesEnabled: false,
      storms: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      opacity: 1,
      selectedStormId: null,

      setCyclonesEnabled: (enabled) =>
        set({
          cyclonesEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : {
                storms: [],
                lastFetchAt: null,
                lastError: null,
                isLoading: false,
                selectedStormId: null,
              }),
        }),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedStorm: (id) => set({ selectedStormId: id }),

      // Fail-safe: only successful fetches overwrite `storms`; errors keep the
      // last-good list (see _setError) so a transient blip never blanks markers.
      // An empty array from a successful fetch (off-season) is authoritative and
      // clears the markers cleanly.
      _ingestStorms: (storms) =>
        set({
          storms,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),
    }),
    {
      name: 'omniscope-cyclones-prefs',
      partialize: (state) => ({
        cyclonesEnabled: state.cyclonesEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
