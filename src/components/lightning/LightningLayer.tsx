import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  PointPrimitive,
  PointPrimitiveCollection,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useLightningStore } from '@/store/useLightningStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import {
  type ActiveStrike,
  fadeAlpha,
  isExpired,
  LIGHTNING_CORE_RGB,
  LIGHTNING_OUTLINE_RGB,
  LIGHTNING_MAX_PX,
  LIGHTNING_MIN_PX,
} from '@/lib/lightning/types';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

/** Outline (halo) is drawn at half the core's alpha for a soft glow. */
const OUTLINE_ALPHA_FACTOR = 0.5;
const OUTLINE_WIDTH = 1.5;

// Scratch colours reused across all points every frame — the PointPrimitive
// colour setter clones the value into the primitive's internal colour, so a
// single shared instance avoids per-point, per-frame allocation during the fade.
const scratchCore = new Color(
  LIGHTNING_CORE_RGB.red,
  LIGHTNING_CORE_RGB.green,
  LIGHTNING_CORE_RGB.blue,
  1,
);
const scratchOutline = new Color(
  LIGHTNING_OUTLINE_RGB.red,
  LIGHTNING_OUTLINE_RGB.green,
  LIGHTNING_OUTLINE_RGB.blue,
  1,
);

/** Drive a point's colour, halo, and size from its fade progress at `now`. */
function applyFlash(point: PointPrimitive, bornAt: number, now: number, opacity: number): void {
  const a = fadeAlpha(bornAt, now); // 1 → 0, eased
  scratchCore.alpha = a * opacity;
  point.color = scratchCore;
  scratchOutline.alpha = a * opacity * OUTLINE_ALPHA_FACTOR;
  point.outlineColor = scratchOutline;
  // Collapse the flash inward as it fades for a snappier "spark" look.
  point.pixelSize = LIGHTNING_MIN_PX + (LIGHTNING_MAX_PX - LIGHTNING_MIN_PX) * a;
}

/**
 * LightningLayer — renders ephemeral lightning strikes as brief bright flashes
 * on the globe.
 *
 * Each strike is a single point in a batched {@link PointPrimitiveCollection}
 * (electric cyan-white core + cyan halo) whose alpha + size ramp to zero over
 * `LIGHTNING_FADE_MS`, after which the point is removed. The fade is driven by a
 * `clock.onTick` listener that mutates each point's colour/size in place and
 * calls `requestRender` only while flashes are alive — so the scene returns to
 * idle on-demand rendering once everything has faded (`requestRenderMode`-safe).
 *
 * Live-only: the layer tears down (and stays dark) in playback mode, and a
 * race-window guard in the store subscription clears the collection if a poll
 * lands while playback is activating but React's cleanup has not yet fired.
 */
export function LightningLayer() {
  const { viewer } = useCesium();
  const collectionRef = useRef<PointPrimitiveCollection | null>(null);
  const pointMapRef = useRef<Map<string, { point: PointPrimitive; bornAt: number }>>(new Map());
  const tickListenerRef = useRef<(() => void) | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const lightningEnabled = useLightningStore((s) => s.lightningEnabled);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

    if (tickListenerRef.current && v && !v.isDestroyed()) {
      v.clock.onTick.removeEventListener(tickListenerRef.current);
    }
    tickListenerRef.current = null;

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

    if (collectionRef.current && v && !v.isDestroyed()) {
      v.scene.primitives.remove(collectionRef.current);
      if (!collectionRef.current.isDestroyed()) {
        collectionRef.current.destroy();
      }
    }
    collectionRef.current = null;
    pointMapRef.current.clear();
    requestRender(v);
  }, [viewer]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!lightningEnabled || isPlayback) {
      cleanup();
      return;
    }

    const collection = new PointPrimitiveCollection();
    v.scene.primitives.add(collection);
    collectionRef.current = collection;
    const pointMap = pointMapRef.current;

    // Add points for newly-arrived strikes. Removal is driven by fade-expiry in
    // the onTick loop, not here, so a poll only ever introduces new flashes.
    const syncStrikes = () => {
      if (v.isDestroyed() || collection.isDestroyed()) return;

      // Race-window guard: a poll/ingest may fire while playback is activating
      // but before this effect's cleanup runs — stay dark in playback.
      if (usePlaybackStore.getState().mode === 'playback') {
        collection.removeAll();
        pointMap.clear();
        requestRender(v);
        return;
      }

      const { strikes, opacity } = useLightningStore.getState();
      const now = Date.now();

      for (const strike of strikes as ActiveStrike[]) {
        if (pointMap.has(strike.id)) continue;
        if (isExpired(strike.bornAt, now)) continue; // born already-dead (first-poll history)
        const point = collection.add({
          position: Cartesian3.fromDegrees(strike.lon, strike.lat, 0),
          pixelSize: LIGHTNING_MAX_PX,
          color: scratchCore,
          outlineColor: scratchOutline,
          outlineWidth: OUTLINE_WIDTH,
          // Disable depth test near the camera so terrain micro-geometry doesn't
          // hide near-side flashes; re-enable at distance so far-side flashes are
          // correctly occluded by the globe's bulk.
          disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
        });
        applyFlash(point, strike.bornAt, now, opacity);
        pointMap.set(strike.id, { point, bornAt: strike.bornAt });
      }

      requestRender(v);
    };

    syncStrikes();
    unsubscribeRef.current = useLightningStore.subscribe(syncStrikes);

    // Per-frame fade. clock.onTick fires every animation frame even under
    // requestRenderMode; we only requestRender while flashes are alive, so the
    // scene idles once the last point has faded out.
    const onTick = () => {
      if (collection.isDestroyed()) return;
      if (pointMap.size === 0) return; // idle no-op

      const now = Date.now();
      const opacity = useLightningStore.getState().opacity;

      for (const [id, entry] of pointMap) {
        if (isExpired(entry.bornAt, now)) {
          collection.remove(entry.point);
          pointMap.delete(id);
          continue;
        }
        applyFlash(entry.point, entry.bornAt, now, opacity);
      }

      requestRender(v);
    };

    v.clock.onTick.addEventListener(onTick);
    tickListenerRef.current = onTick;

    return () => {
      cleanup();
    };
  }, [viewer, lightningEnabled, isPlayback, cleanup]);

  return null;
}
