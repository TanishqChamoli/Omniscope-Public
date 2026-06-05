import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PowerPlant } from '@/lib/power-plants/types';

export type PowerPlantsLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface PowerPlantsState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  powerPlantsEnabled: boolean;
  /** Normalized plants (empty until the first fetch resolves). */
  plants: PowerPlant[];
  loadingState: PowerPlantsLoadingState;
  lastError: string | null;
  /** Marker opacity (0–1). */
  opacity: number;
  /** Id of the selected plant (drives the inspector). Not persisted. */
  selectedPlantId: string | null;
}

export interface PowerPlantsActions {
  setPowerPlantsEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedPlantId: (id: string | null) => void;
  _ingestPlants: (plants: PowerPlant[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
}

export type PowerPlantsStore = PowerPlantsState & PowerPlantsActions;

export const usePowerPlantsStore = create<PowerPlantsStore>()(
  persist(
    (set) => ({
      powerPlantsEnabled: false,
      plants: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.9,
      selectedPlantId: null,

      setPowerPlantsEnabled: (enabled) =>
        set(
          enabled
            ? { powerPlantsEnabled: true, lastError: null }
            : {
                powerPlantsEnabled: false,
                lastError: null,
                loadingState: 'idle',
                plants: [],
                selectedPlantId: null,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedPlantId: (id) => set({ selectedPlantId: id }),

      _ingestPlants: (plants) => set({ plants, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),
    }),
    {
      name: 'omniscope-power-plants-prefs',
      // Persist only user preferences — never the fetched dataset or transient
      // selection / loading state.
      partialize: (state) => ({
        powerPlantsEnabled: state.powerPlantsEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
