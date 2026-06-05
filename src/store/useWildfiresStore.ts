import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Wildfire, FireConfidence } from '@/lib/wildfires/types';

export type ConfidenceFilter = 'all' | 'nominal' | 'high';

/** Minimum time-window the slider can select (hours). */
export const WILDFIRE_WINDOW_MIN_H = 1;
/** Maximum time-window the slider can select (hours). Covers the full DAY_RANGE=2 fetch. */
export const WILDFIRE_WINDOW_MAX_H = 48;
/** Default: show everything in the 48-h fetch window. */
export const WILDFIRE_WINDOW_DEFAULT_H = 48;

export interface WildfiresState {
  wildfiresEnabled: boolean;
  wildfires: Wildfire[];
  lastFetchAt: number | null;
  isLoading: boolean;
  lastError: string | null;
  confidenceFilter: ConfidenceFilter;
  /** How many hours back to show fires (1–48). Filters by `acquired` timestamp. */
  wildfireWindowHours: number;
  selectedFireIndex: number | null;
}

export interface WildfiresActions {
  setWildfiresEnabled: (enabled: boolean) => void;
  _ingestWildfires: (fires: Wildfire[]) => void;
  _setError: (msg: string | null) => void;
  _setLoading: (loading: boolean) => void;
  setConfidenceFilter: (filter: ConfidenceFilter) => void;
  setWildfireWindowHours: (hours: number) => void;
  setSelectedFire: (index: number | null) => void;
}

export type WildfiresStore = WildfiresState & WildfiresActions;

/**
 * Filter fires by confidence level.
 * 'all' = everything, 'nominal' = nominal+high, 'high' = high only.
 */
export function filterByConfidence(
  fires: Wildfire[],
  filter: ConfidenceFilter,
): Wildfire[] {
  if (filter === 'all') return fires;

  const allowedLevels: Set<FireConfidence> =
    filter === 'high'
      ? new Set<FireConfidence>(['high'])
      : new Set<FireConfidence>(['nominal', 'high']);

  return fires.filter((f) => allowedLevels.has(f.confidence));
}

/**
 * Filter fires to those acquired within the last `windowHours` hours.
 *
 * Uses the `acquired` Date on each Wildfire record (parsed from FIRMS
 * acq_date + acq_time). When `windowHours` equals {@link WILDFIRE_WINDOW_MAX_H}
 * the full dataset is returned unchanged as a fast-path (the fetch window is
 * also 48 h so no fire can be older than that).
 *
 * @param fires - Full array of Wildfire records
 * @param windowHours - How many hours back to include (inclusive)
 * @param nowMs - Reference timestamp in milliseconds (default: Date.now())
 */
export function filterByTimeWindow(
  fires: Wildfire[],
  windowHours: number,
  nowMs: number = Date.now(),
): Wildfire[] {
  if (windowHours >= WILDFIRE_WINDOW_MAX_H) return fires;
  const cutoff = nowMs - windowHours * 3_600_000;
  return fires.filter((f) => f.acquired.getTime() >= cutoff);
}

export const useWildfiresStore = create<WildfiresStore>()(
  persist(
    (set) => ({
      wildfiresEnabled: false,
      wildfires: [],
      lastFetchAt: null,
      isLoading: false,
      lastError: null,
      confidenceFilter: 'nominal',
      wildfireWindowHours: WILDFIRE_WINDOW_DEFAULT_H,
      selectedFireIndex: null,

      setWildfiresEnabled: (enabled) =>
        set({
          wildfiresEnabled: enabled,
          ...(enabled
            ? { lastError: null }
            : { wildfires: [], lastFetchAt: null, lastError: null, isLoading: false, selectedFireIndex: null }),
        }),

      _ingestWildfires: (fires) =>
        set({
          wildfires: fires,
          lastFetchAt: Date.now(),
          lastError: null,
          isLoading: false,
        }),

      _setError: (msg) => set({ lastError: msg, isLoading: false }),

      _setLoading: (loading) => set({ isLoading: loading }),

      setConfidenceFilter: (filter) => set({ confidenceFilter: filter }),

      setWildfireWindowHours: (hours) =>
        set({ wildfireWindowHours: Math.max(WILDFIRE_WINDOW_MIN_H, Math.min(WILDFIRE_WINDOW_MAX_H, Math.round(hours))) }),

      setSelectedFire: (index) => set({ selectedFireIndex: index }),
    }),
    {
      name: 'omniscope-wildfires-prefs',
      partialize: (state) => ({
        wildfiresEnabled: state.wildfiresEnabled,
        confidenceFilter: state.confidenceFilter,
        wildfireWindowHours: state.wildfireWindowHours,
      }),
    },
  ),
);
