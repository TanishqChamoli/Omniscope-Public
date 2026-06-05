import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  Entity,
  BillboardGraphics,
  PolylineGraphics,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  HeightReference,
  ClassificationType,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useEonetStore } from '@/store/useEonetStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { type EonetEvent, categoryMeta, filterByCategories } from '@/lib/eonet/types';
import { getEonetIcon } from './icons';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

/** Markers stay readable: slightly smaller up close, larger when zoomed out. */
const MARKER_SCALE_BY_DISTANCE = new NearFarScalar(2_000_000, 0.7, 25_000_000, 1.2);
const TRACK_WIDTH = 2;

function trackColorFor(event: EonetEvent): Color {
  return Color.fromCssColorString(categoryMeta(event.categoryId).color);
}

function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

export function EonetLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const eonetEnabled = useEonetStore((s) => s.eonetEnabled);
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

  const showTooltip = useCallback((data: { event: EonetEvent; screenX: number; screenY: number }) => {
    let el = tooltipElRef.current;
    if (!el) {
      el = document.createElement('div');
      el.style.cssText = `
        position: fixed;
        pointer-events: none;
        z-index: 9999;
        background: rgba(15, 23, 42, 0.92);
        border: 1px solid rgba(34, 211, 238, 0.5);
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

    const meta = categoryMeta(data.event.categoryId);
    const cur = data.event.current;
    const mag =
      cur.magnitudeValue != null
        ? ` · ${cur.magnitudeValue}${cur.magnitudeUnit ? ` ${cur.magnitudeUnit}` : ''}`
        : '';

    el.innerHTML =
      `<strong style="color:${meta.color}">${meta.emoji} ${data.event.title}</strong><br/>` +
      `<span style="color:#94a3b8">${meta.label}${mag}</span><br/>` +
      `<span style="color:#64748b">${formatUtc(cur.date)}</span>`;
    el.style.display = 'block';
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
      entityMapRef.current.forEach((entity) => v.entities.remove(entity));
    }

    entityMapRef.current.clear();
    hideTooltip();
    requestRender(v);
  }, [viewer, hideTooltip]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!eonetEnabled || isPlayback) {
      cleanup();
      return;
    }

    const entityMap = entityMapRef.current;

    const syncEvents = () => {
      if (v.isDestroyed()) return;

      const { events, hiddenCategories, opacity } = useEonetStore.getState();
      const visible = filterByCategories(events, hiddenCategories);
      const currentIds = new Set<string>();

      for (const ev of visible) {
        currentIds.add(ev.id);
        const existing = entityMap.get(ev.id);
        if (!existing) {
          entityMap.set(ev.id, createEventEntity(v, ev, opacity));
        } else {
          applyOpacity(existing, ev, opacity);
        }
      }

      const toRemove: string[] = [];
      entityMap.forEach((_entity, id) => {
        if (!currentIds.has(id)) toRemove.push(id);
      });
      for (const id of toRemove) {
        const entity = entityMap.get(id);
        if (entity) v.entities.remove(entity);
        entityMap.delete(id);
      }

      requestRender(v);
    };

    syncEvents();
    unsubscribeRef.current = useEonetStore.subscribe(syncEvents);

    const hoverHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const event = useEonetStore.getState().events.find((e) => e.id === picked.id.id);
          if (event) {
            showTooltip({
              event,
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
          const event = useEonetStore.getState().events.find((e) => e.id === picked.id.id);
          if (event) {
            useEonetStore.getState().setSelectedEventId(event.id);
            return;
          }
        }
        useEonetStore.getState().setSelectedEventId(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, eonetEnabled, isPlayback, cleanup, showTooltip, hideTooltip]);

  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

function createEventEntity(viewer: CesiumViewer, event: EonetEvent, opacity: number): Entity {
  const { current, track } = event;
  const color = trackColorFor(event);

  const hasTrack = track.length >= 2;
  const positions = hasTrack
    ? Cartesian3.fromDegreesArray(track.flatMap((p) => [p.lon, p.lat]))
    : undefined;

  return viewer.entities.add({
    id: event.id,
    position: Cartesian3.fromDegrees(current.lon, current.lat, 0),
    billboard: new BillboardGraphics({
      image: getEonetIcon(event.categoryId),
      color: new Color(1, 1, 1, opacity),
      scaleByDistance: MARKER_SCALE_BY_DISTANCE,
      verticalOrigin: VerticalOrigin.CENTER,
      horizontalOrigin: HorizontalOrigin.CENTER,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
    }),
    polyline: hasTrack
      ? new PolylineGraphics({
          positions,
          width: TRACK_WIDTH,
          material: new ColorMaterialProperty(color.withAlpha(0.7 * opacity)),
          clampToGround: true,
          classificationType: ClassificationType.BOTH,
        })
      : undefined,
  });
}

function applyOpacity(entity: Entity, event: EonetEvent, opacity: number): void {
  if (entity.billboard) {
    entity.billboard.color = new ConstantProperty(new Color(1, 1, 1, opacity));
  }
  if (entity.polyline) {
    entity.polyline.material = new ColorMaterialProperty(trackColorFor(event).withAlpha(0.7 * opacity));
  }
}
