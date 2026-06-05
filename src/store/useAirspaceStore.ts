import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import {
  AIRSPACE_DEFAULT_ENABLED_CATEGORIES,
  type Airspace,
  type AirspaceCategory,
} from '@/lib/airspace/types';

export type AirspaceLoadingState = 'idle' | 'loading' | 'loaded' | 'error';

export interface AirspaceState {
  /** Master toggle. Default OFF. Static dataset (renders in live + playback). */
  airspaceEnabled: boolean;
  /** Normalized airspaces (empty until first fetch resolves / when key unset). */
  airspaces: Airspace[];
  loadingState: AirspaceLoadingState;
  lastError: string | null;
  /** Epoch ms of the proxy's last successful upstream fetch, or null. */
  fetchedAt: number | null;
  /** Polygon fill opacity (0–1). */
  opacity: number;
  /**
   * Categories currently enabled in the sub-filter. Only airspaces whose
   * {@link classifyAirspace} bucket is in this set are rendered — the filter is
   * applied in `selectVisibleAirspaces` BEFORE the render cap, so the cap
   * surfaces the relevant categories first. Defaults to the operationally
   * significant buckets ({@link AIRSPACE_DEFAULT_ENABLED_CATEGORIES}); persisted
   * across sessions (serialised as an array, rehydrated to a Set in `merge`).
   */
  enabledCategories: Set<AirspaceCategory>;
  /** Currently-selected airspace id (drives the inspector), or null. */
  selectedId: string | null;
  /**
   * Number of airspace polygons currently rendered (post viewport-cull + cap),
   * written by the layer on each camera-settle recompute. NOT the dataset size
   * ({@link airspaces}.length) — that is the global total.
   */
  visibleCount: number;
  /**
   * True when the view is zoomed out far enough that the layer deliberately
   * renders nothing (the whole global set would exhaust memory). Drives the
   * "zoom in to see airspace" hint. Distinct from "zoomed in but no airspace in
   * this area" (where this is false and {@link visibleCount} is 0).
   */
  zoomedOut: boolean;
}

export interface AirspaceActions {
  setAirspaceEnabled: (enabled: boolean) => void;
  setOpacity: (opacity: number) => void;
  /** Enable/disable a single category in the render sub-filter. */
  setCategoryEnabled: (category: AirspaceCategory, enabled: boolean) => void;
  setSelectedId: (id: string | null) => void;
  _ingestAirspaces: (airspaces: Airspace[], fetchedAt: number | null) => void;
  _setLoading: () => void;
  _setError: (msg: string) => void;
  /** Record how many polygons are rendered + whether the view is zoomed out. */
  _setVisible: (count: number, zoomedOut: boolean) => void;
}

export type AirspaceStore = AirspaceState & AirspaceActions;

export const useAirspaceStore = create<AirspaceStore>()(
  persist(
    (set) => ({
      airspaceEnabled: false,
      airspaces: [],
      loadingState: 'idle',
      lastError: null,
      fetchedAt: null,
      opacity: 0.35,
      enabledCategories: new Set<AirspaceCategory>(AIRSPACE_DEFAULT_ENABLED_CATEGORIES),
      selectedId: null,
      visibleCount: 0,
      zoomedOut: false,

      setAirspaceEnabled: (enabled) =>
        set(
          enabled
            ? { airspaceEnabled: true, lastError: null }
            : {
                airspaceEnabled: false,
                lastError: null,
                selectedId: null,
                visibleCount: 0,
                zoomedOut: false,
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

      setSelectedId: (id) => set({ selectedId: id }),

      _ingestAirspaces: (airspaces, fetchedAt) =>
        set({ airspaces, fetchedAt, loadingState: 'loaded', lastError: null }),

      _setLoading: () => set({ loadingState: 'loading', lastError: null }),

      _setError: (msg) => set({ loadingState: 'error', lastError: msg }),

      _setVisible: (count, zoomedOut) => set({ visibleCount: count, zoomedOut }),
    }),
    {
      name: 'omniscope-airspace-prefs',
      // Persist user preferences only — runtime data (airspaces, loadingState,
      // lastError, fetchedAt, selectedId) is re-derived/re-fetched each session.
      // enabledCategories is a Set, so it is serialised as a string[] here and
      // rehydrated back to a Set in merge() (Sets are not JSON-serialisable).
      partialize: (state) => ({
        airspaceEnabled: state.airspaceEnabled,
        opacity: state.opacity,
        enabledCategories: Array.from(state.enabledCategories),
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AirspaceState> & {
          enabledCategories?: AirspaceCategory[];
        };
        return {
          ...current,
          ...p,
          // Rebuild the Set from the persisted array (falling back to the
          // defaults on a first run / corrupt value).
          enabledCategories: new Set<AirspaceCategory>(
            p.enabledCategories ?? AIRSPACE_DEFAULT_ENABLED_CATEGORIES,
          ),
        };
      },
    },
  ),
);
