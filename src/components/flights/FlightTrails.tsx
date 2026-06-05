/**
 * FlightTrails — gradient polyline trails behind moving aircraft.
 *
 * ### Performance approach (per-entity Primitive with per-vertex colors)
 *
 * Instead of creating one `Polyline` object **per trail segment** (which caused
 * up to 28,000 separate Polyline objects for 7,000 aircraft), we now create
 * **one `GeometryInstance` per aircraft**, bundled into a single `Primitive`
 * with `PolylineColorAppearance`.  Per-vertex `Color` arrays preserve the
 * original cyan gradient (oldest = pale transparent, newest = vivid opaque)
 * via GPU-interpolated colors between vertices.
 *
 * Object count: O(N) instead of O(N × segments).
 * For 7,000 aircraft: ~7,000 GeometryInstances in 1 Primitive vs ~28,000 Polylines.
 *
 * ### Trail data
 * Trails come from the backend (via {@link useTrailsPolling}): one sample
 * point per aircraft per 30-minute bucket, oldest→newest.  The live dead-
 * reckoned head is appended so the trail meets the icon with no gap.  Points
 * are capped at {@link MAX_TRAIL_PTS} via every-Nth decimation — at 4 backend
 * points + 1 live head this cap is never reached for flights, but the helper
 * is cheap and guards against future density increases.
 *
 * ### Rebuild strategy
 * The Primitive is rebuilt (destroy old → create new) whenever the trail
 * buffer, aircraft map, or type filter changes.  This happens at the poll
 * cadence (~10–15 s), NOT every animation frame.  `asynchronous: false`
 * ensures the geometry compiles synchronously so the new trails appear
 * instantly without a 1-frame gap.
 *
 * ### Filters
 * Trails are only rendered when both `flightsEnabled` and `globalTrailsEnabled`
 * are true.  Per-category `flightTypeFilter` is respected.
 *
 * Mount inside <ResiumViewer> (Globe.tsx), alongside <FlightLayer />.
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
import { useFlightsStore } from '@/store/useFlightsStore';
import type { Aircraft, Trail, TrailPoint } from '@/lib/flights/types';
import type { FlightTypeFilter } from '@/lib/flights/category';
import { classifyFromDbFlags } from '@/lib/flights/category';
import { predictPosition, type PositionSnapshot } from './interpolation';
import { useTrailsPolling } from '@/lib/flights/useTrailsPolling';
import { trailColorStop } from './trailColors';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { requestRender } from '@/lib/cesium';
import { passesMinSpeed, velocityMsToKnots } from '@/lib/shared/trailSpeedFilter';

const TRAIL_WIDTH = 2;

/** Camera height (metres) above which trail polylines are sub-pixel; skip rebuild entirely. */
const TRAIL_MAX_CAMERA_HEIGHT_M = 5_000_000;

/**
 * Maximum trail points per aircraft after decimation.
 * Flights arrive with ≤ 5 points (4 backend + 1 live head) so this cap is
 * never reached today; it guards against future density increases.
 */
const MAX_TRAIL_PTS = 50;

/**
 * Project the aircraft's current live position using the same dead-reckoning
 * interpolation FlightLayer uses for its icon, so the trail head meets the
 * aircraft icon with no visual gap.
 */
function liveHeadPoint(ac: Aircraft): TrailPoint {
  const snapshot: PositionSnapshot = {
    latitude: ac.latitude,
    longitude: ac.longitude,
    altitude: ac.altitudeM,
    velocity: ac.velocityMS,
    heading: ac.heading,
    verticalRate: ac.verticalRateMS,
    timestamp: ac.lastContact * 1000,
  };
  const live = predictPosition(snapshot, Date.now());
  return { ts: Date.now(), latitude: live.latitude, longitude: live.longitude };
}

