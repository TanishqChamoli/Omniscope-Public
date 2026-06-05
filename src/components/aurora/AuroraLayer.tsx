import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  PointPrimitiveCollection,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useAuroraStore } from '@/store/useAuroraStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { auroraRgb, type AuroraPoint } from '@/lib/aurora/types';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

const MIN_PX = 3;
const MAX_PX = 7;

/** Point size scales with probability so the oval core reads brighter/denser. */
function pixelSizeFor(probability: number): number {
  const p = Math.max(0, Math.min(100, probability)) / 100;
  return MIN_PX + (MAX_PX - MIN_PX) * p;
}

/**
 * AuroraLayer — renders the NOAA OVATION auroral oval as a translucent point
 * field colored by probability (green → amber → red).
 *
 * Points come pre-filtered (probability ≥ MIN_AURORA_PROBABILITY) from the store,
 * keeping the batched {@link PointPrimitiveCollection} bounded to the visible
 * oval. A finite `disableDepthTestDistance` lets near-side points show through
 * terrain micro-geometry while the globe still occludes the far side.
 *
 * Live-only: the layer tears down (and stays dark) in playback mode, with a
 * race-window guard in the store subscription mirroring LightningLayer.
 */
export function AuroraLayer() {
  const { viewer } = useCesium();
  const collectionRef = useRef<PointPrimitiveCollection | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const lastPointsRef = useRef<AuroraPoint[] | null>(null);

  const auroraEnabled = useAuroraStore((s) => s.auroraEnabled);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');
  const opacity = useAuroraStore((s) => s.opacity);

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;
    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }
    if (collectionRef.current && v && !v.isDestroyed()) {
      v.scene.primitives.remove(collectionRef.current);
      if (!collectionRef.current.isDestroyed()) collectionRef.current.destroy();
    }
    collectionRef.current = null;
    lastPointsRef.current = null;
    requestRender(v);
  }, [viewer]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!auroraEnabled || isPlayback) {
      cleanup();
      return;
    }

    const collection = new PointPrimitiveCollection();
    v.scene.primitives.add(collection);
    collectionRef.current = collection;

    const sync = () => {
      if (v.isDestroyed() || collection.isDestroyed()) return;

      // Race-window guard: stay dark if playback activated before cleanup ran.
      if (usePlaybackStore.getState().mode === 'playback') {
        collection.removeAll();
        lastPointsRef.current = null;
        requestRender(v);
        return;
      }

      const { points, opacity: op } = useAuroraStore.getState();
      if (points === lastPointsRef.current) {
        requestRender(v);
        return;
      }
      lastPointsRef.current = points;
      collection.removeAll();
      for (const p of points) {
        const { red, green, blue } = auroraRgb(p.probability);
        collection.add({
          position: Cartesian3.fromDegrees(p.lon, p.lat, 0),
          pixelSize: pixelSizeFor(p.probability),
          color: new Color(red, green, blue, op),
          disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
        });
      }
      requestRender(v);
    };

    sync();
    unsubscribeRef.current = useAuroraStore.subscribe(sync);

    return () => {
      cleanup();
    };
  }, [viewer, auroraEnabled, isPlayback, cleanup]);

  // Opacity → update alpha in place (no rebuild of the point field).
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;
    const collection = collectionRef.current;
    if (!collection || collection.isDestroyed()) return;
    for (let i = 0; i < collection.length; i++) {
      const pt = collection.get(i);
      const c = pt.color;
      pt.color = new Color(c.red, c.green, c.blue, opacity);
    }
    requestRender(v);
  }, [viewer, opacity]);

  return null;
}
