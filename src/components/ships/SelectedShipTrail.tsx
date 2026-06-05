/**
 * SelectedShipTrail — the full position track of the currently-selected
 * vessel, drawn as a single distinct amber polyline.
 *
 * Distinct from {@link ShipTrails} (the faded global trails behind ALL vessels):
 * this renders ONE ship's longer history — sourced from `/api/ships/history`
 * via {@link useSelectedShipTrail} and controlled by the inspector's
 * "Show trail" toggle + length selector.
 *
 * The head is kept connected to the live ship icon: a `clock.onTick` listener
 * re-reads the selected ship's current position from the store every frame
 * and appends it as the newest vertex, so the amber line always reaches the
 * icon between 10s history refreshes.
 *
 * The track is plotted at SHIP_HEIGHT_M so it aligns with ship billboards.
 *
 * Mount inside <ResiumViewer> (Globe.tsx), alongside <ShipLayer />.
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
import { useShipsStore } from '@/store/useShipsStore';
import { useSelectedShipTrail } from '@/lib/ships/useSelectedShipTrail';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { requestRender } from '@/lib/cesium';

// Amber (#f59e0b) — the selection accent, matching the flight selected trail.
const SELECTED_TRAIL_COLOR = Color.fromCssColorString('#f59e0b');
const SELECTED_TRAIL_WIDTH = 3;

/** Height offset (metres) applied to trail positions — matches ship billboards. */
const SHIP_HEIGHT_M = 50;

export function SelectedShipTrail() {
  const { viewer } = useCesium();
  const trail = useSelectedShipTrail();
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const collectionRef = useRef<PolylineCollection | null>(null);
  const polylineRef = useRef<Polyline | null>(null);
  const tickListenerRef = useRef<(() => void) | null>(null);
  // History points as Cartesians (oldest→newest), cached per rebuild so the
  // per-frame head update only re-projects the single live vertex.
  const baseRef = useRef<Cartesian3[]>([]);
  // R6 — persistent drawable array (history vertices + ONE reusable head vertex
  // that is mutated in place each frame) and the last head key, so the onTick
  // neither reallocates the array nor re-uploads the vertex buffer when the
  // selected ship hasn't moved since the previous frame.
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

    const mmsi = trail.mmsi;
    baseRef.current = trail.points.map((p) =>
      Cartesian3.fromDegrees(p.lon, p.lat, SHIP_HEIGHT_M),
    );
    // Persistent drawable array: every history vertex plus ONE reusable head
    // vertex (the last element) that is mutated in place each frame. Reusing
    // this single array — instead of allocating `[...base, head]` every tick —
    // is the R6 fix.
    positionsRef.current = [...baseRef.current, new Cartesian3()];
    lastHeadKeyRef.current = null;

    /**
     * Glue the trail head to the live ship position.
     *
     * Mutates only the head vertex (in place, via the 5-arg `fromDegrees`
     * result form) and reassigns `polyline.positions` ONLY when the head has
     * actually moved since the previous call — so a ship that is static between
     * 5 s AIS polls triggers neither an allocation nor a GPU vertex re-upload.
     * Falls back to the history-only `baseRef` array when the selected ship is
     * not currently in the store (e.g. panned out of the live set).
     */
    const syncToLive = () => {
      if (collection.isDestroyed()) return;
      const ship = useShipsStore.getState().ships.get(mmsi);

      // Live ship present → history + head (needs ≥1 history point for ≥2 total).
      if (ship && baseRef.current.length >= 1) {
        const positions = positionsRef.current;
        const key = `${ship.lon},${ship.lat}`;
        if (!polylineRef.current) {
          Cartesian3.fromDegrees(ship.lon, ship.lat, SHIP_HEIGHT_M, undefined, positions[positions.length - 1]);
          polylineRef.current = collection.add({
            positions,
            width: SELECTED_TRAIL_WIDTH,
            material: materialRef.current,
            id: `selected-ship-trail-${mmsi}`,
          });
          lastHeadKeyRef.current = key;
        } else if (lastHeadKeyRef.current !== key) {
          Cartesian3.fromDegrees(ship.lon, ship.lat, SHIP_HEIGHT_M, undefined, positions[positions.length - 1]);
          // Same array reference; the setter still flags the polyline dirty.
          polylineRef.current.positions = positions;
          lastHeadKeyRef.current = key;
        }
        return;
      }

      // No live ship → history-only (needs ≥2 history points).
      if (baseRef.current.length >= 2) {
        if (!polylineRef.current) {
          polylineRef.current = collection.add({
            positions: baseRef.current,
            width: SELECTED_TRAIL_WIDTH,
            material: materialRef.current,
            id: `selected-ship-trail-${mmsi}`,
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

    // Keep the head glued to the live position every frame.
    const onTick = syncToLive;

    cesiumViewer.clock.onTick.addEventListener(onTick);
    tickListenerRef.current = onTick;

    return () => {
      cleanup();
    };
  }, [viewer, trail, isPlayback, cleanup]);

  return null;
}
