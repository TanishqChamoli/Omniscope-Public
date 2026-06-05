import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  ColorMaterialProperty,
  CallbackProperty,
  ClassificationType,
  Entity,
  PolygonHierarchy,
  HeightReference,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useAirspaceStore } from '@/store/useAirspaceStore';
import { useViewportStore } from '@/store/useViewportStore';
import { fetchAirspaces } from '@/lib/airspace/client';
import {
  AIRSPACE_COLORS,
  classifyAirspace,
  type AirspaceCategory,
  type Airspace,
} from '@/lib/airspace/types';
import {
  buildAirspaceRenderIndex,
  selectVisibleAirspaces,
  type AirspaceRenderItem,
} from '@/lib/airspace/viewport';
import { requestRender } from '@/lib/cesium';

const OUTLINE_WIDTH = 1.5;

/** Cesium entity-id prefixes so a picked entity maps back to its airspace. */
const FILL_PREFIX = 'airspace::';
const OUTLINE_PREFIX = 'airspace-outline::';

// Pre-parse the per-category base colors once (alpha applied per-frame from opacity).
const BASE_COLORS: Record<AirspaceCategory, Color> = {
  prohibited: Color.fromCssColorString(AIRSPACE_COLORS.prohibited),
  restricted: Color.fromCssColorString(AIRSPACE_COLORS.restricted),
  danger: Color.fromCssColorString(AIRSPACE_COLORS.danger),
  military: Color.fromCssColorString(AIRSPACE_COLORS.military),
  control: Color.fromCssColorString(AIRSPACE_COLORS.control),
  other: Color.fromCssColorString(AIRSPACE_COLORS.other),
};

/**
 * AirspaceLayer — renders restricted / special-use airspace as ground-draped
 * translucent polygons (colored by category) with a clamped outline.
 *
 * Static dataset: fetched once on first enable (IndexedDB-cached, 24 h TTL) and
 * rendered identically in live + playback. The global dataset can hold thousands
 * of dense polygons, so the layer is **viewport-culled + capped**: it only
 * builds Cesium geometry for the airspaces whose bbox intersects the current
 * view, bounded to {@link AIRSPACE_RENDER_CAP} polygons + a vertex budget, and
 * recomputes that set on camera-settle (`useViewportStore.revision`) — never per
 * frame. When the view is zoomed out far enough to be effectively whole-globe it
 * renders NOTHING (and flags `zoomedOut` for a "zoom in to see airspace" hint)
 * rather than attempting to build the whole set, which would exhaust memory and
 * crash the renderer ("Array buffer allocation failed").
 *
 * The opacity slider drives a per-frame `CallbackProperty`, so it never rebuilds
 * the polygons. Clicking a polygon selects it (opens the inspector). Gracefully
 * renders nothing when the proxy returns an empty list (no OPENAIP_API_KEY).
 */