/**
 * Downsample `pts` to at most `maxPts` via uniform every-Nth selection,
 * always preserving the first and last elements (trail start and live head).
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

export function FlightTrails() {
  const { viewer } = useCesium();
  const primitiveRef = useRef<Primitive | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const globalTrailsEnabled = useFlightsStore((s) => s.globalTrailsEnabled);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  // Activate the 30-s backend trail polling while trails are enabled.
  useTrailsPolling();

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

    if (!flightsEnabled || !globalTrailsEnabled || isPlayback) {
      cleanup();
      return;
    }

    /**
     * Replace the existing Primitive with a freshly built one.
     *
     * Each aircraft that passes the type filter gets one GeometryInstance
     * (one multi-point PolylineGeometry with per-vertex colors).  All
     * instances are batched into a single Primitive — O(1) GPU draw call.
     */
    const rebuild = (
      trails: Map<string, Trail>,
      aircraftMap: Map<string, Aircraft>,
      typeFilter: FlightTypeFilter,
      minGroundSpeed: number,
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

      // Atomically replace the primitive.
      if (primitiveRef.current) {
        cesiumViewer.scene.primitives.remove(primitiveRef.current);
        if (!primitiveRef.current.isDestroyed()) primitiveRef.current.destroy();
        primitiveRef.current = null;
      }

      const instances: GeometryInstance[] = [];

      trails.forEach((trail, hex) => {
        const category = classifyFromDbFlags(trail.dbFlags);
        if (!typeFilter[category]) return;

        const ac = aircraftMap.get(hex);
        // Mirror FlightLayer's min-ground-speed filter so trails for filtered-out
        // (below-threshold) aircraft are not rendered. velocityMS is m/s; null is
        // treated as 0 kts. Only applies when the aircraft is in the store (the
        // only source of live speed); trails for panned-away aircraft are
        // unaffected, exactly as their billboards are.
        if (ac && !passesMinSpeed(velocityMsToKnots(ac.velocityMS), minGroundSpeed)) return;
        const full: TrailPoint[] = ac ? [...trail.points, liveHeadPoint(ac)] : trail.points;
        const capped = decimate(full, MAX_TRAIL_PTS);
        const n = capped.length;
        if (n < 2) return;

        const positions: Cartesian3[] = [];
        const colors: Color[] = [];
        for (let i = 0; i < n; i++) {
          const pt = capped[i]!;
          const t = n > 1 ? i / (n - 1) : 1; // 0 = oldest, 1 = newest
          const [r, g, b, a] = trailColorStop(t);
          positions.push(Cartesian3.fromDegrees(pt.longitude, pt.latitude, 0));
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

    const s = useFlightsStore.getState();
    rebuild(s.trailBuffer, s.aircraft, s.flightTypeFilter, s.minGroundSpeedKts);

    let prevTrails = s.trailBuffer;
    let prevFilter = s.flightTypeFilter;
    let prevMinSpeed = s.minGroundSpeedKts;
    unsubscribeRef.current = useFlightsStore.subscribe((state) => {
      // Guard: only rebuild when trail DATA, the type filter, or the
      // min-ground-speed threshold changed.
      // state.aircraft gets a NEW Map reference whenever any aircraft moves
      // (essentially every ~5 s poll), so tracking it would force a useless
      // full-geometry rebuild every poll even though trail data (trailBuffer)
      // only changes every ~30 s. Mirrors ShipTrails (which deliberately does
      // not track the ships ref). The dead-reckoned live head is therefore
      // refreshed at the 30 s trail-poll cadence — the sanctioned tradeoff in
      // R3 of the perf audit (the batched Primitive's vertices are immutable
      // once built, so per-frame head mutation isn't possible here anyway).
      if (
        state.trailBuffer !== prevTrails ||
        state.flightTypeFilter !== prevFilter ||
        state.minGroundSpeedKts !== prevMinSpeed
      ) {
        prevTrails = state.trailBuffer;
        prevFilter = state.flightTypeFilter;
        prevMinSpeed = state.minGroundSpeedKts;
        rebuild(state.trailBuffer, state.aircraft, state.flightTypeFilter, state.minGroundSpeedKts);
      }
    });

    // Re-evaluate altitude cull when zoom crosses the threshold (fires only on crossing).
    let prevCulled = cesiumViewer.camera.positionCartographic.height > TRAIL_MAX_CAMERA_HEIGHT_M;
    const onCameraChanged = () => {
      const nowCulled = cesiumViewer.camera.positionCartographic.height > TRAIL_MAX_CAMERA_HEIGHT_M;
      if (nowCulled !== prevCulled) {
        prevCulled = nowCulled;
        const st = useFlightsStore.getState();
        rebuild(st.trailBuffer, st.aircraft, st.flightTypeFilter, st.minGroundSpeedKts);
      }
    };
    cesiumViewer.camera.changed.addEventListener(onCameraChanged);

    return () => {
      if (!cesiumViewer.isDestroyed()) {
        cesiumViewer.camera.changed.removeEventListener(onCameraChanged);
      }
      cleanup();
    };
  }, [viewer, flightsEnabled, globalTrailsEnabled, isPlayback, cleanup]);

  return null;
}
