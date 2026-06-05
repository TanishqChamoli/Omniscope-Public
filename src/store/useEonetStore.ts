import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { EonetEvent } from '@/lib/eonet/types';

export interface EonetState {
  eonetEnabled: boolean;
  events: EonetEvent[];
  lastFetchAt: number | null;
  isLoading: boolean;
  lastError: string | null;
  /** Category ids the user has toggled OFF. Empty = show all. */
  hiddenCategories: string[];
  /** Marker/track opacity (0–1). */
  opacity: number;
  /** Currently selected event id (drives the inspector), or null. Not persisted. */
  selectedEventId: string | null;
}

export interface EonetActions {
  setEonetEnabled: (enabled: boolean) => void;
  _ingestEvents: (events: EonetEvent[]) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
  /** Toggle a category's visibility (add/remove from hiddenCategories). */
  toggleCategory: (categoryId: string) => void;
  setOpacity: (opacity: number) => void;
  /** Select an event by id (or `null` to clear) — opens/closes the inspector. */
  setSelectedEventId: (id: string | null) => void;
}

export type EonetStore = EonetState & EonetActions;

export const useEonetStore = create<EonetStore>()(
  persist(
    (set, get) => ({
      eonetEnabled: false,
      events: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      hiddenCategories: [],
      opacity: 1,
      selectedEventId: null,

      setEonetEnabled: (enabled) =>
        set({
          eonetEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : { events: [], lastFetchAt: null, lastError: null, isLoading: false, selectedEventId: null }),
        }),

      _ingestEvents: (events) =>
        set({
          events,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),

      toggleCategory: (categoryId) => {
        const hidden = new Set(get().hiddenCategories);
        if (hidden.has(categoryId)) {
          hidden.delete(categoryId);
        } else {
          hidden.add(categoryId);
        }
        set({ hiddenCategories: [...hidden] });
      },

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedEventId: (id) => set({ selectedEventId: id }),
    }),
    {
      name: 'omniscope-eonet-prefs',
      partialize: (state) => ({
        eonetEnabled: state.eonetEnabled,
        hiddenCategories: state.hiddenCategories,
        opacity: state.opacity,
      }),
    },
  ),
);
