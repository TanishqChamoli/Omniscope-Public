import { create } from 'zustand';
import type { LatLon } from '@/lib/draw/geometry';
import { useMeasureStore } from '@/store/useMeasureStore';
import { useTripwireStore } from '@/store/useTripwireStore';
import { useGeofenceStore } from '@/store/useGeofenceStore';

/**
 * Which drawing tool currently owns globe clicks.
 *  - `'none'`     — globe is free (entity selection / camera as normal).
 *  - `'measure'`  — clicks build a distance/bearing measurement path.
 *  - `'tripwire'` — clicks build a crossing-detection tripwire line.
 *  - `'geofence'` — clicks build a closed polygon zone (live entity watch).
 */
export type DrawMode = 'none' | 'measure' | 'tripwire' | 'geofence';

/** Minimum committed vertices required to finish each tool's draft. */
export const MIN_VERTICES: Record<Exclude<DrawMode, 'none'>, number> = {
  measure: 2,
  tripwire: 2,
  geofence: 3,
};

/**
 * Shared drawing-interaction store.
 *
 * Holds the *in-progress* state common to every draw tool: which tool is active,
 * the committed draft vertices, and the live cursor position (rubber-band
 * endpoint). It is deliberately tool-agnostic — on commit it routes the finished
 * path to the appropriate result store ({@link useMeasureStore} /
 * {@link useTripwireStore} / {@link useGeofenceStore}). Only one tool can be
 * active at a time.
 *
 * Not persisted: drawing is a live, modal interaction. (The finished tripwire
 * line and geofence zones persist separately in their result stores.)
 */
export interface DrawState {
  mode: DrawMode;
  /** Committed vertices of the path being drawn (decimal degrees). */
  draft: LatLon[];
  /** Live pointer position for the rubber-band preview segment, or `null`. */
  cursor: LatLon | null;
}

export interface DrawActions {
  /** Enter a draw mode (or `'none'` to exit). Always clears any in-progress draft. */
  setMode: (mode: DrawMode) => void;
  /** Append a vertex to the in-progress path. No-op when not drawing. */
  addVertex: (point: LatLon) => void;
  /** Update the rubber-band cursor position. */
  setCursor: (point: LatLon | null) => void;
  /** Remove the most recently added vertex. */
  undoVertex: () => void;
  /** Discard the in-progress draft (keeps the active mode). */
  clearDraft: () => void;
  /**
   * Finish the in-progress path. The minimum vertex count depends on the active
   * tool ({@link MIN_VERTICES}: 2 for line tools, 3 for the geofence polygon);
   * a sufficient draft is routed to the active tool's result store, otherwise
   * the draw is simply cancelled. Returns to `'none'` either way.
   */
  commitDraft: () => void;
}

export type DrawStore = DrawState & DrawActions;

export const useDrawStore = create<DrawStore>()((set, get) => ({
  mode: 'none',
  draft: [],
  cursor: null,

  setMode: (mode) => set({ mode, draft: [], cursor: null }),

  addVertex: (point) =>
    set((state) => (state.mode === 'none' ? state : { draft: [...state.draft, point] })),

  setCursor: (point) => set({ cursor: point }),

  undoVertex: () => set((state) => ({ draft: state.draft.slice(0, -1) })),

  clearDraft: () => set({ draft: [], cursor: null }),

  commitDraft: () => {
    const { mode, draft } = get();
    if (mode !== 'none' && draft.length >= MIN_VERTICES[mode]) {
      if (mode === 'measure') {
        useMeasureStore.getState().setPath(draft);
      } else if (mode === 'tripwire') {
        useTripwireStore.getState().setLine(draft);
      } else if (mode === 'geofence') {
        useGeofenceStore.getState().addDrawnZone(draft);
      }
    }
    set({ mode: 'none', draft: [], cursor: null });
  },
}));
