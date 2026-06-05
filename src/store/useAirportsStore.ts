import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  AIRPORT_DEFAULT_ENABLED_CATEGORIES,
  type Airport,
  type AirportCategory,
} from '@/lib/airports/types';

export type AirportsLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface AirportsState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  airportsEnabled: boolean;
  /** Normalized airfields (empty until the first fetch resolves). */
  airports: Airport[];
  loadingState: AirportsLoadingState;
  lastError: string | null;
  /** Marker opacity (0–1). */
  opacity: number;
  /**
   * Categories currently enabled in the sub-filter. Only airfields whose
   * {@link airportCategory} bucket is in this set are rendered — the filter is
   * applied in the layer BEFORE the LOD/viewport cap, so the cap surfaces the
   * enabled categories first. Defaults to the major hubs
   * ({@link AIRPORT_DEFAULT_ENABLED_CATEGORIES}: Large + Medium) so the dense
   * ~80k long tail stays opt-in; persisted across sessions (serialised as an
   * array, rehydrated to a Set in `merge`).
   */
  enabledCategories: Set<AirportCategory>;
  /** Id of the selected airfield (drives the inspector). Not persisted. */
  selectedAirportId: string | null;
  /**
   * Number of markers currently rendered (post category-filter + viewport-cull +
   * cap), written by the layer on each camera-settle recompute. NOT the dataset
   * size ({@link airports}.length) — that is the global total.
   */
  visibleCount: number;
}

export interface AirportsActions {
  setAirportsEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  /** Enable/disable a single category in the render sub-filter. */
  setCategoryEnabled: (category: AirportCategory, enabled: boolean) => void;
  setSelectedAirportId: (id: string | null) => void;
  /** Record how many markers are currently rendered (post-cap). */
  setVisibleCount: (count: number) => void;
  _ingestAirports: (airports: Airport[]) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
}

export type AirportsStore = AirportsState & AirportsActions;

export const useAirportsStore = create<AirportsStore>()(
  persist(
    (set) => ({
      airportsEnabled: false,
      airports: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.9,
      enabledCategories: new Set<AirportCategory>(AIRPORT_DEFAULT_ENABLED_CATEGORIES),
      selectedAirportId: null,
      visibleCount: 0,

      setAirportsEnabled: (enabled) =>
        set(
          enabled
            ? { airportsEnabled: true, lastError: null }
            : {
                airportsEnabled: false,
                lastError: null,
                loadingState: 'idle',
                airports: [],
                selectedAirportId: null,
                visibleCount: 0,
              },
        ),

      setOpacity: (opacity) => set({ opacity: Math.max(0, Math.min(1, opacity)) }),

      setCategoryEnabled: (category, enabled) =>
        set((state) => {
          const next = new Set(state.enabledCategories);
          if (enabled) next.add(category);
          else next.delete(category);
          return { enabledCategories: next };
        }),

      setSelectedAirportId: (id) => set({ selectedAirportId: id }),

      setVisibleCount: (count) => set({ visibleCount: count }),

      _ingestAirports: (airports) =>
        set({ airports, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),
    }),
    {
      name: 'omniscope-airports-prefs',
      // Persist user preferences only — runtime data (airports, loadingState,
      // lastError, selectedAirportId, visibleCount) is re-derived/re-fetched
      // each session. enabledCategories is a Set, so it is serialised as a
      // string[] here and rehydrated back to a Set in merge() (Sets are not
      // JSON-serialisable).
      partialize: (state) => ({
        airportsEnabled: state.airportsEnabled,
        opacity: state.opacity,
        enabledCategories: Array.from(state.enabledCategories),
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AirportsState> & {
          enabledCategories?: AirportCategory[];
        };
        return {
          ...current,
          ...p,
          // Rebuild the Set from the persisted array (falling back to the
          // defaults on a first run / corrupt value).
          enabledCategories: new Set<AirportCategory>(
            p.enabledCategories ?? AIRPORT_DEFAULT_ENABLED_CATEGORIES,
          ),
        };
      },
    },
  ),
);
