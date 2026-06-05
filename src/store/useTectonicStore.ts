import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TectonicBoundary } from '@/lib/tectonic/types';

export type TectonicLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface TectonicState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  tectonicEnabled: boolean;
  /** Normalized boundary segments (empty until first fetch resolves). */
  boundaries: TectonicBoundary[];
  loadingState: TectonicLoadingState;
  lastError: string | null;
  /** Polyline opacity (0–1). */
  opacity: number;
}

export interface TectonicActions {
  setTectonicEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  _ingestBoundaries: (boundaries: TectonicBoundary[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
}

export type TectonicStore = TectonicState & TectonicActions;

export const useTectonicStore = create<TectonicStore>()(
  persist(
    (set) => ({
      tectonicEnabled: false,
      boundaries: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.85,

      setTectonicEnabled: (enabled) =>
        set(
          enabled
            ? { tectonicEnabled: true, lastError: null }
            : { tectonicEnabled: false, lastError: null },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      _ingestBoundaries: (boundaries) =>
        set({ boundaries, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),
    }),
    {
      name: 'omniscope-tectonic-prefs',
      partialize: (state) => ({
        tectonicEnabled: state.tectonicEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
