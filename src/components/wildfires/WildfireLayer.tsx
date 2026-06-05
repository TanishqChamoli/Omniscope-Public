import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Billboard,
  BillboardCollection,
  Cartesian3,
  Color,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useWildfiresStore, filterByConfidence, filterByTimeWindow } from '@/store/useWildfiresStore';
import { usePlaybackStore, dayEndMs } from '@/store/usePlaybackStore';
import { fetchWildfiresForDate, hasFirmsApiKey } from '@/lib/wildfires';
import type { Wildfire } from '@/lib/wildfires/types';
import { getWildfireIcons, selectFireTier, fireImageForTier } from './icons';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

const PULSE_PERIOD_MS = 3000;
const PULSE_MIN_ALPHA = 0.6;
const PULSE_MAX_ALPHA = 1.0;
const RECENT_THRESHOLD_MS = 3 * 60 * 60 * 1000; // 3 hours

// Emoji billboards carry their intensity in the base texture size (18–36px), so
// this scalar keeps them full-size at globe view (far) and shrinks them when
// zoomed in close so they don't dominate the scene.
const FIRE_SCALE_BY_DISTANCE = new NearFarScalar(2_000_000, 0.6, 30_000_000, 1.0);

export function WildfireLayer() {
  const { viewer } = useCesium();
  const collectionRef = useRef<BillboardCollection | null>(null);
  const billboardsRef = useRef<Billboard[]>([]);
  const firesRef = useRef<Wildfire[]>([]);
  const animFrameRef = useRef<number | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const unsubscribePlaybackRef = useRef<(() => void) | null>(null);

  const wildfiresEnabled = useWildfiresStore((s) => s.wildfiresEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const selectedDay = usePlaybackStore((s) => s.selectedDay);

  // -------------------------------------------------------------------------
  // Playback fetch: re-query FIRMS for the selected day when in playback mode.
  // useWildfirePolling is disabled while mode === 'playback', so these
  // historical fires stay in the store until the user switches back to live
  // (at which point live polling resumes immediately).
  // Debounced by effect deps — only refetches when selectedDay changes.
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!wildfiresEnabled || playbackMode !== 'playback') return;
    if (!hasFirmsApiKey()) return;

    // selectedDay is always UTC midnight epoch ms → YYYY-MM-DD
    const dateStr = new Date(selectedDay).toISOString().slice(0, 10);
    const controller = new AbortController();
    let cancelled = false;

    useWildfiresStore.getState()._setLoading(true);
    fetchWildfiresForDate(dateStr, controller.signal)
      .then((fires) => {
        if (!cancelled) useWildfiresStore.getState()._ingestWildfires(fires);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : '';
        if (name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : String(err);
        useWildfiresStore.getState()._setError(msg);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [wildfiresEnabled, playbackMode, selectedDay]);

  const cleanup = useCallback(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;

    if (animFrameRef.current !== null) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

    if (unsubscribePlaybackRef.current) {
      unsubscribePlaybackRef.current();
      unsubscribePlaybackRef.current = null;
    }

    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }

    if (collectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(collectionRef.current);
      if (!collectionRef.current.isDestroyed()) {
        collectionRef.current.destroy();
      }
      collectionRef.current = null;
    }

    billboardsRef.current = [];
    firesRef.current = [];
    requestRender(cesiumViewer);
  }, [viewer]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!wildfiresEnabled) {
      cleanup();
      return;
    }

    const icons = getWildfireIcons();
    const collection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(collection);
    collectionRef.current = collection;

    const syncFires = () => {
      if (cesiumViewer.isDestroyed()) return;
      if (!collectionRef.current || collectionRef.current.isDestroyed()) return;

      const { wildfires, confidenceFilter, wildfireWindowHours } = useWildfiresStore.getState();
      const { mode: pbMode, selectedDay: pbDay } = usePlaybackStore.getState();
      // In playback mode, apply the time-window filter relative to the end of
      // the selected day so wildfireWindowHours still trims the dataset
      // meaningfully without using Date.now() (which would discard all
      // historical fires when wildfireWindowHours < days-since-selectedDay).
      const timeRef = pbMode === 'playback' ? dayEndMs(pbDay) : Date.now();
      const filtered = filterByTimeWindow(
        filterByConfidence(wildfires, confidenceFilter),
        wildfireWindowHours,
        timeRef,
      );

      collectionRef.current.removeAll();
      billboardsRef.current = [];
      firesRef.current = filtered;

      for (const fire of filtered) {
        const tier = selectFireTier(fire.frp);
        const billboard = collectionRef.current.add({
          position: Cartesian3.fromDegrees(fire.longitude, fire.latitude, 0),
          image: fireImageForTier(icons, tier.tier),
          color: new Color(1.0, 1.0, 1.0, tier.alpha),
          scaleByDistance: FIRE_SCALE_BY_DISTANCE,
          verticalOrigin: VerticalOrigin.CENTER,
          horizontalOrigin: HorizontalOrigin.CENTER,
          // Disable depth testing close to camera so terrain doesn't hide
          // near-side fires; re-enable at distance so far-side fires are
          // occluded by the globe.
          disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
        });
        billboardsRef.current.push(billboard);
      }
      requestRender(cesiumViewer);
    };

    syncFires();
    const unsubscribe = useWildfiresStore.subscribe(syncFires);
    unsubscribeRef.current = unsubscribe;

    // Re-run syncFires when playback mode or selectedDay changes so the
    // correct time-reference is applied for filterByTimeWindow.  Filtered to
    // only mode/selectedDay changes to avoid rebuilding billboards on every
    // currentTime tick during playback.
    const unsubPlayback = usePlaybackStore.subscribe((newState, prevState) => {
      if (newState.mode !== prevState.mode || newState.selectedDay !== prevState.selectedDay) {
        syncFires();
      }
    });
    unsubscribePlaybackRef.current = unsubPlayback;

    // Pulse the alpha of recent high-confidence fires for emphasis.
    const animate = () => {
      if (cesiumViewer.isDestroyed()) return;
      if (!collectionRef.current || collectionRef.current.isDestroyed()) return;

      const now = Date.now();
      const phase = ((now % PULSE_PERIOD_MS) / PULSE_PERIOD_MS) * Math.PI * 2;
      const pulseAlpha =
        PULSE_MIN_ALPHA + (PULSE_MAX_ALPHA - PULSE_MIN_ALPHA) * ((Math.sin(phase) + 1) / 2);

      const fires = firesRef.current;
      const billboards = billboardsRef.current;

      for (let i = 0; i < fires.length; i++) {
        const fire = fires[i];
        const billboard = billboards[i];
        if (!fire || !billboard) continue;

        const isRecent = now - fire.acquired.getTime() < RECENT_THRESHOLD_MS;
        const isHighConf = fire.confidence === 'high';

        if (isRecent && isHighConf) {
          billboard.color = new Color(1.0, 1.0, 1.0, pulseAlpha);
        }
      }

      animFrameRef.current = requestAnimationFrame(animate);
    };

    animFrameRef.current = requestAnimationFrame(animate);

    // Click handler for selecting fires
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      if (!collectionRef.current) return;
      try {
        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.primitive instanceof Billboard) {
          const idx = billboardsRef.current.indexOf(picked.primitive);
          if (idx >= 0) {
            useWildfiresStore.getState().setSelectedFire(idx);
            return;
          }
        }
        useWildfiresStore.getState().setSelectedFire(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, wildfiresEnabled, cleanup]);

  return null;
}
