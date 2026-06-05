import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  ConstantProperty,
  Entity,
  BillboardGraphics,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  HeightReference,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { type Launch, formatCountdown, statusMeta } from '@/lib/launches/types';
import { getLaunchIcon } from './icons';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

/** Markers stay readable: slightly smaller up close, larger when zoomed out. */
const MARKER_SCALE_BY_DISTANCE = new NearFarScalar(2_000_000, 0.7, 25_000_000, 1.2);
/** Flat scale multiplier applied on top of {@link MARKER_SCALE_BY_DISTANCE}. */
const BASE_SCALE = 1;
const SELECTED_SCALE = 1.35;

function tooltipLine(launch: Launch): string {
  const meta = statusMeta(launch.statusCategory);
  const countdown = formatCountdown(launch.netMs, Date.now());
  const provider = launch.provider ? ` · ${launch.provider}` : '';
  const statusLabel = launch.status.name ?? meta.label;
  return (
    `<strong style="color:${meta.color}">🚀 ${launch.name ?? 'Launch'}</strong><br/>` +
    `<span style="color:#94a3b8">${statusLabel}${provider}</span><br/>` +
    `<span style="color:#64748b">${countdown}</span>`
  );
}

export function LaunchesLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);

  const launchesEnabled = useLaunchesStore((s) => s.launchesEnabled);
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

  const showTooltip = useCallback((data: { launch: Launch; screenX: number; screenY: number }) => {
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
        max-width: 340px;
        overflow: hidden;
        text-overflow: ellipsis;
      `;
      document.body.appendChild(el);
      tooltipElRef.current = el;
    }

    el.innerHTML = tooltipLine(data.launch);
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

    if (!launchesEnabled || isPlayback) {
      cleanup();
      return;
    }

    const entityMap = entityMapRef.current;

    const syncLaunches = () => {
      if (v.isDestroyed()) return;

      const { launches, opacity, selectedLaunchId } = useLaunchesStore.getState();
      const currentIds = new Set<string>();

      for (const launch of launches) {
        currentIds.add(launch.id);
        const selected = launch.id === selectedLaunchId;
        const existing = entityMap.get(launch.id);
        if (!existing) {
          entityMap.set(launch.id, createLaunchEntity(v, launch, opacity, selected));
        } else {
          applyLaunchStyle(existing, launch, opacity, selected);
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

    syncLaunches();
    unsubscribeRef.current = useLaunchesStore.subscribe(syncLaunches);

    const hoverHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const launch = useLaunchesStore.getState().launches.find((l) => l.id === picked.id.id);
          if (launch) {
            showTooltip({
              launch,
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

    // Click handler — only selects; the inspector owns fly-to / external links.
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const launch = useLaunchesStore.getState().launches.find((l) => l.id === picked.id.id);
          if (launch) {
            useLaunchesStore.getState().setSelectedLaunch(launch.id);
            return;
          }
        }
        useLaunchesStore.getState().setSelectedLaunch(null);
      } catch {
        // Ignore pick errors (e.g. during scene morphs).
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, launchesEnabled, isPlayback, cleanup, showTooltip, hideTooltip]);

  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

function createLaunchEntity(
  viewer: CesiumViewer,
  launch: Launch,
  opacity: number,
  selected: boolean,
): Entity {
  return viewer.entities.add({
    id: launch.id,
    position: Cartesian3.fromDegrees(launch.padLon, launch.padLat, 0),
    billboard: new BillboardGraphics({
      image: getLaunchIcon(launch.statusCategory, selected),
      color: new Color(1, 1, 1, opacity),
      scale: selected ? SELECTED_SCALE : BASE_SCALE,
      scaleByDistance: MARKER_SCALE_BY_DISTANCE,
      verticalOrigin: VerticalOrigin.CENTER,
      horizontalOrigin: HorizontalOrigin.CENTER,
      heightReference: HeightReference.CLAMP_TO_GROUND,
      // Finite threshold (not Infinity) so far-side launches are correctly
      // occluded by the globe's bulk, while near markers float above terrain.
      disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
    }),
  });
}

function applyLaunchStyle(entity: Entity, launch: Launch, opacity: number, selected: boolean): void {
  if (!entity.billboard) return;
  entity.billboard.image = new ConstantProperty(getLaunchIcon(launch.statusCategory, selected));
  entity.billboard.scale = new ConstantProperty(selected ? SELECTED_SCALE : BASE_SCALE);
  entity.billboard.color = new ConstantProperty(new Color(1, 1, 1, opacity));
}
