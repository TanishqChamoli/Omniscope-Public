/**
 * HeatmapLayer — traffic-density heatmap overlay.
 *
 * ### What it shows
 * An aggregate density grid of the CURRENT live entities (ships and/or
 * aircraft, per the {@link useHeatmapStore} source selector). Each occupied
 * lat/lon cell is drawn as a translucent, ground-clamped rectangle coloured by
 * its normalized density on a blue→cyan→amber→red ramp — revealing shipping
 * lanes and flight corridors that individual markers don't make obvious.
 *
 * It is an OVERLAY: it does not hide or alter the individual marker layers; the
 * user toggles it independently and it composes on top of them.
 *
 * ### Performance approach (one batched primitive)
 * The whole grid is rendered as a SINGLE batched {@link GroundPrimitive} (or a
 * plain {@link Primitive} at `height: 0` where ground primitives are
 * unsupported) built from one {@link GeometryInstance} per occupied cell with a
 * per-instance colour, shaded by {@link PerInstanceColorAppearance}. This is the
 * same batched-instance strategy used by {@link ../flights/FlightTrails} and
 * {@link ../ships/ShipTrails}: O(1) draw calls, and the geometry count is
 * bounded by the grid resolution (≤ cols×rows cells), NOT the entity count, so
 * it stays smooth at global zoom with tens of thousands of entities.
 *
 * ### Recompute cadence (never per-frame)
 * The primitive is rebuilt (destroy old → build new) only on:
 *   - camera settle — a {@link useViewportStore} revision bump (debounced), so
 *     the cell size re-scales with zoom; and
 *   - a periodic data poll ({@link HEATMAP_POLL_MS}, debounced), to pick up
 *     moved/added/removed live entities.
 *   - opacity / source / enable changes.
 * A cheap content signature skips the rebuild (and the `requestRender`) when the
 * resulting grid is identical to the last one, so an idle scene stays idle under
 * `requestRenderMode`. `asynchronous: false` compiles the geometry synchronously
 * so the overlay appears without a one-frame gap.
 *
 * ### Live-only (v1)
 * The overlay tears down in playback mode and stays dark until live mode
 * resumes (a race-window guard in the recompute also clears it if a poll lands
 * while playback is activating but React's cleanup has not yet fired).
 *
 * Mount inside <ResiumViewer> (Globe.tsx).
 */

import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Color,
  ColorGeometryInstanceAttribute,
  GeometryInstance,
  GroundPrimitive,
  PerInstanceColorAppearance,
  Primitive,
  Rectangle,
  RectangleGeometry,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useHeatmapStore, type HeatmapSource } from '@/store/useHeatmapStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useViewportStore } from '@/store/useViewportStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import {
  computeDensityGrid,
  densityAlpha,
  densityColorStop,
  heatmapCellSizeForHeight,
  normalizeDensity,
  type DensityCell,
  type DensityGrid,
  type DensityPoint,
} from '@/lib/heatmap/density';
import { requestRender } from '@/lib/cesium';

/** Debounce for recompute triggers — coalesces fly-in revision spam + opacity drags. */
const RECOMPUTE_DEBOUNCE_MS = 250;

/** Periodic data-poll cadence: re-aggregate live positions a touch faster than the ~5 s feeds. */
const HEATMAP_POLL_MS = 5_000;

/**
 * Hard cap on rendered cells. The LOD cell sizes already bound the grid, but
 * this guards degenerate cases (very fine cells + globally-scattered entities)
 * from building an unbounded instance array — the densest cells are kept.
 */
const MAX_RENDER_CELLS = 5_000;

/** Gather lat/lon points for the selected source(s) from the live entity stores (read-only). */
function collectPoints(source: HeatmapSource): DensityPoint[] {
  const pts: DensityPoint[] = [];
  if (source === 'ships' || source === 'both') {
    for (const ship of useShipsStore.getState().ships.values()) {
      pts.push({ lat: ship.lat, lon: ship.lon });
    }
  }
  if (source === 'flights' || source === 'both') {
    for (const ac of useFlightsStore.getState().aircraft.values()) {
      pts.push({ lat: ac.latitude, lon: ac.longitude });
    }
  }
  return pts;
}

/**
 * Keep at most `max` cells, preferring the densest. The global `maxCount` (used
 * for normalization) is computed over ALL cells before capping, so dropping the
 * faintest cells never rescales the colour ramp.
 */
function capCells(cells: DensityCell[], max: number): DensityCell[] {
  if (cells.length <= max) return cells;
  return [...cells].sort((a, b) => b.count - a.count).slice(0, max);
}

/**
 * Compact, order-stable signature of the render inputs. Identical signatures ⇒
 * identical geometry ⇒ skip the rebuild (preserves `requestRenderMode` idle).
 */
function gridSignature(source: HeatmapSource, opacity: number, grid: DensityGrid): string {
  let s = `${source}|${opacity.toFixed(3)}|${grid.cellSizeDeg}|${grid.maxCount}|`;
  for (const c of grid.cells) s += `${c.col},${c.row}:${c.count};`;
  return s;
}

