import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Which live entities feed the traffic-density heatmap.
 * - `'ships'`   → AIS vessels only ({@link useShipsStore}.ships)
 * - `'flights'` → aircraft only ({@link useFlightsStore}.aircraft)
 * - `'both'`    → ships + aircraft combined (default)
 */
export type HeatmapSource = 'ships' | 'flights' | 'both';

/** Ordered options for the source selector segmented control. */
export const HEATMAP_SOURCES: readonly { value: HeatmapSource; label: string }[] = [
  { value: 'ships', label: 'Ships' },
  { value: 'flights', label: 'Flights' },
  { value: 'both', label: 'Both' },
] as const;

const DEFAULT_OPACITY = 0.7;

export interface HeatmapState {
  /**
   * Master toggle. Default OFF — the heatmap is an opt-in aggregate overlay
   * that coexists with (does not replace) the individual marker layers.
   */
  heatmapEnabled: boolean;
  /** Overlay opacity (0–1), multiplied into each cell's density-derived alpha. */
  opacity: number;
  /** Which live entity stores the density grid aggregates. */
  source: HeatmapSource;
}

export interface HeatmapActions {
  setHeatmapEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSource: (source: HeatmapSource) => void;
}

export type HeatmapStore = HeatmapState & HeatmapActions;

export const useHeatmapStore = create<HeatmapStore>()(
  persist(
    (set) => ({
      heatmapEnabled: false,
      opacity: DEFAULT_OPACITY,
      source: 'both',

      setHeatmapEnabled: (enabled) => set({ heatmapEnabled: enabled }),
      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),
      setSource: (source) => set({ source }),
    }),
    {
      name: 'omniscope-heatmap-prefs',
      partialize: (state) => ({
        heatmapEnabled: state.heatmapEnabled,
        opacity: state.opacity,
        source: state.source,
      }),
    },
  ),
);
