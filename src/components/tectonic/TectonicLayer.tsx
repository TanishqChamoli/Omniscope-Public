import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  ColorMaterialProperty,
  CallbackProperty,
  ClassificationType,
  Entity,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useTectonicStore } from '@/store/useTectonicStore';
import { fetchTectonicBoundaries } from '@/lib/tectonic/client';
import { BOUNDARY_COLORS, type BoundaryType, type TectonicBoundary } from '@/lib/tectonic/types';
import { requestRender } from '@/lib/cesium';

const LINE_WIDTH = 2;

// Pre-parse the per-type base colors once (alpha applied per-frame from opacity).
const BASE_COLORS: Record<BoundaryType, Color> = {
  subduction: Color.fromCssColorString(BOUNDARY_COLORS.subduction),
  ridge: Color.fromCssColorString(BOUNDARY_COLORS.ridge),
  transform: Color.fromCssColorString(BOUNDARY_COLORS.transform),
  divergent: Color.fromCssColorString(BOUNDARY_COLORS.divergent),
  other: Color.fromCssColorString(BOUNDARY_COLORS.other),
};

/**
 * TectonicLayer — renders the PB2002 plate-boundary network as ground-clamped
 * polylines, colored by boundary classification.
 *
 * Static dataset: fetched once on first enable (IndexedDB-cached, 30-day TTL)
 * and rendered identically in both live and playback modes. Each boundary
 * segment is a classification polyline (`clampToGround` + `ClassificationType.BOTH`)
 * so it drapes correctly over terrain and 3D tiles. Opacity is driven per-frame
 * from the store via a `CallbackProperty` so the slider updates without rebuild.
 */
export function TectonicLayer() {
  const { viewer } = useCesium();
  const entitiesRef = useRef<Entity[]>([]);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const opacityRef = useRef(useTectonicStore.getState().opacity);

  const tectonicEnabled = useTectonicStore((s) => s.tectonicEnabled);

  const removeAllEntities = useCallback((v: CesiumViewer) => {
    for (const entity of entitiesRef.current) {
      v.entities.remove(entity);
    }
    entitiesRef.current = [];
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
    if (v && !v.isDestroyed()) {
      removeAllEntities(v);
      requestRender(v);
    }
  }, [viewer, removeAllEntities]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!tectonicEnabled) {
      cleanup();
      return;
    }

    const store = useTectonicStore.getState();

    // Fetch once on first enable (or retry after a prior error).
    if (store.loadingState === 'idle' || store.loadingState === 'error') {
      const ac = new AbortController();
      abortRef.current = ac;
      useTectonicStore.getState()._setLoading();
      fetchTectonicBoundaries(ac.signal)
        .then((boundaries) => {
          if (!ac.signal.aborted) useTectonicStore.getState()._ingestBoundaries(boundaries);
        })
        .catch((err) => {
          if (!ac.signal.aborted) {
            useTectonicStore
              .getState()
              ._setError(err instanceof Error ? err.message : 'Failed to fetch tectonic boundaries');
          }
        });
    }

    const sync = () => {
      if (v.isDestroyed()) return;
      opacityRef.current = useTectonicStore.getState().opacity;
      const { boundaries } = useTectonicStore.getState();
      if (boundaries.length === 0 || entitiesRef.current.length > 0) {
        requestRender(v);
        return;
      }
      for (const boundary of boundaries) {
        const entity = createBoundaryEntity(v, boundary, opacityRef);
        if (entity) entitiesRef.current.push(entity);
      }
      requestRender(v);
    };

    sync();
    unsubscribeRef.current = useTectonicStore.subscribe(sync);

    return () => {
      cleanup();
    };
  }, [viewer, tectonicEnabled, cleanup]);

  return null;
}

function createBoundaryEntity(
  v: CesiumViewer,
  boundary: TectonicBoundary,
  opacityRef: { current: number },
): Entity | null {
  if (boundary.coordinates.length < 2) return null;

  const flat: number[] = [];
  for (const [lon, lat] of boundary.coordinates) {
    flat.push(lon, lat);
  }
  const positions = Cartesian3.fromDegreesArray(flat);
  const base = BASE_COLORS[boundary.type];

  // CallbackProperty inside ColorMaterialProperty: opacity slider updates the
  // alpha per-frame without rebuilding 200+ entities. A bare CallbackProperty
  // as `material` would crash (no getType); the wrapper supplies it.
  const material = new ColorMaterialProperty(
    new CallbackProperty(() => base.withAlpha(opacityRef.current), false),
  );

  return v.entities.add({
    id: `tectonic::${boundary.id}`,
    polyline: {
      positions,
      width: LINE_WIDTH,
      material,
      clampToGround: true,
      classificationType: ClassificationType.BOTH,
    },
  });
}