export function AirspaceLayer() {
  const { viewer } = useCesium();
  /** airspace id → its [fill, outline] entities (diffed in place on recompute). */
  const entityMapRef = useRef<Map<string, Entity[]>>(new Map());
  /** Precomputed bbox/rank/vertex index over the full dataset (rank-sorted). */
  const indexRef = useRef<AirspaceRenderItem[]>([]);
  /** Identity of the dataset the index was built from (detects data reloads). */
  const prevAirspacesRef = useRef<Airspace[] | null>(null);
  const prevOpacityRef = useRef(useAirspaceStore.getState().opacity);
  const prevEnabledCategoriesRef = useRef(useAirspaceStore.getState().enabledCategories);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const unsubViewportRef = useRef<(() => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const opacityRef = useRef(useAirspaceStore.getState().opacity);

  const airspaceEnabled = useAirspaceStore((s) => s.airspaceEnabled);

  const removeAllEntities = useCallback((v: CesiumViewer) => {
    entityMapRef.current.forEach((ents) => {
      for (const e of ents) v.entities.remove(e);
    });
    entityMapRef.current.clear();
  }, []);

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }
    if (unsubViewportRef.current) {
      unsubViewportRef.current();
      unsubViewportRef.current = null;
    }
    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }
    indexRef.current = [];
    prevAirspacesRef.current = null;
    if (v && !v.isDestroyed()) {
      removeAllEntities(v);
      requestRender(v);
    }
    useAirspaceStore.getState()._setVisible(0, false);
  }, [viewer, removeAllEntities]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!airspaceEnabled) {
      cleanup();
      return;
    }

    const store = useAirspaceStore.getState();

    // Fetch once on first enable (or retry after a prior error).
    if (store.loadingState === 'idle' || store.loadingState === 'error') {
      const ac = new AbortController();
      abortRef.current = ac;
      useAirspaceStore.getState()._setLoading();
      fetchAirspaces(ac.signal)
        .then((result) => {
          if (!ac.signal.aborted) {
            useAirspaceStore.getState()._ingestAirspaces(result.airspaces, result.fetchedAt);
          }
        })
        .catch((err) => {
          if (!ac.signal.aborted) {
            useAirspaceStore
              .getState()
              ._setError(err instanceof Error ? err.message : 'Failed to fetch airspaces');
          }
        });
    }

    /**
     * Recompute the in-view, capped subset and diff it against the live entity
     * map: build geometry for newly-visible airspaces, tear down those that left
     * the view (or fell past the cap). Runs on data load + every camera-settle —
     * never per frame — so memory stays bounded by the cap regardless of dataset
     * size.
     */
    const recompute = () => {
      if (v.isDestroyed()) return;
      const { bbox, wholeGlobe } = useViewportStore.getState();
      const enabledCategories = useAirspaceStore.getState().enabledCategories;
      const { items, zoomedOut } = selectVisibleAirspaces(indexRef.current, bbox, wholeGlobe, {
        enabledCategories,
      });

      const wanted = new Set<string>();
      for (const item of items) {
        const id = item.airspace.id;
        wanted.add(id);
        if (!entityMapRef.current.has(id)) {
          const ents = buildAirspaceEntities(v, item.airspace, opacityRef);
          if (ents.length > 0) entityMapRef.current.set(id, ents);
        }
      }

      const toRemove: string[] = [];
      entityMapRef.current.forEach((ents, id) => {
        if (!wanted.has(id)) {
          for (const e of ents) v.entities.remove(e);
          toRemove.push(id);
        }
      });
      for (const id of toRemove) entityMapRef.current.delete(id);

      useAirspaceStore.getState()._setVisible(entityMapRef.current.size, zoomedOut);
      requestRender(v);
    };

    /**
     * Store-change handler: rebuild the render index when the dataset reloads,
     * otherwise just re-arm the opacity ref (the fill/outline `CallbackProperty`
     * reads it per frame, so an opacity change only needs a render nudge). The
     * `_setVisible` writes recompute itself makes are no-ops here (neither the
     * dataset nor opacity changed), so there is no feedback loop.
     */
    const onStoreChange = () => {
      if (v.isDestroyed()) return;
      const s = useAirspaceStore.getState();
      if (s.airspaces !== prevAirspacesRef.current) {
        prevAirspacesRef.current = s.airspaces;
        opacityRef.current = s.opacity;
        prevOpacityRef.current = s.opacity;
        prevEnabledCategoriesRef.current = s.enabledCategories;
        indexRef.current = buildAirspaceRenderIndex(s.airspaces);
        recompute();
        return;
      }
      // Category sub-filter toggled — re-cull the in-view subset. Every toggle
      // installs a NEW Set identity, so a cheap `!==` detects it; the recompute
      // frees disabled categories' cap slots for the enabled ones.
      if (s.enabledCategories !== prevEnabledCategoriesRef.current) {
        prevEnabledCategoriesRef.current = s.enabledCategories;
        recompute();
        return;
      }
      if (s.opacity !== prevOpacityRef.current) {
        opacityRef.current = s.opacity;
        prevOpacityRef.current = s.opacity;
        requestRender(v);
      }
    };

    // Initial build from whatever the store already holds (data may be cached
    // from a prior enable), then render the current view's subset.
    prevAirspacesRef.current = store.airspaces;
    opacityRef.current = store.opacity;
    prevOpacityRef.current = store.opacity;
    prevEnabledCategoriesRef.current = store.enabledCategories;
    indexRef.current = buildAirspaceRenderIndex(store.airspaces);
    recompute();

    unsubscribeRef.current = useAirspaceStore.subscribe(onStoreChange);

    // Recompute the in-view subset on camera-settle (debounced moveEnd bumps the
    // viewport revision — same cadence the flight/ship layers cull on).
    let prevRev = useViewportStore.getState().revision;
    unsubViewportRef.current = useViewportStore.subscribe((s) => {
      if (s.revision === prevRev) return;
      prevRev = s.revision;
      recompute();
    });

    // Click handler — select the picked airspace (opens the inspector).
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const id = picked.id.id;
          if (typeof id === 'string' && (id.startsWith(FILL_PREFIX) || id.startsWith(OUTLINE_PREFIX))) {
            const airspaceId = id.slice(id.indexOf('::') + 2);
            useAirspaceStore.getState().setSelectedId(airspaceId);
            return;
          }
        }
        // Blank space — clear only if an airspace is currently selected.
        if (useAirspaceStore.getState().selectedId !== null) {
          useAirspaceStore.getState().setSelectedId(null);
        }
      } catch {
        // Ignore pick errors during scene morphs.
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, airspaceEnabled, cleanup]);

  return null;
}

