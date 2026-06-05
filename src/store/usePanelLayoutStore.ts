import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/**
 * Absolute, viewport-anchored position of a draggable panel.
 * Coordinates are in CSS pixels measured from the top-left of the viewport,
 * matching the `left` / `top` of a `position: fixed` element.
 */
export interface PanelPosition {
  /** Distance from the left edge of the viewport, in px. */
  x: number;
  /** Distance from the top edge of the viewport, in px. */
  y: number;
}

/** Rendered size of a panel in px. */
export interface Size {
  width: number;
  height: number;
}

/** Viewport (window) size in px. */
export interface Viewport {
  width: number;
  height: number;
}

/**
 * Minimum gap (px) kept between a panel and every viewport edge when clamping.
 * Guarantees a dragged panel can never be pushed fully off-screen.
 */
export const PANEL_VIEWPORT_MARGIN = 8;

function clampScalar(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  return Math.min(Math.max(value, lo), hi);
}

/**
 * Clamp a panel position so the whole panel stays within the viewport with a
 * uniform `margin` on every edge.
 *
 * When the panel is larger than the available space (e.g. a tall panel on a
 * short viewport) the upper bound collapses to `margin`, pinning the panel to
 * the top/left edge so its header and controls always remain reachable.
 *
 * Pure and deterministic — the single source of truth for both the drag hook
 * and the layout store, and the primary unit under test.
 *
 * @param pos      desired (possibly out-of-bounds) position
 * @param size     rendered panel size
 * @param viewport current viewport size
 * @param margin   minimum edge gap (defaults to {@link PANEL_VIEWPORT_MARGIN})
 * @returns a new position clamped to the visible viewport
 */
export function clampPanelPosition(
  pos: PanelPosition,
  size: Size,
  viewport: Viewport,
  margin: number = PANEL_VIEWPORT_MARGIN,
): PanelPosition {
  const maxX = Math.max(margin, viewport.width - size.width - margin);
  const maxY = Math.max(margin, viewport.height - size.height - margin);
  return {
    x: clampScalar(pos.x, margin, maxX),
    y: clampScalar(pos.y, margin, maxY),
  };
}

export interface PanelLayoutState {
  /**
   * Saved positions keyed by panel type (the inspector's stable `panelKey`,
   * e.g. `"inspector-panel"`, `"ship-inspector-panel"`). A missing key means the
   * panel has never been dragged and should use its default right-anchored slot.
   */
  positions: Record<string, PanelPosition>;
}

export interface PanelLayoutActions {
  /** Persist the absolute position for a panel type. */
  setPanelPosition: (key: string, pos: PanelPosition) => void;
  /** Read a saved position, or `null` when the panel has never been dragged. */
  getPanelPosition: (key: string) => PanelPosition | null;
  /** Forget a panel's saved position, returning it to its default slot. */
  resetPanelPosition: (key: string) => void;
  /** Forget every saved position. */
  resetAllPanelPositions: () => void;
  /**
   * Re-clamp every saved position against the current viewport using a uniform
   * panel `size`. Mounted panels also re-clamp themselves with their precise
   * measured size (see {@link useDraggablePanel}); this is a global safety net
   * for panels that are currently closed.
   */
  clampPositionsToViewport: (viewport: Viewport, size: Size, margin?: number) => void;
}

export type PanelLayoutStore = PanelLayoutState & PanelLayoutActions;

/**
 * Exported persisted partition: the exact shape zustand writes to localStorage.
 *
 * Exposed as a named function so the persisted slice can be unit-tested directly
 * without a live `localStorage` (which is absent in the Node test environment).
 */
export const partializePanelLayout = (state: PanelLayoutStore): PanelLayoutState => ({
  positions: state.positions,
});

export const usePanelLayoutStore = create<PanelLayoutStore>()(
  persist(
    (set, get) => ({
      positions: {},

      setPanelPosition: (key, pos) =>
        set((state) => ({
          positions: { ...state.positions, [key]: { x: pos.x, y: pos.y } },
        })),

      getPanelPosition: (key) => get().positions[key] ?? null,

      resetPanelPosition: (key) =>
        set((state) => {
          if (!(key in state.positions)) return state;
          const next = { ...state.positions };
          delete next[key];
          return { positions: next };
        }),

      resetAllPanelPositions: () => set({ positions: {} }),

      clampPositionsToViewport: (viewport, size, margin) =>
        set((state) => {
          let changed = false;
          const next: Record<string, PanelPosition> = {};
          for (const [key, pos] of Object.entries(state.positions)) {
            const clamped = clampPanelPosition(pos, size, viewport, margin);
            next[key] = clamped;
            if (clamped.x !== pos.x || clamped.y !== pos.y) changed = true;
          }
          return changed ? { positions: next } : state;
        }),
    }),
    {
      name: 'omniscope-panel-layout',
      version: 1,
      partialize: partializePanelLayout,
    },
  ),
);
