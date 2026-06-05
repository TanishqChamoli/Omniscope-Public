import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Cable } from '@/lib/cables/types';

export type CablesLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface CablesState {
  cablesEnabled: boolean;
  cables: Cable[];
  loadingState: CablesLoadingState;
  lastError: string | null;
  selectedCableSlug: string | null;
}

export interface CablesActions {
  setCablesEnabled: (enabled: boolean) => void;
  _ingestCables: (cables: Cable[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
  setSelectedCable: (slug: string | null) => void;
}

export type CablesStore = CablesState & CablesActions;

export const useCablesStore = create<CablesStore>()(
  persist(
    (set) => ({
      cablesEnabled: false,
      cables: [],
      loadingState: 'idle',
      lastError: null,
      selectedCableSlug: null,

      setCablesEnabled: (enabled) =>
        set({
          cablesEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : { cables: [], loadingState: 'idle', lastError: null, selectedCableSlug: null }),
        }),

      _ingestCables: (cables) =>
        set({
          cables,
          loadingState: 'loaded',
          lastError: null,
        }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),

      setSelectedCable: (slug) => set({ selectedCableSlug: slug }),
    }),
    {
      name: 'omniscope-cables-prefs',
      partialize: (state) => ({
        cablesEnabled: state.cablesEnabled,
      }),
    },
  ),
);
