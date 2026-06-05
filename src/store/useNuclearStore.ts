import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PowerPlant } from '@/lib/power-plants/types';

export type NuclearLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

/**
 * Nuclear Facilities layer store. Consumes the SAME WRI dataset as the Power
 * Plants layer (one IndexedDB-cached fetch), filtered client-side to
 * `primary_fuel === 'Nuclear'` (~200 plants), so it carries its own toggle,
 * opacity and selection independent of the parent Power Plants layer.
 */
export interface NuclearState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  nuclearEnabled: boolean;
  /** Nuclear-only plants (empty until the first fetch resolves). */
  plants: PowerPlant[];
  loadingState: NuclearLoadingState;
  lastError: string | null;
  /** Marker opacity (0–1). */
  opacity: number;
  /** Id of the selected facility (drives the inspector). Not persisted. */
  selectedNuclearId: string | null;
}

export interface NuclearActions {
  setNuclearEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedNuclearId: (id: string | null) => void;
  _ingestPlants: (plants: PowerPlant[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
}

export type NuclearStore = NuclearState & NuclearActions;

export const useNuclearStore = create<NuclearStore>()(
  persist(
    (set) => ({
      nuclearEnabled: false,
      plants: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.9,
      selectedNuclearId: null,

      setNuclearEnabled: (enabled) =>
        set(
          enabled
            ? { nuclearEnabled: true, lastError: null }
            : {
                nuclearEnabled: false,
                lastError: null,
                loadingState: 'idle',
                plants: [],
                selectedNuclearId: null,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedNuclearId: (id) => set({ selectedNuclearId: id }),

      _ingestPlants: (plants) => set({ plants, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),
    }),
    {
      name: 'omniscope-nuclear-prefs',
      // Persist only user preferences — never the fetched dataset or transient
      // selection / loading state.
      partialize: (state) => ({
        nuclearEnabled: state.nuclearEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
