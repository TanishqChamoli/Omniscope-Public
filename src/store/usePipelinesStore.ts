import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Pipeline } from '@/lib/pipelines/types';

export type PipelinesLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface PipelinesState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  pipelinesEnabled: boolean;
  /** Normalized pipeline records (empty until first load resolves). */
  pipelines: Pipeline[];
  loadingState: PipelinesLoadingState;
  lastError: string | null;
  /** Polyline opacity (0–1). */
  opacity: number;
  /** Currently selected pipeline id (drives the inspector), or null. */
  selectedPipelineId: string | null;
}

export interface PipelinesActions {
  setPipelinesEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedPipeline: (id: string | null) => void;
  _ingestPipelines: (pipelines: Pipeline[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
}

export type PipelinesStore = PipelinesState & PipelinesActions;

export const usePipelinesStore = create<PipelinesStore>()(
  persist(
    (set) => ({
      pipelinesEnabled: false,
      pipelines: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.85,
      selectedPipelineId: null,

      setPipelinesEnabled: (enabled) =>
        set(
          enabled
            ? { pipelinesEnabled: true, lastError: null }
            : {
                pipelinesEnabled: false,
                pipelines: [],
                loadingState: 'idle',
                lastError: null,
                selectedPipelineId: null,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedPipeline: (id) => set({ selectedPipelineId: id }),

      _ingestPipelines: (pipelines) =>
        set({ pipelines, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),
    }),
    {
      name: 'omniscope-pipelines-prefs',
      // Persist only user preferences — never the (re-derivable) dataset or the
      // transient selection (selection must not survive reloads).
      partialize: (state) => ({
        pipelinesEnabled: state.pipelinesEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
