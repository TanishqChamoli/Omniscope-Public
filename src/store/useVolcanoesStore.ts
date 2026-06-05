import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Volcano, VolcanoFilterMode } from '@/lib/volcanoes/types';

export interface VolcanoesState {
  volcanoesEnabled: boolean;
  volcanoes: Volcano[];
  lastFetchAt: number | null;
  isLoading: boolean;
  lastError: string | null;
  isFallback: boolean;
  failReasons: string[];
  selectedVolcanoId: string | null;
  filterMode: VolcanoFilterMode;
}

export interface VolcanoesActions {
  setVolcanoesEnabled: (enabled: boolean) => void;
  _ingestVolcanoes: (volcanoes: Volcano[], isFallback: boolean, failReasons: string[]) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
  setSelectedVolcano: (id: string | null) => void;
  setFilterMode: (mode: VolcanoFilterMode) => void;
}

export type VolcanoesStore = VolcanoesState & VolcanoesActions;

export const useVolcanoesStore = create<VolcanoesStore>()(
  persist(
    (set) => ({
      volcanoesEnabled: false,
      volcanoes: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      isFallback: false,
      failReasons: [],
      selectedVolcanoId: null,
      filterMode: 'active',

      setVolcanoesEnabled: (enabled) =>
        set({
          volcanoesEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : { volcanoes: [], lastFetchAt: null, lastError: null, isLoading: false, isFallback: false, failReasons: [], selectedVolcanoId: null }),
        }),

      _ingestVolcanoes: (volcanoes, isFallback, failReasons) =>
        set({
          volcanoes,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
          isFallback,
          failReasons,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),

      setSelectedVolcano: (id) => set({ selectedVolcanoId: id }),

      setFilterMode: (mode) => set({ filterMode: mode }),
    }),
    {
      name: 'omniscope-volcanoes-prefs',
      partialize: (state) => ({
        volcanoesEnabled: state.volcanoesEnabled,
        filterMode: state.filterMode,
      }),
    },
  ),
);
