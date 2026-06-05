import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { NoFlyZone } from '@/lib/nofly/types';
import { loadStaticZones, fetchTfrs } from '@/lib/nofly/client';

export interface NoFlyState {
  enabled: boolean;
  zones: NoFlyZone[];
  staticZones: NoFlyZone[];
  tfrZones: NoFlyZone[];
  isLoading: boolean;
  lastError: string | null;
  lastFetchAt: number | null;
  selectedZoneId: string | null;
}

export interface NoFlyActions {
  setEnabled: (enabled: boolean) => void;
  setSelectedZone: (id: string | null) => void;
  refreshTfrs: (signal?: AbortSignal) => Promise<void>;
}

export type NoFlyStore = NoFlyState & NoFlyActions;

const staticZones = loadStaticZones();

export const useNoFlyStore = create<NoFlyStore>()(
  persist(
    (set, get) => ({
      enabled: false,
      zones: staticZones,
      staticZones,
      tfrZones: [],
      isLoading: false,
      lastError: null,
      lastFetchAt: null,
      selectedZoneId: null,

      setEnabled: (enabled) => {
        if (enabled) {
          set({ enabled, lastError: null });
        } else {
          set({
            enabled,
            tfrZones: [],
            zones: staticZones,
            lastError: null,
            isLoading: false,
            selectedZoneId: null,
          });
        }
      },

      setSelectedZone: (id) => set({ selectedZoneId: id }),

      refreshTfrs: async (signal) => {
        set({ isLoading: true, lastError: null });
        try {
          const tfrs = await fetchTfrs(signal);
          const merged = [...staticZones, ...tfrs];
          set({
            tfrZones: tfrs,
            zones: merged,
            lastFetchAt: Date.now(),
            isLoading: false,
          });
        } catch (err) {
          if ((err as Error).name === 'AbortError') return;
          const msg = err instanceof Error ? err.message : 'Unknown error';
          set({ lastError: msg, isLoading: false });
          // Keep existing zones even on error
          const { tfrZones } = get();
          set({ zones: [...staticZones, ...tfrZones] });
        }
      },
    }),
    {
      name: 'omniscope-nofly-prefs',
      partialize: (state) => ({
        enabled: state.enabled,
      }),
    },
  ),
);
