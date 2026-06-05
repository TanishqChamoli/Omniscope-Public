import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  Entity,
  PolygonGraphics,
  PolygonHierarchy,
  HeightReference,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useNwsStore } from '@/store/useNwsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { type NwsAlert, SEVERITY_META, filterBySeverity } from '@/lib/nws/types';
import { requestRender } from '@/lib/cesium';

const OUTLINE_WIDTH = 2;

function severityColor(alert: NwsAlert): Color {
  return Color.fromCssColorString(SEVERITY_META[alert.severity].color);
}

function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function NwsAlertLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity[]>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const nwsEnabled = useNwsStore((s) => s.nwsEnabled);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) tooltipElRef.current.style.display = 'none';
  }, []);

  const destroyTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.remove();
      tooltipElRef.current = null;
    }
  }, []);

  const showTooltip = useCallback((data: { alert: NwsAlert; screenX: number; screenY: number }) => {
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
        white-space: normal;
        backdrop-filter: blur(4px);
        max-width: 340px;
      `;
      document.body.appendChild(el);
      tooltipElRef.current = el;
    }

    const { alert } = data;
    const meta = SEVERITY_META[alert.severity];
    const title = alert.headline ?? alert.event;
    const expiresLine = alert.expires ? `<br/><span style="color:#64748b">Expires ${formatUtc(alert.expires)}</span>` : '';

    el.innerHTML =
      `<strong style="color:${meta.color}">${alert.event}</strong>` +
      `<span style="color:${meta.color}"> · ${meta.label}</span><br/>` +
      `<span style="color:#94a3b8">${title}</span>` +
      expiresLine;
    el.style.display = 'block';
    el.style.borderColor = `${meta.color}80`;
    el.style.left = `${data.screenX + 12}px`;
    el.style.top = `${data.screenY - 20}px`;
  }, []);

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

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

    if (v && !v.isDestroyed()) {
      entityMapRef.current.forEach((entities) => {
        for (const entity of entities) v.entities.remove(entity);
      });
    }

    entityMapRef.current.clear();
    hideTooltip();
    requestRender(v);
  }, [viewer, hideTooltip]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!nwsEnabled || isPlayback) {
      cleanup();
      return;
    }

    const entityMap = entityMapRef.current;

    const syncAlerts = () => {
      if (v.isDestroyed()) return;

      const { alerts, severityFilter, opacity } = useNwsStore.getState();
      // Only alerts with polygon geometry are renderable.
      const visible = filterBySeverity(alerts, severityFilter).filter((a) => a.rings.length > 0);
      const currentIds = new Set<string>();

      for (const alert of visible) {
        currentIds.add(alert.id);
        const existing = entityMap.get(alert.id);
        if (!existing) {
          entityMap.set(alert.id, createAlertEntities(v, alert, opacity));
        } else {
          for (const entity of existing) applyOpacity(entity, alert, opacity);
        }
      }

      const toRemove: string[] = [];
      entityMap.forEach((_entities, id) => {
        if (!currentIds.has(id)) toRemove.push(id);
      });
      for (const id of toRemove) {
        const entities = entityMap.get(id);
        if (entities) for (const entity of entities) v.entities.remove(entity);
        entityMap.delete(id);
      }

      requestRender(v);
    };

    syncAlerts();
    unsubscribeRef.current = useNwsStore.subscribe(syncAlerts);

    const hoverHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const alertId = String(picked.id.id).split('::')[0];
          const alert = useNwsStore.getState().alerts.find((a) => a.id === alertId);
          if (alert) {
            showTooltip({
              alert,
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

    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const alertId = String(picked.id.id).split('::')[0];
          const alert = useNwsStore.getState().alerts.find((a) => a.id === alertId);
          if (alert) {
            useNwsStore.getState().setSelectedAlertId(alert.id);
            return;
          }
        }
        useNwsStore.getState().setSelectedAlertId(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, nwsEnabled, isPlayback, cleanup, showTooltip, hideTooltip]);

  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

function createAlertEntities(viewer: CesiumViewer, alert: NwsAlert, opacity: number): Entity[] {
  const color = severityColor(alert);
  const entities: Entity[] = [];

  alert.rings.forEach((ring, i) => {
    const positions = Cartesian3.fromDegreesArray(ring);
    const entity = viewer.entities.add({
      id: `${alert.id}::${i}`,
      polygon: new PolygonGraphics({
        hierarchy: new PolygonHierarchy(positions),
        material: new ColorMaterialProperty(color.withAlpha(opacity)),
        outline: true,
        outlineColor: color.withAlpha(Math.min(1, opacity + 0.35)),
        outlineWidth: OUTLINE_WIDTH,
        heightReference: HeightReference.CLAMP_TO_GROUND,
      }),
    });
    entities.push(entity);
  });

  return entities;
}

function applyOpacity(entity: Entity, alert: NwsAlert, opacity: number): void {
  if (!entity.polygon) return;
  const color = severityColor(alert);
  entity.polygon.material = new ColorMaterialProperty(color.withAlpha(opacity));
  entity.polygon.outlineColor = new ConstantProperty(color.withAlpha(Math.min(1, opacity + 0.35)));
}
