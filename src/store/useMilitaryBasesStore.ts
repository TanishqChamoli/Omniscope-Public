import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { MilitaryBase } from '@/lib/military-bases/types';

/**
 * `'unavailable'` is the soft no-data state: the proxy returned an empty list
 * (Overpass still warming up / throttled) or a fetch failed. The layer degrades
 * gracefully in this state — it never surfaces a hard "Error loading bases".
 * `'error'` is retained in the union for compatibility with the layer control
 * but is no longer produced by any action.
 */
export type MilitaryBasesLoadingState = 'idle' | 'loading' | 'loaded' | 'unavailable' | 'error';

export interface MilitaryBasesState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  militaryBasesEnabled: boolean;
  /** Normalized military bases (empty until the first fetch resolves). */
  bases: MilitaryBase[];
  loadingState: MilitaryBasesLoadingState;
  /**
   * Retained only so the control's `lastError` status guard keeps compiling.
   * Fetch failures and empty responses now degrade to the soft `'unavailable'`
   * state rather than a hard error, so this is never set to a user-facing
   * error string.
   */
  lastError: string | null;
  /** Marker opacity (0–1). */
  opacity: number;
  /** Id of the selected base (drives the inspector). Not persisted. */
  selectedBaseId: string | null;
}

export interface MilitaryBasesActions {
  setMilitaryBasesEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  setSelectedBaseId: (id: string | null) => void;
  _ingestBases: (bases: MilitaryBase[]) => void;
  _setLoading: () => void;
  /**
   * Mark the dataset as unavailable (a fetch failure) WITHOUT surfacing a hard
   * error. Keeps any previously-loaded bases so a transient blip never blanks
   * the layer. The control renders no status line in this state — a soft,
   * non-alarming "no data" rather than "Error loading bases".
   */
  _setUnavailable: () => void;
}

export type MilitaryBasesStore = MilitaryBasesState & MilitaryBasesActions;

export const useMilitaryBasesStore = create<MilitaryBasesStore>()(
  persist(
    (set) => ({
      militaryBasesEnabled: false,
      bases: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.9,
      selectedBaseId: null,

      setMilitaryBasesEnabled: (enabled) =>
        set(
          enabled
            ? { militaryBasesEnabled: true, lastError: null }
            : {
                militaryBasesEnabled: false,
                lastError: null,
                loadingState: 'idle',
                bases: [],
                selectedBaseId: null,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setSelectedBaseId: (id) => set({ selectedBaseId: id }),

      _ingestBases: (bases) =>
        set({
          bases,
          // An empty result means the proxy cache is still warming up (Overpass
          // is frequently throttled from datacenter IPs) — treat it as the soft
          // `'unavailable'` state, not a successful "loaded" layer, so the
          // control degrades gracefully instead of implying data is present.
          loadingState: bases.length > 0 ? 'loaded' : 'unavailable',
          lastError: null,
        }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setUnavailable: () => set({ loadingState: 'unavailable', lastError: null }),
    }),
    {
      name: 'omniscope-military-bases-prefs',
      // Persist only user preferences — never the fetched dataset or transient
      // selection / loading state.
      partialize: (state) => ({
        militaryBasesEnabled: state.militaryBasesEnabled,
        opacity: state.opacity,
      }),
    },
  ),
);
