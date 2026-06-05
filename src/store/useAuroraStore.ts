import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AuroraPoint, AuroraResponse } from '@/lib/aurora/types';

export interface AuroraState {
  /** Master toggle. Default OFF. Live-only nowcast (hidden in playback). */
  auroraEnabled: boolean;
  /** Filtered, normalized aurora grid cells. */
  points: AuroraPoint[];
  /** ISO observation instant from the last successful poll, or null. */
  observationTime: string | null;
  /** ISO nowcast-valid instant from the last successful poll, or null. */
  forecastTime: string | null;
  /** Epoch ms of the last successful poll, or null. */
  lastFetchAt: number | null;
  isLoading: boolean;
  lastError: string | null;
  /** Point opacity (0–1). */
  opacity: number;
}

export interface AuroraActions {
  setAuroraEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  _ingestAurora: (resp: AuroraResponse) => void;
  _setError: (msg: string) => void;
  _setLoading: (loading: boolean) => void;
}

export type AuroraStore = AuroraState & AuroraActions;

export const useAuroraStore = create<AuroraStore>()(
  persist(
    (set) => ({
      auroraEnabled: false,
      points: [],
      observationTime: null,
      forecastTime: null,
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      opacity: 0.75,

      setAuroraEnabled: (enabled) =>
        set(
          enabled
            ? { auroraEnabled: true, lastError: null }
            : {
                auroraEnabled: false,
                points: [],
                observationTime: null,
                forecastTime: null,
                lastFetchAt: null,
                lastError: null,
                isLoading: false,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      _ingestAurora: (resp) =>
        set({
          points: resp.points,
          observationTime: resp.observationTime,
          forecastTime: resp.forecastTime,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),
    }),
    {
      name: 'omniscope-aurora-prefs',
      partialize: (state) => ({
        auroraEnabled: state.auroraEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
