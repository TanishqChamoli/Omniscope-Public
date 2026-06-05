import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TLEJsonRecord } from '@/lib/satellites/types';
import type { EyesOnPointMatch, TargetPoint } from '@/lib/satellites/eyesOnPoint';
import { ALL_SATELLITE_TYPES, type SatelliteType } from '@/lib/satellites/category';
import { useFlightsStore } from './useFlightsStore';

export type { EyesOnPointMatch, TargetPoint } from '@/lib/satellites/eyesOnPoint';
export type { SatelliteType } from '@/lib/satellites/category';

/** Smallest allowed satellite point size. */
export const MIN_POINT_SIZE = 1;
/** Largest allowed satellite point size. */
export const MAX_POINT_SIZE = 12;
/** Default satellite point size (matches the historical fixed size). */
export const DEFAULT_POINT_SIZE = 4;

/** Clamp an arbitrary (possibly persisted/corrupted) value into [MIN, MAX] as an integer. */
function clampPointSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_POINT_SIZE;
  return Math.max(MIN_POINT_SIZE, Math.min(MAX_POINT_SIZE, Math.round(size)));
}

export interface SatellitesState {
  satellitesEnabled: boolean;
  tleRecords: TLEJsonRecord[];
  positions: Float32Array | null;
  positionCount: number;
  lastPropagatedAt: number | null;
  isLoadingTles: boolean;
  loadError: string | null;
  selectedNoradId: number | null;
  trackedNoradIds: Set<number>;
  satcatLoaded: boolean;
  satcatLoading: boolean;
  /** User-adjustable base point size for rendered satellites (clamped to [MIN_POINT_SIZE, MAX_POINT_SIZE]). */
  pointSize: number;
  /** Whether satellite name labels are shown on the globe (persisted, default on). */
  satelliteLabelsEnabled: boolean;

  /**
   * Per-category visibility filter (persisted). Toggling 'starlink' off removes
   * the ~6 k cyan points and reveals the other constellations.
   * Defaults to all categories visible EXCEPT 'debris' (declutter — debris and
   * rocket bodies outnumber active payloads ~2:1, so they start hidden).
   */
  categoryFilters: Record<SatelliteType, boolean>;

  /**
   * Whether the coverage footprint (blue ellipse) is shown for the selected
   * satellite. Default false — user must explicitly opt in via the inspector.
   */
  showFootprint: boolean;

  // ── Eyes on Point ──────────────────────────────────────────────────────────
  /** Whether "Eyes on Point" mode is active (satellite overhead finder). */
  eyesOnPointEnabled: boolean;
  /** The target point on the globe (set by globe click when mode is active). */
  eyesOnPointTarget: TargetPoint | null;
  /** Minimum elevation angle for the overhead filter (10° = useful, 25° = good look). */
  eyesOnPointMinElevation: 10 | 25;
  /**
   * Current list of satellites overhead the target point.
   * Recomputed ~1/s by EyesOnPointPanel; used by SatelliteLayer for highlighting.
   * Not persisted (runtime only).
   */
  eyesOnPointMatches: EyesOnPointMatch[];
}

export interface SatellitesActions {
  setSatellitesEnabled: (enabled: boolean) => void;
  _setTleRecords: (records: TLEJsonRecord[]) => void;
  _setPositions: (packed: Float32Array, count: number, time: number) => void;
  _clearPositions: () => void;
  _setLoading: (loading: boolean) => void;
  _setLoadError: (error: string | null) => void;
  setSelectedSatellite: (noradId: number | null) => void;
  toggleTracked: (noradId: number) => void;
  _setSatcatLoaded: (loaded: boolean) => void;
  _setSatcatLoading: (loading: boolean) => void;
  /** Set the base satellite point size; value is clamped to [MIN_POINT_SIZE, MAX_POINT_SIZE]. */
  setPointSize: (size: number) => void;
  setSatelliteLabelsEnabled: (enabled: boolean) => void;
  /** Toggle one category on or off (persisted). */
  setCategoryFilter: (cat: SatelliteType, enabled: boolean) => void;
  /** Show or hide the coverage footprint for the selected satellite. */
  setShowFootprint: (show: boolean) => void;

  // ── Eyes on Point ──────────────────────────────────────────────────────────
  setEyesOnPointEnabled: (enabled: boolean) => void;
  setEyesOnPointTarget: (target: TargetPoint | null) => void;
  setEyesOnPointMinElevation: (deg: 10 | 25) => void;
  /** Internal: update the computed match list (called by EyesOnPointPanel / AreaScanPanel). */
  _setEyesOnPointMatches: (matches: EyesOnPointMatch[]) => void;
  /**
   * Internal: toggle the EoP globe highlight colours from AreaScanPanel
   * without the side effects of setEyesOnPointEnabled (no selection clears).
   */
  _setEopHighlightEnabled: (enabled: boolean) => void;
}

export type SatellitesStore = SatellitesState & SatellitesActions;

