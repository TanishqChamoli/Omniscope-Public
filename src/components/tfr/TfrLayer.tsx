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
import { useTfrStore } from '@/store/useTfrStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { fetchTfrWindow } from '@/lib/tfr/client';
import {
  TFR_COLORS,
  classifyTfr,
  hasGeometry,
  type TfrCategory,
  type TfrGeometry,
  type TfrRecord,
} from '@/lib/tfr/types';
import { requestRender } from '@/lib/cesium';

const OUTLINE_WIDTH = 2;
/** Debounce window for playback scrubbing — avoids hammering the proxy on rapid drag. */
const PLAYBACK_DEBOUNCE_MS = 350;

/** Cesium entity-id prefixes so a picked entity maps back to its TFR notam_id. */
const FILL_PREFIX = 'tfr-fill::';
const OUTLINE_PREFIX = 'tfr-outline::';

const BASE_COLORS: Record<TfrCategory, Color> = {
  security: Color.fromCssColorString(TFR_COLORS.security),
  hazard: Color.fromCssColorString(TFR_COLORS.hazard),
  vip: Color.fromCssColorString(TFR_COLORS.vip),
  sport: Color.fromCssColorString(TFR_COLORS.sport),
  other: Color.fromCssColorString(TFR_COLORS.other),
};

/**
 * One ring-set extracted from a GeoJSON `Polygon` or one sub-polygon of a
 * `MultiPolygon`: an outer ring plus any inner holes.
 */
interface PolygonRings {
  outer: number[][];
  holes: number[][][];
}

/**
 * Flatten a GeoJSON ring (`[lon,lat(,alt)][]`) into `[lon,lat,lon,lat,…]`.
 * Cesium's `Cartesian3.fromDegreesArray` consumes this flat encoding.
 */
