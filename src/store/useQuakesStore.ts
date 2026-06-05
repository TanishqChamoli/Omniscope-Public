import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Earthquake } from '@/lib/quakes/types';

export interface QuakesState {
  quakesEnabled: boolean;
  quakes: Earthquake[];
  lastFetchAt: number | null;
  isLoading: boolean;
  lastError: string | null;
  selectedQuakeId: string | null;
  windowMode: 'hour' | 'day';
  minMagnitude: number;
}

export interface QuakesActions {
  setQuakesEnabled: (enabled: boolean) => void;
  _ingestQuakes: (quakes: Earthquake[]) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
  setSelectedQuake: (id: string | null) => void;
  setWindowMode: (mode: 'hour' | 'day') => void;
  setMinMagnitude: (mag: number) => void;
}

export type QuakesStore = QuakesState & QuakesActions;

export const useQuakesStore = create<QuakesStore>()(
  persist(
    (set) => ({
      quakesEnabled: false,
      quakes: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      selectedQuakeId: null,
      windowMode: 'day',
      minMagnitude: 0,

      setQuakesEnabled: (enabled) =>
        set({
          quakesEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : { quakes: [], lastFetchAt: null, lastError: null, isLoading: false, selectedQuakeId: null }),
        }),

      _ingestQuakes: (quakes) =>
        set({
          quakes,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),

      setSelectedQuake: (id) => set({ selectedQuakeId: id }),

      setWindowMode: (mode) => set({ windowMode: mode }),

      setMinMagnitude: (mag) => set({ minMagnitude: mag }),
    }),
    {
      name: 'omniscope-quakes-prefs',
      partialize: (state) => ({
        quakesEnabled: state.quakesEnabled,
        windowMode: state.windowMode,
        minMagnitude: state.minMagnitude,
      }),
    },
  ),
);
