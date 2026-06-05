import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  WebMapTileServiceImageryProvider,
  type ImageryLayer,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useGibsStore } from '@/store/useGibsStore';
import { GIBS_LAYERS, buildGibsUrlTemplate, gibsMimeType } from '@/lib/gibs/types';
import { requestRender } from '@/lib/cesium';

/**
 * GibsLayer — overlays a NASA GIBS WMTS product on top of the Cesium basemap.
 *
 * Unlike point/polyline layers this manages an `ImageryLayer` in
 * `viewer.imageryLayers`, which Globe.tsx repeatedly rebuilds: its imagery
 * effect calls `imageryLayers.removeAll()` (async, after fetching the base
 * provider) on every `imageryEnabled` / `showPlaceLabels` change. A timer-based
 * re-add would race that await, so instead this listens to the collection's
 * `layerAdded` / `layerRemoved` events and re-asserts the GIBS overlay back on
 * top whenever the collection is mutated by anyone other than itself (guarded
 * by `reassertingRef`, debounced by `requestAnimationFrame`). The overlay is
 * always appended last, so it sits above the graded base layer.
 *
 * Static imagery → renders identically in live and playback. Opacity is applied
 * directly to the layer's `alpha` in a separate cheap effect (no provider rebuild).
 */
export function GibsLayer() {
  const { viewer } = useCesium();
  const gibsLayerRef = useRef<ImageryLayer | null>(null);
  const reassertingRef = useRef(false);
  const rafRef = useRef<number | null>(null);

  const gibsEnabled = useGibsStore((s) => s.gibsEnabled);
  const selectedLayer = useGibsStore((s) => s.selectedLayer);
  const opacity = useGibsStore((s) => s.opacity);

  const removeGibs = useCallback((v: CesiumViewer) => {
    const layer = gibsLayerRef.current;
    gibsLayerRef.current = null;
    if (layer && !v.isDestroyed() && v.imageryLayers.contains(layer)) {
      reassertingRef.current = true;
      v.imageryLayers.remove(layer, true); // destroy
      reassertingRef.current = false;
    }
  }, []);

  const addGibs = useCallback((v: CesiumViewer) => {
    if (v.isDestroyed()) return;
    const { selectedLayer: id, opacity: alpha } = useGibsStore.getState();
    const config = GIBS_LAYERS[id];
    if (!config) return;

    reassertingRef.current = true;
    const prev = gibsLayerRef.current;
    gibsLayerRef.current = null;
    if (prev && v.imageryLayers.contains(prev)) {
      v.imageryLayers.remove(prev, true);
    }

    const provider = new WebMapTileServiceImageryProvider({
      url: buildGibsUrlTemplate(config),
      layer: config.layerName,
      style: 'default',
      format: gibsMimeType(config),
      tileMatrixSetID: config.tileMatrixSet,
      maximumLevel: config.maxLevel,
      tileWidth: 256,
      tileHeight: 256,
      credit: 'Imagery courtesy of NASA EOSDIS GIBS',
    });

    const layer = v.imageryLayers.addImageryProvider(provider);
    layer.alpha = alpha;
    gibsLayerRef.current = layer;
    reassertingRef.current = false;
    requestRender(v);
  }, []);

  // Lifecycle + re-assert on external imagery-collection mutations.
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!gibsEnabled) {
      removeGibs(v);
      requestRender(v);
      return;
    }

    addGibs(v);

    const scheduleReassert = () => {
      if (reassertingRef.current) return;
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        if (!v.isDestroyed() && useGibsStore.getState().gibsEnabled) addGibs(v);
      });
    };

    const onLayerAdded = (layer: ImageryLayer) => {
      if (reassertingRef.current) return;
      if (layer === gibsLayerRef.current) return;
      scheduleReassert();
    };
    const onLayerRemoved = (layer: ImageryLayer) => {
      if (reassertingRef.current) return;
      if (layer === gibsLayerRef.current) gibsLayerRef.current = null;
      scheduleReassert();
    };

    v.imageryLayers.layerAdded.addEventListener(onLayerAdded);
    v.imageryLayers.layerRemoved.addEventListener(onLayerRemoved);

    return () => {
      v.imageryLayers.layerAdded.removeEventListener(onLayerAdded);
      v.imageryLayers.layerRemoved.removeEventListener(onLayerRemoved);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      removeGibs(v);
      requestRender(v);
    };
  }, [viewer, gibsEnabled, selectedLayer, addGibs, removeGibs]);

  // Opacity → alpha. Cheap, no provider rebuild.
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;
    const layer = gibsLayerRef.current;
    if (layer) {
      layer.alpha = opacity;
      requestRender(v);
    }
  }, [viewer, opacity]);

  return null;
}