function flattenRing(ring: number[][]): number[] {
  const flat: number[] = [];
  for (const v of ring) {
    if (typeof v[0] !== 'number' || typeof v[1] !== 'number') continue;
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
 * Extract the renderable polygons from a TFR `geometry`, supporting both
 * `Polygon` and `MultiPolygon` GeoJSON shapes. Rings with fewer than three
 * vertices are dropped (Cesium can't draw a degenerate polygon). Returns an
 * empty array for any unsupported / malformed geometry.
 */
function extractPolygonRings(geometry: TfrGeometry | null): PolygonRings[] {
  if (!geometry) return [];

  if (geometry.type === 'Polygon') {
    const rings = geometry.coordinates as unknown;
    if (!Array.isArray(rings) || rings.length === 0) return [];
    const outer = rings[0] as unknown;
    if (!Array.isArray(outer) || outer.length < 3) return [];
    const holes = (rings.slice(1) as unknown[])
      .filter((r): r is number[][] => Array.isArray(r) && r.length >= 3) as number[][][];
    return [{ outer: outer as number[][], holes }];
  }

  if (geometry.type === 'MultiPolygon') {
    const polys = geometry.coordinates as unknown;
    if (!Array.isArray(polys)) return [];
    const out: PolygonRings[] = [];
    for (const poly of polys) {
      if (!Array.isArray(poly) || poly.length === 0) continue;
      const outer = poly[0] as unknown;
      if (!Array.isArray(outer) || outer.length < 3) continue;
      const holes = (poly.slice(1) as unknown[])
        .filter((r): r is number[][] => Array.isArray(r) && r.length >= 3) as number[][][];
      out.push({ outer: outer as number[][], holes });
    }
    return out;
  }

  return [];
}

/**
 * TfrLayer — renders Temporary Flight Restrictions as ground-draped translucent
 * polygons (colored by category) with a clamped outline.
 *
 * Dynamic dataset that bridges live + playback in a single component:
 * - **LIVE mode**: data is owned by {@link useTfrPolling} (mounted in App.tsx),
 *   which writes the active set into {@link useTfrStore} every 5 minutes. This
 *   layer just renders whatever is in the store.
 * - **PLAYBACK mode**: this layer subscribes to the playback cursor and fetches
 *   `/api/tfr/window?t=<currentTime>` (debounced) on each scrub, writing the
 *   windowed result into the store via `_ingestTfrs`. The polling hook is
 *   gated to `mode === 'live'` so the two writers never race.
 *
 * Geometry handling: TFRs from the FAA list often arrive without a parsable
 * shape (`geometry: null`); those are silently skipped (still counted in the
 * store). Both `Polygon` and `MultiPolygon` GeoJSON types are supported. Each
 * sub-polygon yields one fill entity + one outline polyline (clamped polygon
 * outlines aren't rendered by Cesium, so a polyline guarantees a visible edge).
 *
 * Opacity is wired through a `CallbackProperty` so the slider never rebuilds
 * the (potentially many) entities. Click selects the picked TFR (opens the
 * inspector); clicking blank space clears the selection.
 */
export function TfrLayer() {
  const { viewer } = useCesium();

  // notam_id → list of entities (one fill + one outline per sub-polygon)
  const entityMapRef = useRef<Map<string, Entity[]>>(new Map());
  const unsubStoreRef = useRef<(() => void) | null>(null);
  const unsubPlaybackRef = useRef<(() => void) | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const opacityRef = useRef(useTfrStore.getState().opacity);

  // Playback fetch coordination
  const fetchSeqRef = useRef(0);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playbackAbortRef = useRef<AbortController | null>(null);
  const lastFetchedTimeRef = useRef<number | null>(null);

  const tfrEnabled = useTfrStore((s) => s.tfrEnabled);

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

    if (unsubStoreRef.current) {
      unsubStoreRef.current();
      unsubStoreRef.current = null;
    }
    if (unsubPlaybackRef.current) {
      unsubPlaybackRef.current();
      unsubPlaybackRef.current = null;
    }
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (playbackAbortRef.current) {
      playbackAbortRef.current.abort();
      playbackAbortRef.current = null;
    }
    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }
    if (v && !v.isDestroyed()) {
      entityMapRef.current.forEach((list) => {
        for (const e of list) v.entities.remove(e);
      });
      requestRender(v);
    }
    entityMapRef.current.clear();
    lastFetchedTimeRef.current = null;
  }, [viewer]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!tfrEnabled) {
      cleanup();
      return;
    }

    // ── Render-side: diff store.tfrs against live entity map ───────────────
    const sync = () => {
      if (v.isDestroyed()) return;
      opacityRef.current = useTfrStore.getState().opacity;

      const { tfrs } = useTfrStore.getState();
      const wantedIds = new Set<string>();

      for (const tfr of tfrs) {
        if (!hasGeometry(tfr)) continue;
        wantedIds.add(tfr.notam_id);
        if (entityMapRef.current.has(tfr.notam_id)) continue;
        const entities = createTfrEntities(v, tfr, opacityRef);
        if (entities.length > 0) {
          entityMapRef.current.set(tfr.notam_id, entities);
        }
      }

      const toRemove: string[] = [];
      entityMapRef.current.forEach((list, id) => {
        if (!wantedIds.has(id)) {
          for (const e of list) v.entities.remove(e);
          toRemove.push(id);
        }
      });
      for (const id of toRemove) entityMapRef.current.delete(id);

      requestRender(v);
    };

    sync();
    unsubStoreRef.current = useTfrStore.subscribe(sync);

    // ── Playback windowing: refetch on cursor scrub (debounced) ────────────
    const triggerPlaybackFetch = (t: number, immediate: boolean) => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current);
      const fire = () => {
        // Re-check mode at fire time (race guard for mode flip during debounce).
        if (usePlaybackStore.getState().mode !== 'playback') return;
        if (!useTfrStore.getState().tfrEnabled) return;

        if (playbackAbortRef.current) playbackAbortRef.current.abort();
        const ac = new AbortController();
        playbackAbortRef.current = ac;
        const seq = ++fetchSeqRef.current;

        useTfrStore.getState()._setLoading(true);
        fetchTfrWindow(t, ac.signal)
          .then((rows) => {
            // Stale-guard: superseded by a newer fetch, mode flipped, or torn down.
            if (seq !== fetchSeqRef.current) return;
            if (usePlaybackStore.getState().mode !== 'playback') return;
            if (!useTfrStore.getState().tfrEnabled) return;
            lastFetchedTimeRef.current = t;
            useTfrStore.getState()._ingestTfrs(rows);
          })
          .catch(() => {
            if (seq !== fetchSeqRef.current) return;
            useTfrStore.getState()._setLoading(false);
          });
      };
      if (immediate) {
        fire();
      } else {
        debounceTimerRef.current = setTimeout(fire, PLAYBACK_DEBOUNCE_MS);
      }
    };

    // Bootstrap if we mount in playback mode (or the layer is enabled in playback).
    if (usePlaybackStore.getState().mode === 'playback') {
      triggerPlaybackFetch(usePlaybackStore.getState().currentTime, true);
    }

    unsubPlaybackRef.current = usePlaybackStore.subscribe((next, prev) => {
      // Mode flips
      if (next.mode !== prev.mode) {
        if (next.mode === 'playback') {
          triggerPlaybackFetch(next.currentTime, true);
        } else {
          // Switched to live: cancel any pending playback fetch; the polling hook
          // will refill the store with the live active set on its next tick.
          if (debounceTimerRef.current) {
            clearTimeout(debounceTimerRef.current);
            debounceTimerRef.current = null;
          }
          if (playbackAbortRef.current) {
            playbackAbortRef.current.abort();
            playbackAbortRef.current = null;
          }
          fetchSeqRef.current++;
          lastFetchedTimeRef.current = null;
        }
        return;
      }
      // Cursor scrub while in playback
      if (next.mode === 'playback' && next.currentTime !== prev.currentTime) {
        triggerPlaybackFetch(next.currentTime, false);
      }
    });

    // ── Click handler: select picked TFR (opens inspector) ─────────────────
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const id = picked.id.id;
          if (
            typeof id === 'string' &&
            (id.startsWith(FILL_PREFIX) || id.startsWith(OUTLINE_PREFIX))
          ) {
            const after = id.slice(id.indexOf('::') + 2);
            const sepIdx = after.indexOf('::');
            const notamId = sepIdx >= 0 ? after.slice(0, sepIdx) : after;
            useTfrStore.getState().setSelectedId(notamId);
            return;
          }
        }
        if (useTfrStore.getState().selectedId !== null) {
          useTfrStore.getState().setSelectedId(null);
        }
      } catch {
        // Ignore pick errors during scene morphs.
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, tfrEnabled, cleanup]);

  return null;
}

