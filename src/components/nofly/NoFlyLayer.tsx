import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  Entity,
  PolygonGraphics,
  PolygonHierarchy,
  HeightReference,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import type { NoFlyZone } from '@/lib/nofly/types';
import { requestRender } from '@/lib/cesium';

const TFR_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

function zoneColor(zone: NoFlyZone): { fill: Color; outline: Color } {
  switch (zone.type) {
    case 'military':
      return {
        fill: Color.RED.withAlpha(0.25),
        outline: Color.RED.withAlpha(0.9),
      };
    case 'political':
      return {
        fill: Color.YELLOW.withAlpha(0.2),
        outline: Color.YELLOW.withAlpha(0.85),
      };
    case 'temporary':
      return {
        fill: Color.ORANGE.withAlpha(0.25),
        outline: Color.ORANGE.withAlpha(0.9),
      };
    case 'civilian':
    default:
      return {
        fill: Color.fromCssColorString('#ff6b6b').withAlpha(0.2),
        outline: Color.fromCssColorString('#ff6b6b').withAlpha(0.8),
      };
  }
}

export function NoFlyLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const refreshIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const enabled = useNoFlyStore((s) => s.enabled);

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.style.display = 'none';
    }
  }, []);

  const destroyTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.remove();
      tooltipElRef.current = null;
    }
  }, []);

  const showTooltip = useCallback(
    (data: { name: string; description: string; screenX: number; screenY: number }) => {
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
          padding: 6px 10px;
          font-family: ui-monospace, monospace;
          font-size: 10px;
          color: #e2e8f0;
          white-space: nowrap;
          backdrop-filter: blur(4px);
          max-width: 320px;
          overflow: hidden;
          text-overflow: ellipsis;
        `;
        document.body.appendChild(el);
        tooltipElRef.current = el;
      }

      el.innerHTML = `<strong style="color:#ef4444">⛔ ${data.name}</strong><br/><span style="color:#94a3b8">${data.description}</span>`;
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

    if (refreshIntervalRef.current) {
      clearInterval(refreshIntervalRef.current);
      refreshIntervalRef.current = null;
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
    }

    entityMapRef.current.clear();
    hideTooltip();
    requestRender(cesiumViewer);
  }, [viewer, hideTooltip]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!enabled) {
      cleanup();
      return;
    }

    // Attempt TFR fetch on enable
    const controller = new AbortController();
    useNoFlyStore.getState().refreshTfrs(controller.signal);

    // Periodic TFR refresh
    refreshIntervalRef.current = setInterval(() => {
      useNoFlyStore.getState().refreshTfrs();
    }, TFR_REFRESH_INTERVAL_MS);

    const entityMap = entityMapRef.current;

    const syncZones = () => {
      if (cesiumViewer.isDestroyed()) return;

      const { zones } = useNoFlyStore.getState();
      const currentIds = new Set<string>();

      for (const zone of zones) {
        currentIds.add(zone.id);
        if (!entityMap.has(zone.id)) {
          const entity = createZoneEntity(cesiumViewer, zone);
          entityMap.set(zone.id, entity);
        }
      }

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
      }
      requestRender(cesiumViewer);
    };

    syncZones();
    const unsubscribe = useNoFlyStore.subscribe(syncZones);
    unsubscribeRef.current = unsubscribe;

    // Hover handler
    const hoverHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          const zone = useNoFlyStore
            .getState()
            .zones.find((z) => z.id === entityId);
          if (zone) {
            showTooltip({
              name: zone.name,
              description: zone.description,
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

    // Click handler — select zone
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          const zone = useNoFlyStore
            .getState()
            .zones.find((z) => z.id === entityId);
          if (zone) {
            useNoFlyStore.getState().setSelectedZone(zone.id);
            return;
          }
        }
        useNoFlyStore.getState().setSelectedZone(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      controller.abort();
      cleanup();
    };
  }, [viewer, enabled, cleanup, showTooltip, hideTooltip]);

  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

function createZoneEntity(viewer: CesiumViewer, zone: NoFlyZone): Entity {
  const positions = Cartesian3.fromDegreesArray(
    zone.polygon.flatMap(([lon, lat]) => [lon, lat]),
  );

  const colors = zoneColor(zone);

  const entity = viewer.entities.add({
    id: zone.id,
    polygon: new PolygonGraphics({
      hierarchy: new PolygonHierarchy(positions),
      material: colors.fill,
      outline: true,
      outlineColor: colors.outline,
      outlineWidth: 2,
      heightReference: HeightReference.CLAMP_TO_GROUND,
    }),
  });

  return entity;
}
