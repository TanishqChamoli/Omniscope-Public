import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Cartesian2,
  Color,
  ColorMaterialProperty,
  CallbackProperty,
  ClassificationType,
  Entity,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type Viewer as CesiumViewer,
} from 'cesium';
import { usePipelinesStore } from '@/store/usePipelinesStore';
import { fetchPipelines } from '@/lib/pipelines/client';
import { SUBSTANCE_COLORS, SUBSTANCE_LABELS, type Pipeline, type PipelineSubstance } from '@/lib/pipelines/types';
import { requestRender } from '@/lib/cesium';

const BASE_WIDTH = 2;
const SELECTED_WIDTH = 4;

// Per-substance base colors, parsed once (alpha applied per-frame from opacity).
const BASE_COLORS: Record<PipelineSubstance, Color> = {
  oil: Color.fromCssColorString(SUBSTANCE_COLORS.oil),
  gas: Color.fromCssColorString(SUBSTANCE_COLORS.gas),
};

// Defensive render budget — pipelines are static and small (~hundreds of
// vertices), but cap total rendered vertices so a future larger dataset swap
// can never flood the scene and crash rendering (cf. the airspace incident).
const MAX_RENDER_VERTICES = 250_000;

const SEGMENT_ID_SEP = '::';

export function PipelinesLayer() {
  const { viewer } = useCesium();
  const entityMapRef = useRef<Map<string, Entity[]>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const opacityRef = useRef(usePipelinesStore.getState().opacity);
  const selectedIdRef = useRef<string | null>(usePipelinesStore.getState().selectedPipelineId);

  const pipelinesEnabled = usePipelinesStore((s) => s.pipelinesEnabled);

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) tooltipElRef.current.style.display = 'none';
  }, []);

  const showTooltip = useCallback(
    (data: { name: string; substance: PipelineSubstance; screenX: number; screenY: number }) => {
      let el = tooltipElRef.current;
      if (!el) {
        el = document.createElement('div');
        el.style.cssText = `
          position: fixed;
          pointer-events: none;
          z-index: 9999;
          background: rgba(15, 23, 42, 0.92);
          border: 1px solid ${SUBSTANCE_COLORS.oil}88;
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
      const color = SUBSTANCE_COLORS[data.substance];
      el.innerHTML = `<strong style="color:${color}">${data.name}</strong> <span style="color:#94a3b8">· ${SUBSTANCE_LABELS[data.substance]}</span>`;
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

  const removeAllEntities = useCallback((v: CesiumViewer) => {
    entityMapRef.current.forEach((entities) => {
      for (const entity of entities) v.entities.remove(entity);
    });
    entityMapRef.current.clear();
  }, []);

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;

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
    if (v && !v.isDestroyed()) {
      removeAllEntities(v);
      requestRender(v);
    }
    hideTooltip();
  }, [viewer, removeAllEntities, hideTooltip]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!pipelinesEnabled) {
      cleanup();
      return;
    }

    const store = usePipelinesStore.getState();

    // Load once on first enable (or retry after a prior error).
    if (store.loadingState === 'idle' || store.loadingState === 'error') {
      const ac = new AbortController();
      abortRef.current = ac;
      usePipelinesStore.getState()._setLoading();
      fetchPipelines(ac.signal)
        .then((pipelines) => {
          if (ac.signal.aborted) return;
          if (pipelines.length === 0) {
            usePipelinesStore.getState()._setError('No pipeline data available');
            return;
          }
          usePipelinesStore.getState()._ingestPipelines(pipelines);
        })
        .catch((err) => {
          if (!ac.signal.aborted) {
            usePipelinesStore
              .getState()
              ._setError(err instanceof Error ? err.message : 'Failed to load pipelines');
          }
        });
    }

    const sync = () => {
      if (v.isDestroyed()) return;
      opacityRef.current = usePipelinesStore.getState().opacity;
      selectedIdRef.current = usePipelinesStore.getState().selectedPipelineId;

      const { pipelines } = usePipelinesStore.getState();
      if (pipelines.length === 0) {
        requestRender(v);
        return;
      }

      const currentIds = new Set<string>();
      let renderedVertices = 0;

      for (const pipeline of pipelines) {
        // Enforce the global vertex budget (defensive cap).
        if (renderedVertices >= MAX_RENDER_VERTICES) break;
        currentIds.add(pipeline.id);
        renderedVertices += pipeline.totalPoints;

        if (!entityMapRef.current.has(pipeline.id)) {
          const entities = createPipelineEntities(v, pipeline, opacityRef, selectedIdRef);
          entityMapRef.current.set(pipeline.id, entities);
        }
      }

      // Remove stale entities (e.g. if the dataset is ever replaced).
      const toRemove: string[] = [];
      entityMapRef.current.forEach((_entities, id) => {
        if (!currentIds.has(id)) toRemove.push(id);
      });
      for (const id of toRemove) {
        const entities = entityMapRef.current.get(id);
        if (entities) for (const entity of entities) v.entities.remove(entity);
        entityMapRef.current.delete(id);
      }

      requestRender(v);
    };

    sync();
    unsubscribeRef.current = usePipelinesStore.subscribe(sync);

    // Hover tooltip
    const hoverHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.endPosition);
        if (picked?.id instanceof Entity) {
          const pipelineId = picked.id.id.split(SEGMENT_ID_SEP)[0];
          const pipeline = usePipelinesStore.getState().pipelines.find((p) => p.id === pipelineId);
          if (pipeline) {
            showTooltip({
              name: pipeline.name,
              substance: pipeline.substance,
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

    // Click → select
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.id instanceof Entity) {
          const pipelineId = picked.id.id.split(SEGMENT_ID_SEP)[0];
          const pipeline = usePipelinesStore.getState().pipelines.find((p) => p.id === pipelineId);
          if (pipeline) {
            usePipelinesStore.getState().setSelectedPipeline(pipeline.id);
            return;
          }
        }
        usePipelinesStore.getState().setSelectedPipeline(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, pipelinesEnabled, cleanup, showTooltip, hideTooltip]);

  // Destroy tooltip element on unmount.
  useEffect(() => {
    return () => destroyTooltip();
  }, [destroyTooltip]);

  return null;
}

function createPipelineEntities(
  v: CesiumViewer,
  pipeline: Pipeline,
  opacityRef: { current: number },
  selectedIdRef: { current: string | null },
): Entity[] {
  const entities: Entity[] = [];
  const base = BASE_COLORS[pipeline.substance];

  // CallbackProperty (wrapped in ColorMaterialProperty / a width property) so
  // the opacity slider and selection state update per-frame WITHOUT rebuilding
  // entities — a single requestRender re-evaluates the callbacks. A bare
  // CallbackProperty as `material` would crash (no getType); the wrapper supplies it.
  const material = new ColorMaterialProperty(
    new CallbackProperty(() => {
      const selected = selectedIdRef.current === pipeline.id;
      if (selected) return base.brighten(0.5, new Color()).withAlpha(Math.max(opacityRef.current, 0.95));
      return base.withAlpha(opacityRef.current);
    }, false),
  );
  const width = new CallbackProperty(
    () => (selectedIdRef.current === pipeline.id ? SELECTED_WIDTH : BASE_WIDTH),
    false,
  );

  for (let i = 0; i < pipeline.coordinates.length; i++) {
    const segment = pipeline.coordinates[i]!;
    if (segment.length < 2) continue;

    const positions = Cartesian3.fromDegreesArray(segment.flat());
    const entity = v.entities.add({
      id: `${pipeline.id}${SEGMENT_ID_SEP}${i}`,
      polyline: {
        positions,
        width,
        material,
        clampToGround: true,
        classificationType: ClassificationType.BOTH,
      },
    });
    entities.push(entity);
  }

  return entities;
}
