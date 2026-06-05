/**
 * useStaticMarkerLayer — shared Cesium lifecycle for the static point layers
 * (seaports, military bases). Both layers are identical except for their data
 * source, store, marker shape/colour and id-prefix, so the tricky bits
 * (single-collection batch rendering, viewport/LOD culling, click→select,
 * reactive opacity, and correct teardown under `requestRenderMode`) live here
 * once rather than being duplicated per layer.
 *
 * Design notes:
 *  - All markers live in ONE {@link BillboardCollection} (cheap at global zoom)
 *    referencing a tiny set of shared, cached textures.
 *  - Markers are built once on data load (sorted by prominence rank) and then
 *    only have their `.show` toggled on camera settle — no per-frame rebuild.
 *  - LOD: at whole-globe zoom only the top-`globalZoomCap` most prominent
 *    markers draw; when zoomed in, only markers inside the viewport bbox draw
 *    (capped at `zoomedCap`). This mirrors how the flight/ship layers avoid
 *    rendering everything at global zoom.
 *  - Static ⇒ renders identically in live + playback (no playback gating).
 */

import { useCallback, useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  BillboardCollection,
  Cartesian3,
  Color,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type Billboard,
  type Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useViewportStore } from '@/store/useViewportStore';
import { bboxContains, isDegenerateBbox } from '@/lib/viewport/bbox';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

/** Lift markers a touch off the ellipsoid so they never z-fight the surface. */
const MARKER_HEIGHT_M = 100;
const SCALE_DEFAULT = 1.0;
const SCALE_SELECTED = 1.4;
/** Gentle distance falloff so markers shrink (but stay legible) at range. */
const SCALE_BY_DISTANCE = new NearFarScalar(1.0e3, 0.55, 1.6e7, 0.3);

export interface StaticMarkerLayerConfig<T> {
  /** Master toggle (from the layer's store). */
  enabled: boolean;
  /** Marker id namespace, e.g. `'port'` or `'mbase'` — also the pick prefix. */
  idPrefix: string;
  /** Current items from the store (empty until the first fetch resolves). */
  items: T[];
  /** Selected item id, or null. */
  selectedId: string | null;
  /** Layer opacity (0–1). */
  opacity: number;
  /** Default marker texture (PNG data URL). Used when `getIcon` is omitted. */
  icon: string;
  /** Selected-variant marker texture (PNG data URL). */
  selectedIcon: string;
  /**
   * Optional per-item texture resolver (PNG data URL), e.g. to colour markers
   * by a categorical field. When provided it overrides `icon` for the
   * unselected state; `selectedIcon` still applies while an item is selected.
   * Resolved icons should come from a small cached set (see `pinIcon`) so the
   * billboard atlas stays tiny regardless of marker count.
   */
  getIcon?: (item: T) => string;
  /** Max markers drawn at whole-globe zoom (most-prominent-first). */
  globalZoomCap: number;
  /** Max markers drawn when zoomed in (most-prominent-first, within bbox). */
  zoomedCap: number;
  getId: (item: T) => string;
  getLat: (item: T) => number;
  getLon: (item: T) => number;
  /** Prominence used for LOD ordering — higher draws first. */
  getRank: (item: T) => number;
  /** Fetch the dataset (cancellable). Resolves to the normalized items. */
  fetchItems: (signal: AbortSignal) => Promise<T[]>;
  onLoading: () => void;
  onLoaded: (items: T[]) => void;
  onError: (msg: string) => void;
  onSelect: (id: string | null) => void;
  /**
   * Optional callback fired after each viewport-cull recompute with the number
   * of markers currently shown (post-cap), and again on teardown (with 0). Lets
   * a layer surface an "N in view" count badge. Fired only when the count
   * changes. Backward-compatible — layers that don't need it simply omit it.
   */
  onVisibleChange?: (count: number) => void;
}

interface Entry {
  bb: Billboard;
  lat: number;
  lon: number;
  /** Resolved unselected texture for this item (so deselection can restore it). */
  icon: string;
}

/**
 * Render a static point layer into the active Cesium viewer. Returns nothing —
 * the consuming component renders `null` and exists purely for this side effect.
 */