export const useSatellitesStore = create<SatellitesStore>()(
  persist(
    (set, get) => ({
      satellitesEnabled: false,
      tleRecords: [],
      positions: null,
      positionCount: 0,
      lastPropagatedAt: null,
      isLoadingTles: false,
      loadError: null,
      selectedNoradId: null,
      trackedNoradIds: new Set<number>(),
      satcatLoaded: false,
      satcatLoading: false,
      pointSize: DEFAULT_POINT_SIZE,
      satelliteLabelsEnabled: true,

      // All categories visible by default except 'debris' (declutter bucket)
      categoryFilters: Object.fromEntries(
        ALL_SATELLITE_TYPES.map((t) => [t, t !== 'debris']),
      ) as Record<SatelliteType, boolean>,

      eyesOnPointEnabled: false,
      eyesOnPointTarget: null,
      eyesOnPointMinElevation: 10,
      eyesOnPointMatches: [],

      showFootprint: false,

      setSatellitesEnabled: (enabled) =>
        set({
          satellitesEnabled: enabled,
          ...(enabled ? { loadError: null } : { positions: null, positionCount: 0, lastPropagatedAt: null }),
        }),

      _setTleRecords: (records) => set({ tleRecords: records, loadError: null }),

      _setPositions: (packed, count, time) =>
        set({ positions: packed, positionCount: count, lastPropagatedAt: time }),

      _clearPositions: () => set({ positions: null, positionCount: 0, lastPropagatedAt: null }),

      _setLoading: (loading) => set({ isLoadingTles: loading }),

      _setLoadError: (error) => set({ loadError: error, isLoadingTles: false }),

      setSelectedSatellite: (noradId) => {
        set({ selectedNoradId: noradId });
        if (noradId !== null) {
          useFlightsStore.getState().setSelectedAircraft(null);
          window.dispatchEvent(
            new CustomEvent('omniscope:selectSatellite', { detail: { noradId } }),
          );
        }
      },

      toggleTracked: (noradId) => {
        const current = get().trackedNoradIds;
        const next = new Set(current);
        if (next.has(noradId)) {
          next.delete(noradId);
        } else {
          next.add(noradId);
        }
        set({ trackedNoradIds: next });
      },

      _setSatcatLoaded: (loaded) => set({ satcatLoaded: loaded }),
      _setSatcatLoading: (loading) => set({ satcatLoading: loading }),

      setPointSize: (size) => set({ pointSize: clampPointSize(size) }),

      setSatelliteLabelsEnabled: (enabled) => set({ satelliteLabelsEnabled: enabled }),

      setCategoryFilter: (cat, enabled) =>
        set((s) => ({ categoryFilters: { ...s.categoryFilters, [cat]: enabled } })),

      setShowFootprint: (show) => set({ showFootprint: show }),

      setEyesOnPointEnabled: (enabled) => {
        set({ eyesOnPointEnabled: enabled });
        if (!enabled) {
          // Clear matches + target when mode is disabled
          set({ eyesOnPointTarget: null, eyesOnPointMatches: [] });
        } else {
          // Clear any open entity selection so the Eyes panel isn't occluded
          get().setSelectedSatellite(null);
          useFlightsStore.getState().setSelectedAircraft(null);
        }
      },

      setEyesOnPointTarget: (target) => set({ eyesOnPointTarget: target }),

      setEyesOnPointMinElevation: (deg) => set({ eyesOnPointMinElevation: deg }),

      _setEyesOnPointMatches: (matches) => set({ eyesOnPointMatches: matches }),

      _setEopHighlightEnabled: (enabled) => {
        set({ eyesOnPointEnabled: enabled });
        if (!enabled) set({ eyesOnPointMatches: [] });
      },
    }),
    {
      name: 'omniscope-satellites-prefs',
      partialize: (state) => ({
        satellitesEnabled: state.satellitesEnabled,
        trackedNoradIds: Array.from(state.trackedNoradIds),
        pointSize: state.pointSize,
        satelliteLabelsEnabled: state.satelliteLabelsEnabled,
        categoryFilters: state.categoryFilters,
        eyesOnPointEnabled: state.eyesOnPointEnabled,
        eyesOnPointMinElevation: state.eyesOnPointMinElevation,
        showFootprint: state.showFootprint,
      }),
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<SatellitesState> & { trackedNoradIds?: number[] };
        return {
          ...current,
          ...p,
          trackedNoradIds: new Set(p.trackedNoradIds ?? []),
          pointSize: clampPointSize(p.pointSize ?? current.pointSize),
          // Merge persisted filters on top of the all-true defaults so any new
          // categories added in a future release default to visible.
          categoryFilters: { ...current.categoryFilters, ...(p.categoryFilters ?? {}) },
        };
      },
    },
  ),
);

// Cross-store coordination: when aircraft is selected, clear satellite selection
if (typeof window !== 'undefined') {
  window.addEventListener('omniscope:aircraftSelected', () => {
    useSatellitesStore.getState().setSelectedSatellite(null);
  });
}
