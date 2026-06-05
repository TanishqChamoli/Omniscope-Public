import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { type GibsLayerId, DEFAULT_GIBS_LAYER } from '@/lib/gibs/types';

export interface GibsState {
  /** Master toggle. Default OFF. Static imagery (renders in live + playback). */
  gibsEnabled: boolean;
  /** Which GIBS product is currently overlaid. */
  selectedLayer: GibsLayerId;
  /** Overlay opacity (0–1), applied to the imagery layer's alpha. */
  opacity: number;
}

export interface GibsActions {
  setGibsEnabled: (enabled: boolean) => void;
  setSelectedLayer: (id: GibsLayerId) => void;
  setOpacity: (opacity: number) => void;
}

export type GibsStore = GibsState & GibsActions;

export const useGibsStore = create<GibsStore>()(
  persist(
    (set) => ({
      gibsEnabled: false,
      selectedLayer: DEFAULT_GIBS_LAYER,
      opacity: 0.8,

      setGibsEnabled: (enabled) => set({ gibsEnabled: enabled }),
      setSelectedLayer: (id) => set({ selectedLayer: id }),
      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),
    }),
    {
      name: 'omniscope-gibs-prefs',
      partialize: (state) => ({
        gibsEnabled: state.gibsEnabled,
        selectedLayer: state.selectedLayer,
        opacity: state.opacity,
      }),
    },
  ),
);