/**
 * Flatten a GeoJSON ring (`[lon,lat(,alt)][]`) into `[lon,lat,lon,lat,…]`,
 * skipping any vertex without finite `[lon,lat]`. Cesium's
 * `Cartesian3.fromDegreesArray` consumes this flat encoding.
 */
function flattenRing(ring: number[][]): number[] {
  const flat: number[] = [];
  for (const v of ring) {
    if (typeof v[0] !== 'number' || typeof v[1] !== 'number') continue;
    if (!Number.isFinite(v[0]) || !Number.isFinite(v[1])) continue;
    flat.push(v[0], v[1]);
  }
  return flat;
}

/**
 * True when a ring's first and last vertices are the same point by VALUE
 * (`[lon,lat]`). GeoJSON rings may or may not repeat the closing vertex; comparing
 * coordinates (not array identity) avoids appending a duplicate closing point to a
 * ring that is already closed.
 */
function ringIsClosed(ring: number[][]): boolean {
  if (ring.length < 2) return false;
  const first = ring[0]!;
  const last = ring[ring.length - 1]!;
  return first[0] === last[0] && first[1] === last[1];
}

/**
 * Build the fill polygon + outline polyline entities for one airspace. The fill
 * is a ground-classification polygon; the outline is a ground-clamped polyline of
 * the outer ring (clamped polygon outlines are not rendered by Cesium, so a
 * polyline guarantees a visible boundary). Returns an empty array for degenerate
 * geometry (outer ring with fewer than 3 valid vertices).
 */
function buildAirspaceEntities(
  v: CesiumViewer,
  airspace: Airspace,
  opacityRef: { current: number },
): Entity[] {
  const rings = airspace.geometry.coordinates;
  const outer = rings[0];
  if (!outer || outer.length < 3) return [];

  const outerFlat = flattenRing(outer);
  if (outerFlat.length < 6) return [];

  const outerPositions = Cartesian3.fromDegreesArray(outerFlat);
  const holes = rings
    .slice(1)
    .map((ring) => {
      const flat = flattenRing(ring);
      return flat.length >= 6 ? new PolygonHierarchy(Cartesian3.fromDegreesArray(flat)) : null;
    })
    .filter((h): h is PolygonHierarchy => h !== null);

  const base = BASE_COLORS[classifyAirspace(airspace)];
  const out: Entity[] = [];

  // Fill: per-frame alpha from the opacity slider via CallbackProperty (so the
  // slider never rebuilds entities). Wrapped in ColorMaterialProperty (a bare
  // CallbackProperty as `material` would crash — no getType).
  const fillMaterial = new ColorMaterialProperty(
    new CallbackProperty(() => base.withAlpha(opacityRef.current), false),
  );

  const fill = v.entities.add({
    id: `${FILL_PREFIX}${airspace.id}`,
    polygon: {
      hierarchy: new PolygonHierarchy(outerPositions, holes),
      material: fillMaterial,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      classificationType: ClassificationType.BOTH,
    },
  });
  out.push(fill);

  // Outline: ground-clamped polyline of the outer ring (a closed loop).
  const outlinePositions = Cartesian3.fromDegreesArray(
    flattenRing(ringIsClosed(outer) ? outer : [...outer, outer[0]!]),
  );
  const outline = v.entities.add({
    id: `${OUTLINE_PREFIX}${airspace.id}`,
    polyline: {
      positions: outlinePositions,
      width: OUTLINE_WIDTH,
      material: new ColorMaterialProperty(
        new CallbackProperty(() => base.withAlpha(Math.min(1, opacityRef.current + 0.5)), false),
      ),
      clampToGround: true,
      classificationType: ClassificationType.BOTH,
    },
  });
  out.push(outline);

  return out;
}