/**
 * Build the fill polygon + outline polyline entities for a single TFR. A
 * MultiPolygon yields multiple sub-polygons; each is rendered as a separate
 * entity pair so picking on any sub-polygon resolves to the parent TFR.
 */
function createTfrEntities(
  v: CesiumViewer,
  tfr: TfrRecord,
  opacityRef: { current: number },
): Entity[] {
  const polys = extractPolygonRings(tfr.geometry);
  if (polys.length === 0) return [];

  const base = BASE_COLORS[classifyTfr(tfr.type)];
  const entities: Entity[] = [];

  for (let i = 0; i < polys.length; i++) {
    const { outer, holes } = polys[i]!;

    const outerFlat = flattenRing(outer);
    if (outerFlat.length < 6) continue;
    const outerPositions = Cartesian3.fromDegreesArray(outerFlat);
    const holeHierarchies = holes
      .map((ring) => {
        const flat = flattenRing(ring);
        if (flat.length < 6) return null;
        return new PolygonHierarchy(Cartesian3.fromDegreesArray(flat));
      })
      .filter((h): h is PolygonHierarchy => h !== null);

    const fillMaterial = new ColorMaterialProperty(
      new CallbackProperty(() => base.withAlpha(opacityRef.current), false),
    );

    const fill = v.entities.add({
      id: `${FILL_PREFIX}${tfr.notam_id}::${i}`,
      polygon: {
        hierarchy: new PolygonHierarchy(outerPositions, holeHierarchies),
        material: fillMaterial,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        classificationType: ClassificationType.BOTH,
      },
    });
    entities.push(fill);

    // Outline: ground-clamped polyline of the outer ring (closed loop).
    const closed = ringIsClosed(outer) ? outer : [...outer, outer[0]!];
    const outlinePositions = Cartesian3.fromDegreesArray(flattenRing(closed));

    const outline = v.entities.add({
      id: `${OUTLINE_PREFIX}${tfr.notam_id}::${i}`,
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
    entities.push(outline);
  }

  return entities;
}
