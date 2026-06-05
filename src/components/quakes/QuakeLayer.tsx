import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  Entity,
  EntityCollection,
  EllipseGraphics,
  PointGraphics,
  Math as CesiumMath,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useQuakesStore } from '@/store/useQuakesStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { fetchQuakesForWindow } from '@/lib/quakes';
import type { Earthquake } from '@/lib/quakes/types';
import {
  isRecentQuake,
  magnitudeRadiusMeters,
  quakeStyle,
  type Rgba,
} from './quakeStyle';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

/** Re-evaluate recency styling on this cadence so "recent" emphasis fades
 *  correctly even when the store is otherwise idle. */
const RECENCY_TICK_MS = 30_000;

/**
 * Height (metres) at which quake ellipses float above the WGS84 surface.
 *
 * Clamp-to-ground was avoided deliberately: when Photoreal 3D Tiles are enabled,
 * the building/terrain mesh rises above height 0 and occludes circles painted at
 * sea level. Rendering the ellipse at a small fixed altitude keeps it visible
 * above the 3D tiles while still reading as "on the ground" at globe zoom (the
 * ellipse follows the surface curvature for large radii). The value is larger
 * than ShipLayer's SHIP_HEIGHT_M (50) because quake circles are bigger and more
 * important not to hide; depth testing still occludes far-side quakes behind the
 * planet's bulk at this altitude.
 */
const EARTHQUAKE_HEIGHT_M = 200;

function toCesiumColor(rgba: Rgba): Color {
  return new Color(rgba.r / 255, rgba.g / 255, rgba.b / 255, rgba.a);
}

export function QuakeLayer() {
  const { viewer } = useCesium();
  const entityCollectionRef = useRef<EntityCollection | null>(null);
  const entityMapRef = useRef<Map<string, Entity>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const tickIntervalRef = useRef<number | null>(null);

  const quakesEnabled = useQuakesStore((s) => s.quakesEnabled);
  const playbackMode = usePlaybackStore((s) => s.mode);
  const selectedDay = usePlaybackStore((s) => s.selectedDay);

  // -------------------------------------------------------------------------
  // Playback fetch: when in playback mode, fetch the selected day's quakes
  // from USGS and inject into the store.  useQuakePolling is disabled while
  // mode === 'playback', so historical quakes stay in the store until the
  // user switches back to live (at which point live polling resumes
  // immediately via usePollingLoop's enabled-flip behaviour).
  // Debounced by effect deps — only refetches when selectedDay changes.
  // -------------------------------------------------------------------------
  useEffect(() => {
    if (!quakesEnabled || playbackMode !== 'playback') return;

    const [dayStart, dayEnd] = usePlaybackStore.getState().getDayRange();
    const controller = new AbortController();
    let cancelled = false;

    useQuakesStore.getState()._setLoading(true);
    fetchQuakesForWindow(dayStart, dayEnd, controller.signal)
      .then((quakes) => {
        if (!cancelled) useQuakesStore.getState()._ingestQuakes(quakes);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const name = err instanceof Error ? err.name : '';
        if (name === 'AbortError') return;
        const msg = err instanceof Error ? err.message : String(err);
        useQuakesStore.getState()._setError(msg);
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [quakesEnabled, playbackMode, selectedDay]);

  const destroyTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.remove();
      tooltipElRef.current = null;
    }
  }, []);

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.style.display = 'none';
    }
  }, []);

  const showTooltip = useCallback(
    (data: { title: string; url: string; screenX: number; screenY: number }) => {
      let el = tooltipElRef.current;
      if (!el) {
        el = document.createElement('div');
        el.style.cssText = `
          position: fixed;
          pointer-events: none;
          z-index: 9999;
          background: rgba(15, 23, 42, 0.92);
          border: 1px solid rgba(239, 68, 68, 0.5);
          border-radius: 4px;
          padding: 4px 8px;
          font-family: ui-monospace, monospace;
          font-size: 10px;
          color: #e2e8f0;
          white-space: nowrap;
          backdrop-filter: blur(4px);
          max-width: 300px;
          overflow: hidden;
          text-overflow: ellipsis;
        `;
        document.body.appendChild(el);
        tooltipElRef.current = el;
      }

      el.innerHTML = `<strong style="color:#ef4444">${data.title}</strong>`;
      el.style.display = 'block';
      el.style.left = `${data.screenX + 12}px`;
      el.style.top = `${data.screenY - 20}px`;
    },
    [],
  );

  const cleanup = useCallback(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

    if (tickIntervalRef.current !== null) {
      window.clearInterval(tickIntervalRef.current);
      tickIntervalRef.current = null;
    }

    if (hoverHandlerRef.current && !hoverHandlerRef.current.isDestroyed()) {
      hoverHandlerRef.current.destroy();
      hoverHandlerRef.current = null;
    }

    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }

    if (entityCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      entityMapRef.current.forEach((entity) => {
        cesiumViewer.entities.remove(entity);
      });
      entityCollectionRef.current = null;
    }

    entityMapRef.current.clear();
    hideTooltip();
    requestRender(cesiumViewer);
  }, [viewer, hideTooltip]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!quakesEnabled) {
      cleanup();
      return;
    }

    entityCollectionRef.current = cesiumViewer.entities;
    const entityMap = entityMapRef.current;

    const syncQuakes = () => {
      if (cesiumViewer.isDestroyed()) return;

      const { quakes, minMagnitude, selectedQuakeId } = useQuakesStore.getState();
      const filteredQuakes = quakes.filter((q) => q.magnitude >= minMagnitude);

      const currentIds = new Set<string>();
      const now = Date.now();

      for (const quake of filteredQuakes) {
        currentIds.add(quake.id);
        let entity = entityMap.get(quake.id);

        if (!entity) {
          entity = createQuakeEntity(cesiumViewer, quake);
          entityMap.set(quake.id, entity);
        }

        applyQuakeStyle(entity, quake, now, quake.id === selectedQuakeId);
      }

      const toRemove: string[] = [];
      entityMap.forEach((_entity, id) => {
        if (!currentIds.has(id)) {
          toRemove.push(id);
        }
      });
      for (const id of toRemove) {
        const entity = entityMap.get(id);
        if (entity) {
          cesiumViewer.entities.remove(entity);
        }
        entityMap.delete(id);
      }
      requestRender(cesiumViewer);
    };

    syncQuakes();
    const unsubscribe = useQuakesStore.subscribe(syncQuakes);
    unsubscribeRef.current = unsubscribe;

    // Refresh recency-based styling even when the store is idle.
    tickIntervalRef.current = window.setInterval(syncQuakes, RECENCY_TICK_MS);

    // Hover handler
    const hoverHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          const quake = useQuakesStore
            .getState()
            .quakes.find((q) => q.id === entityId);
          if (quake) {
            showTooltip({
              title: quake.title,
              url: quake.url,
              screenX: movement.endPosition.x,
              screenY: movement.endPosition.y,
            });
            return;
          }
        }
        hideTooltip();
      } catch {
        hideTooltip();
      }
    }, ScreenSpaceEventType.MOUSE_MOVE);
    hoverHandlerRef.current = hoverHandler;

    // Click handler — only selects; inspector handles fly-to and USGS link
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          const quake = useQuakesStore
            .getState()
            .quakes.find((q) => q.id === entityId);
          if (quake) {
            useQuakesStore.getState().setSelectedQuake(quake.id);
            return;
          }
        }
        useQuakesStore.getState().setSelectedQuake(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, quakesEnabled, cleanup, showTooltip, hideTooltip]);

  // Tooltip cleanup on unmount
  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

