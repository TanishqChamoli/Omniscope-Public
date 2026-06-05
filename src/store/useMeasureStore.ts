import { create } from 'zustand';
import type { LatLon } from '@/lib/draw/geometry';

/**
 * MEASURE tool result store.
 *
 * Holds the most recently *finished* measurement path (≥ 2 vertices). The live,
 * in-progress path while the user is still clicking lives in {@link useDrawStore}
 * (`draft` + `cursor`); once committed it lands here so the MeasurePanel and the
 * DrawLayer keep showing it until the user clears or starts a new measurement.
 *
 * Intentionally NOT persisted — a measurement is a transient, throwaway readout,
 * unlike the TRIPWIRE line which must survive reloads to keep counting.
 */
export interface MeasureState {
  /** Finished measurement vertices (ordered), or `null` when nothing is measured. */
  path: LatLon[] | null;
}

export interface MeasureActions {
  /** Store a finished measurement path. Ignores paths with fewer than 2 vertices. */
  setPath: (path: LatLon[]) => void;
  /** Clear the current measurement. */
  clear: () => void;
}

export type MeasureStore = MeasureState & MeasureActions;

export const useMeasureStore = create<MeasureStore>()((set) => ({
  path: null,

  setPath: (path) => set({ path: path.length >= 2 ? path : null }),

  clear: () => set({ path: null }),
}));
