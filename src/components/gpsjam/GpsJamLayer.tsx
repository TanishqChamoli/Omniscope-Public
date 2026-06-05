import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  Entity,
  PolygonGraphics,
  PolygonHierarchy,
  CallbackProperty,
  ColorMaterialProperty,
  type MaterialProperty,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { classifySeverity, type GpsJamHex, type JamSeverity } from '@/lib/gpsjam/types';
import { useLiveJammingPolling } from '@/lib/gpsjam/useLivePolling';
import { requestRender } from '@/lib/cesium';

const PULSE_PERIOD_MS = 3000;
const PULSE_AMPLITUDE = 0.3;

function severityColor(severity: JamSeverity, badPct: number): Color {
  switch (severity) {
    case 'low':
      return Color.fromCssColorString('#facc15').withAlpha(0.15);
    case 'medium':
      return Color.fromCssColorString('#fb923c').withAlpha(0.2);
    case 'high':
      return Color.fromCssColorString('#ef4444').withAlpha(0.25 + Math.min(badPct / 100, 0.3));
  }
}

function severityOutlineColor(severity: JamSeverity): Color {
  switch (severity) {
    case 'low':
      return Color.fromCssColorString('#facc15').withAlpha(0.5);
    case 'medium':
      return Color.fromCssColorString('#fb923c').withAlpha(0.7);
    case 'high':
      return Color.fromCssColorString('#ef4444').withAlpha(0.9);
  }
}

function createHexEntity(
  viewer: CesiumViewer,
  hex: GpsJamHex,
): Entity {
  const severity = classifySeverity(hex.badPct);
  const baseColor = severityColor(severity, hex.badPct);
  const outlineColor = severityOutlineColor(severity);

  const positions = Cartesian3.fromDegreesArray(
    hex.boundary.flatMap(([lng, lat]) => [lng, lat]),
  );

  const material: MaterialProperty = severity === 'high'
    ? new ColorMaterialProperty(
        new CallbackProperty((_time, result) => {
          const t = Date.now();
          const phase = ((t % PULSE_PERIOD_MS) / PULSE_PERIOD_MS) * Math.PI * 2;
          const pulse = PULSE_AMPLITUDE * (0.5 + 0.5 * Math.sin(phase));
          return Color.fromCssColorString('#ef4444').withAlpha(0.2 + pulse, result);
        }, false),
      )
    : new ColorMaterialProperty(baseColor);

  const entity = viewer.entities.add({
    id: `gpsjam-${hex.h3Index}`,
    polygon: new PolygonGraphics({
      hierarchy: new PolygonHierarchy(positions),
      material,
      outline: true,
      outlineColor,
      outlineWidth: 1,
      height: 0,
    }),
  });

  return entity;
}

export function GpsJamLayer() {
  useLiveJammingPolling();

  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const gpsJamEnabled = useGpsJamStore((s) => s.gpsJamEnabled);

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
    (data: { h3Index: string; badPct: number; screenX: number; screenY: number }) => {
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
        `;
        document.body.appendChild(el);
        tooltipElRef.current = el;
      }

      const severity = classifySeverity(data.badPct);
      const severityLabel = severity === 'high' ? '🔴 HIGH' : severity === 'medium' ? '🟠 MEDIUM' : '🟡 LOW';
      const state = useGpsJamStore.getState();
      const isLocal = state.source === 'local';
      const metaLine = isLocal ? 'Source: Live detection' : `Date: ${state.dataDate ?? 'unknown'}`;
      const hint = isLocal ? 'Live · from aircraft NIC/NACp' : 'Click for details';

      el.innerHTML = [
        `<strong style="color:#ef4444">GPS INTERFERENCE</strong>`,
        `<br/>Bad GPS: <strong>${data.badPct.toFixed(1)}%</strong> · ${severityLabel}`,
        `<br/>Hex: ${data.h3Index}`,
        `<br/>${metaLine}`,
        `<br/><span style="color:#94a3b8;font-size:9px">${hint}</span>`,
      ].join('');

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
    }

    entityMapRef.current.clear();
    hideTooltip();
    requestRender(cesiumViewer);
  }, [viewer, hideTooltip]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!gpsJamEnabled) {
      cleanup();
      return;
    }

    const entityMap = entityMapRef.current;

    const syncHexes = () => {
      if (cesiumViewer.isDestroyed()) return;

      const { source, hexes, liveHexes } = useGpsJamStore.getState();
      const activeHexes = source === 'local' ? liveHexes : hexes;
      const currentIds = new Set<string>();

      for (const hex of activeHexes) {
        const entityId = `gpsjam-${hex.h3Index}`;
        currentIds.add(entityId);
        const existing = entityMap.get(entityId);

        if (!existing) {
          const entity = createHexEntity(cesiumViewer, hex);
          entityMap.set(entityId, entity);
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
        if (entity) {
          cesiumViewer.entities.remove(entity);
        }
        entityMap.delete(id);
      }
      requestRender(cesiumViewer);
    };

    syncHexes();
    const unsubscribe = useGpsJamStore.subscribe(syncHexes);
    unsubscribeRef.current = unsubscribe;

    // Hover handler
    const hoverHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          if (entityId.startsWith('gpsjam-')) {
            const h3Index = entityId.replace('gpsjam-', '');
            const { source, hexes, liveHexes } = useGpsJamStore.getState();
            const activeHexes = source === 'local' ? liveHexes : hexes;
            const hex = activeHexes.find((h) => h.h3Index === h3Index);
            if (hex) {
              showTooltip({
                h3Index: hex.h3Index,
                badPct: hex.badPct,
                screenX: movement.endPosition.x,
                screenY: movement.endPosition.y,
              });
              return;
            }
          }
        }
        hideTooltip();
      } catch {
        hideTooltip();
      }
    }, ScreenSpaceEventType.MOUSE_MOVE);
    hoverHandlerRef.current = hoverHandler;

    // Click handler — open the in-app inspector for the area
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        // Live hexes carry no per-hex inspector data — clicks are inert in local mode.
        if (useGpsJamStore.getState().source === 'local') return;

        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          if (entityId.startsWith('gpsjam-')) {
            const h3Index = entityId.replace('gpsjam-', '');
            const hex = useGpsJamStore
              .getState()
              .hexes.find((h) => h.h3Index === h3Index);
            if (hex) {
              useGpsJamStore.getState().setSelectedHex(hex.h3Index);
              return;
            }
          }
        }
        useGpsJamStore.getState().setSelectedHex(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, gpsJamEnabled, cleanup, showTooltip, hideTooltip]);

  // Tooltip cleanup on unmount
  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}
