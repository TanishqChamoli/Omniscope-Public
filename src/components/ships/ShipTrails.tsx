/**
 * ShipTrails — gradient polyline trails behind moving vessels.
 *
 * ### Performance approach (per-entity Primitive with per-vertex colors)
 *
 * The previous implementation created **one `Polyline` per trail segment**,
 * resulting in up to 179 Polylines per vessel and 179,000+ objects for 1,000
 * ships — rebuilt from scratch every 5 seconds.  This component now creates
 * **one `GeometryInstance` per vessel**, all bundled into a single `Primitive`
 * with `PolylineColorAppearance`.  Per-vertex `Color` arrays give the amber
 * gradient (oldest = pale transparent gold, newest = vivid amber #f59e0b)
 * via GPU interpolation between vertices.
 *
 * Object count: O(N) instead of O(N × segments).
 * For 1,000 ships (180-pt trails): ~1,000 GeometryInstances vs ~179,000 Polylines.
 *
 * ### Trail data
 * Trails come from the backend (via {@link useShipTrailsPolling}): one sample
 * per vessel per 60-second bucket, oldest→newest.  Points are capped at
 * {@link MAX_TRAIL_PTS} via every-Nth decimation before geometry is built —
 * 180 raw points → ≤ 50 vertices, a further 3.6× size reduction.
 *
 * ### Rebuild strategy
 * The Primitive is rebuilt (destroy old → create new) whenever the ship trail
 * buffer, ships map, or type filter changes.  At the AIS poll cadence (5 s),
 * this is: destroy 1 Primitive, build 1 Primitive with N GeometryInstances.
 * No per-entity object explosion.
 *
 * ### Filters
 * Trails are only rendered when both `shipsEnabled` and `globalShipTrailsEnabled`
 * are true.  Per-type `shipTypeFilters` is respected.
 *
 * Mount inside <ResiumViewer> (Globe.tsx), as a sibling of <ShipLayer />.
 */

import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Primitive,
  GeometryInstance,
  PolylineGeometry,
  PolylineColorAppearance,
  Color,
  Cartesian3,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useShipsStore } from '@/store/useShipsStore';
import type { ShipTrailPoint } from '@/store/useShipsStore';
import type { Ship } from '@/lib/ships/types';
import type { ShipType } from '@/lib/ships/types';
import { useShipTrailsPolling } from '@/lib/ships/useShipTrailsPolling';
import { shipTrailColorStop } from './shipTrailColors';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { requestRender } from '@/lib/cesium';
import { passesMinSpeed } from '@/lib/shared/trailSpeedFilter';

const TRAIL_WIDTH = 2;

/** Camera height (metres) above which trail polylines are sub-pixel; skip rebuild entirely. */
const TRAIL_MAX_CAMERA_HEIGHT_M = 5_000_000;

/**
 * Maximum trail points per vessel after decimation.
 * Ships arrive with up to 180 points (180 min / 60 s bucket).
 * Capping at 50 vertices reduces geometry 3.6× while keeping the shape
 * virtually indistinguishable at globe zoom.
 */
const MAX_TRAIL_PTS = 50;

/**
 * Downsample `pts` to at most `maxPts` via uniform every-Nth selection,
 * always preserving the first and last elements.
 */
function decimate<T>(pts: T[], maxPts: number): T[] {
  if (pts.length <= maxPts) return pts;
  const result: T[] = [];
  const step = (pts.length - 1) / (maxPts - 1);
  for (let i = 0; i < maxPts; i++) {
    result.push(pts[Math.round(i * step)]!);
  }
  return result;
}

