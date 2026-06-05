/**
 * useViewportStore — single source of truth for the current camera viewport.
 *
 * Updated on camera `moveEnd` (see `Globe.tsx`). Both the polling layer (flights
 * + ships fetch) and the render layers (FlightLayer/ShipLayer culling) read from
 * this store so they stay in lockstep with one bbox definition.
 *
 * Two boxes are tracked:
 *  - `bbox`      — the unexpanded visible rectangle, used for the RENDER cull
 *                  (entities outside it are not drawn).
 *  - `fetchBbox` — the margin-expanded rectangle, used for FETCH bounds so
 *                  entities just off-screen are preloaded (no pop-in on pan).
 *
 * `revision` is a monotonic counter bumped on every settle; effects subscribe to
 * it to trigger a debounced refetch without re-deriving geometry themselves.
 *
 * Not persisted — viewport state is inherently transient and recomputed from the
 * live camera as soon as the globe is ready.
 */
import { create } from 'zustand';
import type { Bbox, ViewportGeometry } from '@/lib/viewport/bbox';

export interface ViewportState {
  /** Unexpanded visible rectangle (render cull). `null` until first computed. */
  bbox: Bbox | null;
  /** Margin-expanded rectangle (fetch bounds). `null` until first computed. */
  fetchBbox: Bbox | null;
  /** Center of the visible rectangle (degrees). */
  center: { lat: number; lon: number };
  /** Covering radius for the expanded rectangle, in nautical miles. */
  radiusNm: number;
  /** True when the view effectively spans the whole globe. */
  wholeGlobe: boolean;
  /** Monotonic settle counter — bumped on every `setViewport`. */
  revision: number;
}

export interface ViewportActions {
  /** Replace the viewport geometry and bump {@link ViewportState.revision}. */
  setViewport: (geo: ViewportGeometry) => void;
}

export type ViewportStore = ViewportState & ViewportActions;

export const useViewportStore = create<ViewportStore>()((set) => ({
  bbox: null,
  fetchBbox: null,
  center: { lat: 0, lon: 0 },
  radiusNm: 0,
  wholeGlobe: true,
  revision: 0,

  setViewport: (geo) =>
    set((s) => ({
      bbox: geo.bbox,
      fetchBbox: geo.fetchBbox,
      center: geo.center,
      radiusNm: geo.radiusNm,
      wholeGlobe: geo.wholeGlobe,
      revision: s.revision + 1,
    })),
}));
