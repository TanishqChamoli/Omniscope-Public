import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  ColorMaterialProperty,
  ConstantProperty,
  Entity,
  CallbackProperty,
  PolylineGraphics,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  ClassificationType,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useCablesStore } from '@/store/useCablesStore';
import { fetchCables } from '@/lib/cables/client';
import type { Cable } from '@/lib/cables/types';

const CABLE_COLOR = Color.fromCssColorString('#06b6d4').withAlpha(0.5);
const CABLE_WIDTH = 1.5;
const SELECTED_COLOR = Color.fromCssColorString('#f59e0b');
const SELECTED_WIDTH = 3;
const PULSE_PERIOD_MS = 1800;

export function CableLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity[]>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const cablesEnabled = useCablesStore((s) => s.cablesEnabled);

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.style.display = 'none';
    }
  }, []);

  const showTooltip = useCallback(
    (data: { name: string; screenX: number; screenY: number }) => {
      let el = tooltipElRef.current;
      if (!el) {
        el = document.createElement('div');
        el.style.cssText = `
          position: fixed;
          pointer-events: none;
          z-index: 9999;
          background: rgba(15, 23, 42, 0.92);
          border: 1px solid rgba(6, 182, 212, 0.5);
          border-radius: 4px;
          padding: 4px 8px;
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

      el.innerHTML = `<strong style="color:#06b6d4">⚡ ${data.name}</strong>`;
      el.style.display = 'block';
      el.style.left = `${data.screenX + 12}px`;
      el.style.top = `${data.screenY - 20}px`;
    },
    [],
  );

  const destroyTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.remove();
      tooltipElRef.current = null;
    }
  }, []);

  const removeAllEntities = useCallback(
    (cesiumViewer: CesiumViewer) => {
      entityMapRef.current.forEach((entities) => {
        for (const entity of entities) {
          cesiumViewer.entities.remove(entity);
        }
      });
      entityMapRef.current.clear();
    },
    [],
  );

  const cleanup = useCallback(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;

    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }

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
      removeAllEntities(cesiumViewer);
    }

    hideTooltip();
  }, [viewer, hideTooltip, removeAllEntities]);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!cablesEnabled) {
      cleanup();
      return;
    }

    const store = useCablesStore.getState();

    // Fetch cables on first enable
    if (store.loadingState === 'idle' || store.loadingState === 'error') {
      const ac = new AbortController();
      abortRef.current = ac;

      useCablesStore.getState()._setLoading();
      fetchCables(ac.signal)
        .then((cables) => {
          if (!ac.signal.aborted) {
            useCablesStore.getState()._ingestCables(cables);
          }
        })
        .catch((err) => {
          if (!ac.signal.aborted) {
            useCablesStore.getState()._setError(
              err instanceof Error ? err.message : 'Failed to fetch cables',
            );
          }
        });
    }

    const syncCables = () => {
      if (cesiumViewer.isDestroyed()) return;

      const { cables, selectedCableSlug } = useCablesStore.getState();
      if (cables.length === 0) return;

      const currentIds = new Set<string>();

      for (const cable of cables) {
        currentIds.add(cable.id);
        const existing = entityMapRef.current.get(cable.id);

        if (!existing) {
          const entities = createCableEntities(cesiumViewer, cable, selectedCableSlug === cable.id);
          entityMapRef.current.set(cable.id, entities);
        } else {
          // Update selection state
          const isSelected = selectedCableSlug === cable.id;
          for (const entity of existing) {
            updateEntitySelection(entity, isSelected);
          }
        }
      }

      // Remove stale entities
      const toRemove: string[] = [];
      entityMapRef.current.forEach((_entities, id) => {
        if (!currentIds.has(id)) {
          toRemove.push(id);
        }
      });
      for (const id of toRemove) {
        const entities = entityMapRef.current.get(id);
        if (entities) {
          for (const entity of entities) {
            cesiumViewer.entities.remove(entity);
          }
        }
        entityMapRef.current.delete(id);
      }
    };

    syncCables();
    const unsubscribe = useCablesStore.subscribe(syncCables);
    unsubscribeRef.current = unsubscribe;

    // Hover handler
    const hoverHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const entityId = picked.id.id;
          const cableId = entityId.split('::')[0];
          const cable = useCablesStore.getState().cables.find((c) => c.id === cableId);
          if (cable) {
            showTooltip({
              name: cable.name,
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
          const cableId = entityId.split('::')[0];
          const cable = useCablesStore.getState().cables.find((c) => c.id === cableId);
          if (cable) {
            useCablesStore.getState().setSelectedCable(cable.id);
            return;
          }
        }
        useCablesStore.getState().setSelectedCable(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, cablesEnabled, cleanup, showTooltip, hideTooltip]);

  // Tooltip cleanup on unmount
  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}

function createCableEntities(
  viewer: CesiumViewer,
  cable: Cable,
  isSelected: boolean,
): Entity[] {
  const entities: Entity[] = [];

  for (let i = 0; i < cable.coordinates.length; i++) {
    const segment = cable.coordinates[i]!;
    if (segment.length < 2) continue;

    const positions = Cartesian3.fromDegreesArray(segment.flat() as number[]);

    const entity = viewer.entities.add({
      id: `${cable.id}::${i}`,
      polyline: new PolylineGraphics({
        positions,
        width: isSelected ? SELECTED_WIDTH : CABLE_WIDTH,
        material: isSelected ? createSelectedMaterial() : createDefaultMaterial(),
        clampToGround: true,
        classificationType: ClassificationType.BOTH,
      }),
    });

    entities.push(entity);
  }

  return entities;
}

function updateEntitySelection(entity: Entity, isSelected: boolean): void {
  if (!entity.polyline) return;

  entity.polyline.width = new ConstantProperty(isSelected ? SELECTED_WIDTH : CABLE_WIDTH);
  entity.polyline.material = isSelected ? createSelectedMaterial() : createDefaultMaterial();
}

function createDefaultMaterial(): ColorMaterialProperty {
  return new ColorMaterialProperty(CABLE_COLOR);
}

// Wrap the animated callback in a ColorMaterialProperty: a bare CallbackProperty has no
// getType() and crashes rendering with "t.getType is not a function" when set as material.
function createSelectedMaterial(): ColorMaterialProperty {
  const pulsingColor = new CallbackProperty(() => {
    const now = Date.now();
    const phase = ((now % PULSE_PERIOD_MS) / PULSE_PERIOD_MS) * Math.PI * 2;
    const alpha = 0.7 + 0.3 * Math.sin(phase);
    return SELECTED_COLOR.withAlpha(alpha);
  }, false);
  return new ColorMaterialProperty(pulsingColor);
}
