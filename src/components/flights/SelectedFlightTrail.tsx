/**
 * SelectedFlightTrail — the full position track of the currently-selected
 * aircraft, drawn as a single distinct amber polyline.
 *
 * Distinct from {@link FlightTrails} (the faded cyan trails behind ALL moving
 * aircraft): this renders ONE plane's longer history — sourced from
 * `/api/flights/history` via {@link useSelectedTrail} and controlled by the
 * inspector's "Show trail" toggle + length selector. It works independently of
 * the global trails overlay (the global flights layer may even be off).
 *
 * The head is kept connected to the live aircraft icon: a `clock.onTick`
 * listener re-projects the selected aircraft's current dead-reckoned position
 * every frame (the same interpolation {@link import('./FlightLayer').FlightLayer}
 * uses) and appends it as the newest vertex, so the amber line always reaches
 * the icon between 10s history refreshes.
 *
 * Like the cyan trails, the track is plotted on the ellipsoid (height 0) so it
 * aligns with the global trails' ground projection.
 *
 * Mount inside <ResiumViewer> (Globe.tsx), alongside <FlightLayer />.
 */

import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  PolylineCollection,
  Material,
  Color,
  Cartesian3,
  type Polyline,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useFlightsStore } from '@/store/useFlightsStore';
import type { Aircraft } from '@/lib/flights/types';
import { predictPosition, type PositionSnapshot } from './interpolation';
import { useSelectedTrail } from './useSelectedTrail';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { requestRender } from '@/lib/cesium';

// Amber (#f59e0b) — the selection accent; deliberately contrasts the cyan
// global trails so the selected plane's track reads as distinct.
const SELECTED_TRAIL_COLOR = Color.fromCssColorString('#f59e0b');
const SELECTED_TRAIL_WIDTH = 3;

/** Current live (interpolated) ground position of an aircraft, or null if it can't be projected. */
function liveLonLat(ac: Aircraft | undefined): { longitude: number; latitude: number } | null {
  if (!ac) return null;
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
  return { longitude: live.longitude, latitude: live.latitude };
}

export function SelectedFlightTrail() {
  const { viewer } = useCesium();
  const trail = useSelectedTrail();
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const collectionRef = useRef<PolylineCollection | null>(null);
  const polylineRef = useRef<Polyline | null>(null);
  const tickListenerRef = useRef<(() => void) | null>(null);
  // History points as ground Cartesians (oldest→newest), cached per rebuild so
  // the per-frame head update only re-projects the single live vertex.
  const baseRef = useRef<Cartesian3[]>([]);
  // R6 — persistent drawable array (history vertices + ONE reusable head vertex
  // mutated in place each frame) and the last head key, so the onTick neither
  // reallocates the array nor re-uploads the vertex buffer when the dead-
  // reckoned head hasn't moved (e.g. a stationary / zero-velocity aircraft).
  const positionsRef = useRef<Cartesian3[]>([]);
  const lastHeadKeyRef = useRef<string | null>(null);
  const materialRef = useRef<Material | null>(null);

  const cleanup = useCallback(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;

    if (tickListenerRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.clock.onTick.removeEventListener(tickListenerRef.current);
    }
    tickListenerRef.current = null;

    if (collectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(collectionRef.current);
      if (!collectionRef.current.isDestroyed()) {
        collectionRef.current.destroy();
      }
    }
    collectionRef.current = null;
    polylineRef.current = null;
    baseRef.current = [];
    positionsRef.current = [];
    lastHeadKeyRef.current = null;
    materialRef.current = null;
    requestRender(cesiumViewer);
  }, [viewer]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    // Nothing selected, toggle off, history not yet loaded, or in playback → no overlay.
    if (!trail || isPlayback) {
      cleanup();
      return;
    }

    const collection = new PolylineCollection();
    cesiumViewer.scene.primitives.add(collection);
    collectionRef.current = collection;
    materialRef.current = Material.fromType('Color', { color: SELECTED_TRAIL_COLOR });

    const hex = trail.hex;
    baseRef.current = trail.points.map((p) => Cartesian3.fromDegrees(p.longitude, p.latitude));
    // Persistent drawable array: every history vertex plus ONE reusable head
    // vertex (the last element) mutated in place each frame, instead of
    // allocating `[...base, head]` + a fresh Cartesian3 every tick (R6).
    positionsRef.current = [...baseRef.current, new Cartesian3()];
    lastHeadKeyRef.current = null;

    /**
     * Glue the trail head to the live (dead-reckoned) aircraft position.
     *
     * Mutates only the head vertex in place (5-arg `fromDegrees` result form)
     * and reassigns `polyline.positions` ONLY when the projected head actually
     * moved since the previous call — so a stationary / zero-velocity aircraft
     * triggers neither an allocation nor a GPU vertex re-upload. Falls back to
     * the history-only `baseRef` array when the aircraft is no longer tracked.
     */
    const syncToLive = () => {
      if (collection.isDestroyed()) return;
      const ac = useFlightsStore.getState().aircraft.get(hex);
      const head = liveLonLat(ac);

      // Live head present → history + head (needs ≥1 history point for ≥2 total).
      if (head && baseRef.current.length >= 1) {
        const positions = positionsRef.current;
        const key = `${head.longitude},${head.latitude}`;
        if (!polylineRef.current) {
          Cartesian3.fromDegrees(head.longitude, head.latitude, 0, undefined, positions[positions.length - 1]);
          polylineRef.current = collection.add({
            positions,
            width: SELECTED_TRAIL_WIDTH,
            material: materialRef.current,
            id: `selected-trail-${hex}`,
          });
          lastHeadKeyRef.current = key;
        } else if (lastHeadKeyRef.current !== key) {
          Cartesian3.fromDegrees(head.longitude, head.latitude, 0, undefined, positions[positions.length - 1]);
          // Same array reference; the setter still flags the polyline dirty.
          polylineRef.current.positions = positions;
          lastHeadKeyRef.current = key;
        }
        return;
      }

      // No live head → history-only (needs ≥2 history points).
      if (baseRef.current.length >= 2) {
        if (!polylineRef.current) {
          polylineRef.current = collection.add({
            positions: baseRef.current,
            width: SELECTED_TRAIL_WIDTH,
            material: materialRef.current,
            id: `selected-trail-${hex}`,
          });
          lastHeadKeyRef.current = 'base';
        } else if (lastHeadKeyRef.current !== 'base') {
          polylineRef.current.positions = baseRef.current;
          lastHeadKeyRef.current = 'base';
        }
        return;
      }

      // Fewer than 2 drawable points → nothing to show.
      if (polylineRef.current) {
        collection.remove(polylineRef.current);
        polylineRef.current = null;
        lastHeadKeyRef.current = null;
      }
    };

    syncToLive();

    // Keep the head glued to the icon every frame.
    const onTick = syncToLive;

    cesiumViewer.clock.onTick.addEventListener(onTick);
    tickListenerRef.current = onTick;

    return () => {
      cleanup();
    };
  }, [viewer, trail, isPlayback, cleanup]);

  return null;
}