export function ShipTrails() {
  const { viewer } = useCesium();
  const primitiveRef = useRef<Primitive | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const shipsEnabled = useShipsStore((s) => s.shipsEnabled);
  const globalShipTrailsEnabled = useShipsStore((s) => s.globalShipTrailsEnabled);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  useShipTrailsPolling();

  const cleanup = useCallback(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

    if (primitiveRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(primitiveRef.current);
      if (!primitiveRef.current.isDestroyed()) {
        primitiveRef.current.destroy();
      }
    }
    primitiveRef.current = null;
    requestRender(cesiumViewer);
  }, [viewer]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!shipsEnabled || !globalShipTrailsEnabled || isPlayback) {
      cleanup();
      return;
    }

    /**
     * Replace the existing Primitive with a freshly built one.
     *
     * Each vessel that passes the type filter gets one GeometryInstance
     * (one multi-point PolylineGeometry with per-vertex colors).  All
     * instances are batched into a single Primitive.
     */
    const rebuild = (
      trails: Map<string, ShipTrailPoint[]>,
      shipsMap: Map<string, Ship>,
      typeFilters: Record<ShipType, boolean>,
      minSpeed: number,
    ) => {
      if (cesiumViewer.isDestroyed()) return;

      // Altitude cull: at global/continental zoom trails are sub-pixel — skip geometry.
      if (cesiumViewer.camera.positionCartographic.height > TRAIL_MAX_CAMERA_HEIGHT_M) {
        if (primitiveRef.current) {
          cesiumViewer.scene.primitives.remove(primitiveRef.current);
          if (!primitiveRef.current.isDestroyed()) primitiveRef.current.destroy();
          primitiveRef.current = null;
        }
        requestRender(cesiumViewer);
        return;
      }

      if (primitiveRef.current) {
        cesiumViewer.scene.primitives.remove(primitiveRef.current);
        if (!primitiveRef.current.isDestroyed()) primitiveRef.current.destroy();
        primitiveRef.current = null;
      }

      const instances: GeometryInstance[] = [];

      trails.forEach((points, mmsi) => {
        const ship = shipsMap.get(mmsi);
        if (ship) {
          if (!typeFilters[ship.shipType]) return;
          // Mirror ShipLayer's min-speed filter so trails for filtered-out
          // (below-threshold) vessels are not rendered.
          if (!passesMinSpeed(ship.sog, minSpeed)) return;
        }

        const capped = decimate(points, MAX_TRAIL_PTS);
        const n = capped.length;
        if (n < 2) return;

        const positions: Cartesian3[] = [];
        const colors: Color[] = [];
        for (let i = 0; i < n; i++) {
          const pt = capped[i]!;
          const t = n > 1 ? i / (n - 1) : 1; // 0 = oldest, 1 = newest
          const [r, g, b, a] = shipTrailColorStop(t);
          positions.push(Cartesian3.fromDegrees(pt.lon, pt.lat, 0));
          colors.push(new Color(r / 255, g / 255, b / 255, a));
        }

        instances.push(
          new GeometryInstance({
            geometry: new PolylineGeometry({
              positions,
              colors,
              colorsPerVertex: true,
              width: TRAIL_WIDTH,
            }),
          }),
        );
      });

      if (instances.length === 0) {
        requestRender(cesiumViewer);
        return;
      }

      const primitive = new Primitive({
        geometryInstances: instances,
        appearance: new PolylineColorAppearance(),
        asynchronous: false,
      });
      cesiumViewer.scene.primitives.add(primitive);
      primitiveRef.current = primitive;
      requestRender(cesiumViewer);
    };

    const s = useShipsStore.getState();
    rebuild(s.shipTrailBuffer, s.ships, s.shipTypeFilters, s.minSpeedKnots);

    let prevTrails = s.shipTrailBuffer;
    let prevFilters = s.shipTypeFilters;
    let prevMinSpeed = s.minSpeedKnots;
    unsubscribeRef.current = useShipsStore.subscribe((state) => {
      // Guard: only rebuild when trail data, type filters, or the min-speed
      // threshold changed.
      // state.ships always gets a new Map reference on every AIS poll (upsertShips
      // calls `new Map()`), so tracking it would trigger a useless full rebuild every
      // 5 s even when no trail geometry actually changed.
      if (
        state.shipTrailBuffer !== prevTrails ||
        state.shipTypeFilters !== prevFilters ||
        state.minSpeedKnots !== prevMinSpeed
      ) {
        prevTrails = state.shipTrailBuffer;
        prevFilters = state.shipTypeFilters;
        prevMinSpeed = state.minSpeedKnots;
        rebuild(state.shipTrailBuffer, state.ships, state.shipTypeFilters, state.minSpeedKnots);
      }
    });

    // Re-evaluate altitude cull when zoom crosses the threshold (fires only on crossing).
    let prevCulled = cesiumViewer.camera.positionCartographic.height > TRAIL_MAX_CAMERA_HEIGHT_M;
    const onCameraChanged = () => {
      const nowCulled = cesiumViewer.camera.positionCartographic.height > TRAIL_MAX_CAMERA_HEIGHT_M;
      if (nowCulled !== prevCulled) {
        prevCulled = nowCulled;
        const st = useShipsStore.getState();
        rebuild(st.shipTrailBuffer, st.ships, st.shipTypeFilters, st.minSpeedKnots);
      }
    };
    cesiumViewer.camera.changed.addEventListener(onCameraChanged);

    return () => {
      if (!cesiumViewer.isDestroyed()) {
        cesiumViewer.camera.changed.removeEventListener(onCameraChanged);
      }
      cleanup();
    };
  }, [viewer, shipsEnabled, globalShipTrailsEnabled, isPlayback, cleanup]);

  return null;
}
