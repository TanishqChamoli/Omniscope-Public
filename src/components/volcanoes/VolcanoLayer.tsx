import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  Entity,
  CallbackProperty,
  BillboardGraphics,
  PolylineGraphics,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  VerticalOrigin,
  HorizontalOrigin,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import type { Volcano, VolcanoFilterMode } from '@/lib/volcanoes/types';
import {
  getVolcanoIcons,
  selectVolcanoImage,
  volcanoBillboardStyle,
  type VolcanoIconCache,
} from './icons';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

const ASH_PLUME_HEIGHT_M = 10_000;
const PULSE_PERIOD_MS = 1500;
const PULSE_AMPLITUDE = 0.15;

function shouldShow(volcano: Volcano, mode: VolcanoFilterMode): boolean {
  switch (mode) {
    case 'active': return volcano.status === 'erupting';
    case 'unrest': return volcano.status === 'erupting' || volcano.status === 'unrest';
    case 'all': return true;
  }
}

export function VolcanoLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity>>(new Map());
  const plumeMapRef = useRef<Map<string, Entity>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const volcanoesEnabled = useVolcanoesStore((s) => s.volcanoesEnabled);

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
    (data: { name: string; country: string; status: string; screenX: number; screenY: number }) => {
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

      const statusColor = data.status === 'erupting' ? '#ef4444' : data.status === 'unrest' ? '#f59e0b' : '#9a7b5a';
      el.innerHTML = `<strong style="color:${statusColor}">🌋 ${data.name}</strong> <span style="opacity:0.7">${data.country} · ${data.status}</span>`;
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

    if (hoverHandlerRef.current && !hoverHandlerRef.current.isDestroyed()) {
      hoverHandlerRef.current.destroy();
      hoverHandlerRef.current = null;
    }

    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }

    if (cesiumViewer && !cesiumViewer.isDestroyed()) {
      entityMapRef.current.forEach((entity) => {
        cesiumViewer.entities.remove(entity);
      });
      plumeMapRef.current.forEach((entity) => {
        cesiumViewer.entities.remove(entity);
      });
    }

    entityMapRef.current.clear();
    plumeMapRef.current.clear();
    hideTooltip();
    requestRender(cesiumViewer);
  }, [viewer, hideTooltip]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!volcanoesEnabled) {
      cleanup();
      return;
    }

    const entityMap = entityMapRef.current;
    const plumeMap = plumeMapRef.current;
    const icons = getVolcanoIcons();

    const syncVolcanoes = () => {
      if (cesiumViewer.isDestroyed()) return;

      const { volcanoes, filterMode } = useVolcanoesStore.getState();
      const visible = volcanoes.filter((v) => shouldShow(v, filterMode));

      const currentIds = new Set<string>();

      for (const volcano of visible) {
        currentIds.add(volcano.id);

        if (!entityMap.has(volcano.id)) {
          const entity = createVolcanoEntity(cesiumViewer, volcano, icons);
          entityMap.set(volcano.id, entity);

          if (volcano.status === 'erupting') {
            const plume = createAshPlumeEntity(cesiumViewer, volcano);
            plumeMap.set(volcano.id, plume);
          }
        }
      }

      // Remove entities no longer visible
      const toRemove: string[] = [];
      entityMap.forEach((_entity, id) => {
        if (!currentIds.has(id)) {
          toRemove.push(id);
        }
      });
      for (const id of toRemove) {
        const entity = entityMap.get(id);
        if (entity) cesiumViewer.entities.remove(entity);
        entityMap.delete(id);

        const plume = plumeMap.get(id);
        if (plume) cesiumViewer.entities.remove(plume);
        plumeMap.delete(id);
      }
      requestRender(cesiumViewer);
    };

    syncVolcanoes();
    const unsubscribe = useVolcanoesStore.subscribe(syncVolcanoes);
    unsubscribeRef.current = unsubscribe;

    // Hover handler
    const hoverHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          const volcano = useVolcanoesStore
            .getState()
            .volcanoes.find((v) => v.id === entityId || `plume-${v.id}` === entityId);
          if (volcano) {
            showTooltip({
              name: volcano.name,
              country: volcano.country,
              status: volcano.status,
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

    // Click handler
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          const volcano = useVolcanoesStore
            .getState()
            .volcanoes.find((v) => v.id === entityId || `plume-${v.id}` === entityId);
          if (volcano) {
            useVolcanoesStore.getState().setSelectedVolcano(volcano.id);
            return;
          }
        }
        useVolcanoesStore.getState().setSelectedVolcano(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, volcanoesEnabled, cleanup, showTooltip, hideTooltip]);

  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

function createVolcanoEntity(viewer: CesiumViewer, volcano: Volcano, icons: VolcanoIconCache): Entity {
  const isErupting = volcano.status === 'erupting';
  const style = volcanoBillboardStyle(volcano.status);
  const color = new Color(style.red, style.green, style.blue, style.alpha);

  // Canvas size already encodes the per-status base size, so the pulse oscillates
  // around scale 1.0 purely to emphasize active eruptions.
  const scaleProperty = isErupting
    ? new CallbackProperty(() => {
        const t = Date.now();
        const phase = ((t % PULSE_PERIOD_MS) / PULSE_PERIOD_MS) * Math.PI * 2;
        return 1.0 + PULSE_AMPLITUDE * Math.sin(phase);
      }, false)
    : undefined;

  const entity = viewer.entities.add({
    id: volcano.id,
    position: Cartesian3.fromDegrees(volcano.longitude, volcano.latitude, volcano.elevation),
    billboard: new BillboardGraphics({
      image: selectVolcanoImage(icons, volcano.status),
      scale: isErupting ? (scaleProperty as unknown as number) : 1.0,
      color,
      verticalOrigin: VerticalOrigin.BOTTOM,
      horizontalOrigin: HorizontalOrigin.CENTER,
      disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
    }),
  });

  return entity;
}

function createAshPlumeEntity(viewer: CesiumViewer, volcano: Volcano): Entity {
  const basePosition = Cartesian3.fromDegrees(
    volcano.longitude,
    volcano.latitude,
    volcano.elevation,
  );
  const topPosition = Cartesian3.fromDegrees(
    volcano.longitude,
    volcano.latitude,
    volcano.elevation + ASH_PLUME_HEIGHT_M,
  );

  const entity = viewer.entities.add({
    id: `plume-${volcano.id}`,
    polyline: new PolylineGraphics({
      positions: [basePosition, topPosition],
      width: 3,
      material: Color.fromCssColorString('#ef4444').withAlpha(0.4),
    }),
  });

  return entity;
}