export function useStaticMarkerLayer<T>(config: StaticMarkerLayerConfig<T>): void {
  const { viewer } = useCesium();
  const { enabled, items, selectedId, opacity } = config;

  // Latest config snapshot so effects keyed on primitives can read the (stable)
  // callbacks/derived values without listing them all as deps.
  const cfgRef = useRef(config);
  cfgRef.current = config;

  const collectionRef = useRef<BillboardCollection | null>(null);
  const entriesRef = useRef<Map<string, Entry>>(new Map());
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubViewportRef = useRef<(() => void) | null>(null);

  const cleanup = useCallback((v: CesiumViewer | undefined) => {
    if (unsubViewportRef.current) {
      unsubViewportRef.current();
      unsubViewportRef.current = null;
    }
    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
    }
    clickHandlerRef.current = null;
    if (collectionRef.current && v && !v.isDestroyed()) {
      v.scene.primitives.remove(collectionRef.current);
      if (!collectionRef.current.isDestroyed()) collectionRef.current.destroy();
    }
    collectionRef.current = null;
    entriesRef.current.clear();
    requestRender(v);
  }, []);

  // ── Fetch once on enable ──────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled) return;
    const cfg = cfgRef.current;
    const controller = new AbortController();
    let cancelled = false;
    cfg.onLoading();
    cfg
      .fetchItems(controller.signal)
      .then((data) => {
        if (!cancelled) cfg.onLoaded(data);
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return;
        cfg.onError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [enabled]);

  // ── Build / tear down the billboard collection ────────────────────────────
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;
    const cfg = cfgRef.current;

    if (!enabled || items.length === 0) {
      cleanup(v);
      cfg.onVisibleChange?.(0);
      return;
    }

    const collection = new BillboardCollection({ scene: v.scene });
    v.scene.primitives.add(collection);
    collectionRef.current = collection;

    const entries = entriesRef.current;
    entries.clear();

    // Insertion order = rank desc, so the LOD cap keeps the most prominent.
    const sorted = [...items].sort((a, b) => cfg.getRank(b) - cfg.getRank(a));
    const baseColor = Color.WHITE.withAlpha(cfg.opacity);
    for (const item of sorted) {
      const id = cfg.getId(item);
      const lat = cfg.getLat(item);
      const lon = cfg.getLon(item);
      const isSel = id === cfg.selectedId;
      const itemIcon = cfg.getIcon ? cfg.getIcon(item) : cfg.icon;
      const bb = collection.add({
        position: Cartesian3.fromDegrees(lon, lat, MARKER_HEIGHT_M),
        image: isSel ? cfg.selectedIcon : itemIcon,
        scale: isSel ? SCALE_SELECTED : SCALE_DEFAULT,
        scaleByDistance: SCALE_BY_DISTANCE,
        verticalOrigin: VerticalOrigin.CENTER,
        horizontalOrigin: HorizontalOrigin.CENTER,
        disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
        color: baseColor,
        id: `${cfg.idPrefix}:${id}`,
        show: false,
      });
      entries.set(id, { bb, lat, lon, icon: itemIcon });
    }

    // Click → select (only our own markers, identified by the id prefix).
    // On a miss (empty space or another layer's primitive) we clear our own
    // selection, mirroring the flight/ship layers — this is what keeps only a
    // single inspector open at a time as the user clicks around the globe.
    const handler = new ScreenSpaceEventHandler(v.scene.canvas);
    handler.setInputAction((m: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(m.position);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const pid = (picked.primitive as { id?: unknown }).id;
          const prefix = `${cfgRef.current.idPrefix}:`;
          if (typeof pid === 'string' && pid.startsWith(prefix)) {
            cfgRef.current.onSelect(pid.slice(prefix.length));
            return;
          }
        }
        cfgRef.current.onSelect(null);
      } catch {
        // Ignore pick errors (e.g. pick during a scene mutation).
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = handler;

    const recompute = () => {
      const coll = collectionRef.current;
      if (!coll || coll.isDestroyed()) return;
      const cfgNow = cfgRef.current;
      const { bbox, wholeGlobe } = useViewportStore.getState();
      const degenerate = isDegenerateBbox(bbox);
      const useGlobal = wholeGlobe || degenerate;
      const cap = useGlobal ? cfgNow.globalZoomCap : cfgNow.zoomedCap;
      let shown = 0;
      for (const entry of entries.values()) {
        let visible: boolean;
        if (useGlobal) {
          visible = shown < cap;
        } else {
          visible = shown < cap && bboxContains(bbox!, entry.lat, entry.lon);
        }
        entry.bb.show = visible;
        if (visible) shown++;
      }
      if (shown !== prevShown) {
        prevShown = shown;
        cfgNow.onVisibleChange?.(shown);
      }
    };

    let prevShown = -1;
    recompute();
    let prevRev = useViewportStore.getState().revision;
    unsubViewportRef.current = useViewportStore.subscribe((s) => {
      if (s.revision === prevRev) return;
      prevRev = s.revision;
      recompute();
      requestRender(v);
    });

    requestRender(v);

    return () => {
      cleanup(v);
    };
  }, [viewer, enabled, items, cleanup]);

  // ── Selection visuals ─────────────────────────────────────────────────────
  useEffect(() => {
    const coll = collectionRef.current;
    if (!coll || coll.isDestroyed()) return;
    const cfg = cfgRef.current;
    for (const [id, entry] of entriesRef.current) {
      const isSel = id === selectedId;
      entry.bb.image = isSel ? cfg.selectedIcon : entry.icon;
      entry.bb.scale = isSel ? SCALE_SELECTED : SCALE_DEFAULT;
    }
    requestRender(viewer as CesiumViewer | undefined);
  }, [selectedId, viewer]);

  // ── Reactive opacity ──────────────────────────────────────────────────────
  useEffect(() => {
    const coll = collectionRef.current;
    if (!coll || coll.isDestroyed()) return;
    const color = Color.WHITE.withAlpha(opacity);
    for (const entry of entriesRef.current.values()) {
      entry.bb.color = color;
    }
    requestRender(viewer as CesiumViewer | undefined);
  }, [opacity, viewer]);
}