/** Pixel size for the always-on-top point beacon, bucketed by magnitude. */
function magnitudePixelSize(mag: number): number {
  if (mag < 3) return 4;
  if (mag < 5) return 6;
  if (mag < 6) return 8;
  return 10;
}

function createQuakeEntity(viewer: CesiumViewer, quake: Earthquake): Entity {
  const radius = magnitudeRadiusMeters(quake.magnitude);

  return viewer.entities.add({
    id: quake.id,
    position: Cartesian3.fromDegrees(quake.longitude, quake.latitude, EARTHQUAKE_HEIGHT_M),
    ellipse: new EllipseGraphics({
      // Static radius — no CallbackProperty, no pulsing.
      semiMajorAxis: radius,
      semiMinorAxis: radius,
      // Faint fill (set per-style) keeps the interior click-pickable.
      material: Color.TRANSPARENT,
      outline: true,
      outlineColor: Color.TRANSPARENT,
      outlineWidth: 2,
      height: EARTHQUAKE_HEIGHT_M,
      granularity: CesiumMath.toRadians(3),
    }),
    // EllipseGraphics has no disableDepthTestDistance — it participates in the
    // normal geometry depth pass and gets occluded by Photoreal 3D Tile meshes.
    // This companion point floats above terrain when near (depth test disabled
    // within SURFACE_DEPTH_TEST_DISTANCE_M) and is correctly occluded by the
    // globe when the quake is on the far side of the Earth.
    // Colors are set immediately by applyQuakeStyle.
    point: new PointGraphics({
      pixelSize: magnitudePixelSize(quake.magnitude),
      color: Color.TRANSPARENT,
      outlineWidth: 0,
      disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
    }),
  });
}

/**
 * Apply static styling (outline color/width + faint fill) to an existing quake
 * entity. Recomputed on each store change / recency tick so selection and
 * recency are reflected without any time-based animation.
 *
 * Selection ring: when selected, the companion point is enlarged to a hollow
 * amber ring (large pixelSize + transparent fill + amber outline) so the
 * selected quake clearly stands out even when the ellipse is occluded by
 * Photoreal 3D Tile geometry.
 */
function applyQuakeStyle(
  entity: Entity,
  quake: Earthquake,
  now: number,
  selected: boolean,
): void {
  const ellipse = entity.ellipse;
  if (!ellipse) return;

  const style = quakeStyle(quake.magnitude, isRecentQuake(quake.time, now), selected);
  ellipse.material = new ColorMaterialProperty(toCesiumColor(style.fill));
  ellipse.outlineColor = new ConstantProperty(toCesiumColor(style.outline));
  ellipse.outlineWidth = new ConstantProperty(style.outlineWidth);

  if (entity.point) {
    if (selected) {
      // Hollow amber ring: transparent fill + amber outline so the ring sits
      // clearly around the quake epicenter without obscuring it.
      entity.point.pixelSize = new ConstantProperty(24);
      entity.point.color = new ConstantProperty(new Color(245 / 255, 158 / 255, 11 / 255, 0.12));
      entity.point.outlineColor = new ConstantProperty(new Color(245 / 255, 158 / 255, 11 / 255, 0.85));
      entity.point.outlineWidth = new ConstantProperty(3);
    } else {
      entity.point.pixelSize = new ConstantProperty(magnitudePixelSize(quake.magnitude));
      entity.point.color = new ConstantProperty(toCesiumColor(style.outline));
      entity.point.outlineColor = new ConstantProperty(Color.TRANSPARENT);
      entity.point.outlineWidth = new ConstantProperty(0);
    }
  }
}