/** Build one batched primitive from the (already capped) density cells, or null if empty. */
function buildHeatmapPrimitive(
  scene: CesiumViewer['scene'],
  cells: DensityCell[],
  maxCount: number,
  opacity: number,
): GroundPrimitive | Primitive | null {
  const useGround = GroundPrimitive.isSupported(scene);
  const instances: GeometryInstance[] = [];

  for (const cell of cells) {
    const t = normalizeDensity(cell.count, maxCount);
    const alpha = densityAlpha(t, opacity);
    if (alpha <= 0) continue;
    const [r, g, b] = densityColorStop(t);
    const color = new Color(r / 255, g / 255, b / 255, alpha);
    const rectangle = Rectangle.fromDegrees(cell.west, cell.south, cell.east, cell.north);
    const geometry = useGround
      ? new RectangleGeometry({ rectangle })
      : new RectangleGeometry({
          rectangle,
          height: 0,
          vertexFormat: PerInstanceColorAppearance.VERTEX_FORMAT,
        });
    instances.push(
      new GeometryInstance({
        geometry,
        attributes: { color: ColorGeometryInstanceAttribute.fromColor(color) },
      }),
    );
  }

  if (instances.length === 0) return null;

  const appearance = new PerInstanceColorAppearance({ flat: true, translucent: true });
  return useGround
    ? new GroundPrimitive({ geometryInstances: instances, appearance, asynchronous: false })
    : new Primitive({ geometryInstances: instances, appearance, asynchronous: false });
}

export function HeatmapLayer() {
  const { viewer } = useCesium();
  const primitiveRef = useRef<GroundPrimitive | Primitive | null>(null);
  const signatureRef = useRef<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recomputeRef = useRef<() => void>(() => {});

  const heatmapEnabled = useHeatmapStore((s) => s.heatmapEnabled);
  const source = useHeatmapStore((s) => s.source);
  const opacity = useHeatmapStore((s) => s.opacity);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const cleanup = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    if (primitiveRef.current && v && !v.isDestroyed()) {
      v.scene.primitives.remove(primitiveRef.current);
      if (!primitiveRef.current.isDestroyed()) primitiveRef.current.destroy();
    }
    primitiveRef.current = null;
    signatureRef.current = null;
    requestRender(v);
  }, [viewer]);

  const scheduleRecompute = useCallback(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      recomputeRef.current();
    }, RECOMPUTE_DEBOUNCE_MS);
  }, []);

  // Main lifecycle: build/teardown the overlay and wire the recompute triggers.
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!heatmapEnabled || isPlayback) {
      cleanup();
      return;
    }

    const removeCurrent = () => {
      if (primitiveRef.current && !v.isDestroyed()) {
        v.scene.primitives.remove(primitiveRef.current);
        if (!primitiveRef.current.isDestroyed()) primitiveRef.current.destroy();
      }
      primitiveRef.current = null;
    };

    const recompute = () => {
      if (v.isDestroyed()) return;

      const { heatmapEnabled: enabled, opacity: op, source: src } = useHeatmapStore.getState();
      // Race-window guard: a queued recompute may fire just after toggle-off or
      // after playback activates but before this effect's cleanup runs.
      if (!enabled || usePlaybackStore.getState().mode === 'playback') {
        removeCurrent();
        signatureRef.current = null;
        requestRender(v);
        return;
      }

      const heightM = v.camera.positionCartographic?.height ?? Number.POSITIVE_INFINITY;
      const cellSizeDeg = heatmapCellSizeForHeight(heightM);
      const grid = computeDensityGrid(collectPoints(src), cellSizeDeg);

      const signature = gridSignature(src, op, grid);
      if (signature === signatureRef.current && primitiveRef.current) return; // idle no-op
      signatureRef.current = signature;

      removeCurrent();

      if (grid.cells.length === 0) {
        requestRender(v);
        return;
      }

      const cells = capCells(grid.cells, MAX_RENDER_CELLS);
      const primitive = buildHeatmapPrimitive(v.scene, cells, grid.maxCount, op);
      if (primitive) {
        v.scene.primitives.add(primitive);
        primitiveRef.current = primitive;
      }
      requestRender(v);
    };

    recomputeRef.current = recompute;

    // Build immediately on enable, then recompute on camera-settle + data poll.
    recompute();
    const unsubViewport = useViewportStore.subscribe(() => scheduleRecompute());
    const pollTimer = setInterval(scheduleRecompute, HEATMAP_POLL_MS);

    return () => {
      unsubViewport();
      clearInterval(pollTimer);
      cleanup();
    };
  }, [viewer, heatmapEnabled, source, isPlayback, cleanup, scheduleRecompute]);

  // Opacity changes re-shade the existing grid without tearing down the wiring.
  useEffect(() => {
    if (!heatmapEnabled || isPlayback) return;
    scheduleRecompute();
  }, [opacity, heatmapEnabled, isPlayback, scheduleRecompute]);

  return null;
}
