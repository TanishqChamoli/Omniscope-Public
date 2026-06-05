import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Facility } from '@/lib/peeringdb/types';

export type PeeringDbLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface PeeringDbState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  peeringDbEnabled: boolean;
  /** Normalized facilities (empty until the first fetch resolves). */
  facilities: Facility[];
  loadingState: PeeringDbLoadingState;
  lastError: string | null;
  /** Marker opacity (0–1). */
  opacity: number;
  /** Id of the selected facility (drives the inspector). Not persisted. */
  selectedFacilityId: string | null;
}

export interface PeeringDbActions {
  setPeeringDbEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedFacilityId: (id: string | null) => void;
  _ingestFacilities: (facilities: Facility[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
}

export type PeeringDbStore = PeeringDbState & PeeringDbActions;

export const usePeeringDbStore = create<PeeringDbStore>()(
  persist(
    (set) => ({
      peeringDbEnabled: false,
      facilities: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.9,
      selectedFacilityId: null,

      setPeeringDbEnabled: (enabled) =>
        set(
          enabled
            ? { peeringDbEnabled: true, lastError: null }
            : {
                peeringDbEnabled: false,
                lastError: null,
                loadingState: 'idle',
                facilities: [],
                selectedFacilityId: null,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedFacilityId: (id) => set({ selectedFacilityId: id }),

      _ingestFacilities: (facilities) =>
        set({ facilities, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),
    }),
    {
      name: 'omniscope-peeringdb-prefs',
      // Persist only user preferences — never the fetched dataset or transient
      // selection / loading state.
      partialize: (state) => ({
        peeringDbEnabled: state.peeringDbEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
