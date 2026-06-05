/**
 * PlaybackSatellites — renders satellite positions at the playback cursor time.
 *
 * Active when `mode === 'playback'` AND `playLayers.satellites === true`.
 *
 * ## Design
 *
 * - Spawns a **dedicated** SGP4 worker (separate from the live propagator) so
 *   playback satellite positions never interfere with real-time propagation.
 * - Pre-filters TLE records by `categoryFilters` before sending to the worker,
 *   reducing computation for disabled categories (e.g. Starlink-off cuts ~75%).
 * - Propagation requests are **throttled**: a new request is sent only when
 *   `currentTime` has advanced by ≥ `SIM_UPDATE_THRESHOLD_MS` simulated
 *   milliseconds since the last request.  At 60 min/s this fires ~4 times per
 *   real second — smooth enough for slowly-moving orbital bodies.
 * - When toggled off or when mode switches to live, the worker is terminated
 *   and the Cesium PointPrimitiveCollection is destroyed immediately.
 *
 * ## Mount
 *
 * Mounted from inside `PlaybackLayer` (not Globe.tsx directly).
 */

import { useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  PointPrimitiveCollection,
  Cartesian3,
  Cartesian2,
  Color,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  type PointPrimitive,
  type Viewer as CesiumViewer,
} from 'cesium';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { classifySatellite, type SatelliteType } from '@/lib/satellites/category';
import type { PropagateRequest, PropagateResponse } from '@/lib/satellites/propagator.worker';
import type { TLEJsonRecord } from '@/lib/satellites/types';
import { FLOATS_PER_SATELLITE } from '@/lib/satellites/types';
import { requestRender } from '@/lib/cesium';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * Satellite colours must match those in SatelliteLayer.tsx so playback is
 * visually consistent with live mode.
 */
const CATEGORY_COLOR: Record<SatelliteType, Color> = {
  starlink: Color.fromCssColorString('#22d3ee').withAlpha(0.7),
  oneweb:   Color.fromCssColorString('#a78bfa').withAlpha(0.85),
  gps:      Color.fromCssColorString('#4ade80'),
  weather:  Color.fromCssColorString('#38bdf8').withAlpha(0.9),
  iss:      Color.fromCssColorString('#f59e0b'),
  science:  Color.fromCssColorString('#f472b6').withAlpha(0.9),
  debris:   Color.fromCssColorString('#94a3b8').withAlpha(0.55),
  military: Color.fromCssColorString('#ef4444'),
  other:    Color.fromCssColorString('#ffffff').withAlpha(0.8),
};

const PIXEL_SIZE = 3;

/**
 * Minimum simulated-time delta (ms) before sending a new propagation request.
 * 15 s simulated = 0.25 real seconds at 60 min/s — gives ~4 fps for satellites.
 */
const SIM_UPDATE_THRESHOLD_MS = 15_000;

/**
 * Maximum |playbackTime − TLE epoch| (days) before a satellite is hidden in
 * playback. SGP4 grows unreliable beyond ~2 weeks from epoch; with a fresh
 * "active" catalog and the ≤5-day playback retention window, in-window
 * satellites stay well inside this bound — only genuinely stale element sets
 * are dropped when scrubbing to the far edge, avoiding wildly-wrong dots.
 */
const PLAYBACK_TLE_MAX_AGE_DAYS = 14;

// Reusable scratch Cartesian3. Cesium clones the value on PointPrimitive.position
// assignment and inside collection.add({ position }), so a single shared instance
// is safe and avoids a per-satellite allocation on every propagation sync.
const SCRATCH_POSITION = new Cartesian3();

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function PlaybackSatellites() {
  const { viewer } = useCesium();

  const mode        = usePlaybackStore((s) => s.mode);
  const currentTime = usePlaybackStore((s) => s.currentTime);

  const satellitesEnabled = useSatellitesStore((s) => s.satellitesEnabled);
  const tleRecords      = useSatellitesStore((s) => s.tleRecords);
  const categoryFilters = useSatellitesStore((s) => s.categoryFilters);

  const active = mode === 'playback' && satellitesEnabled;

  // Cesium rendering state
  const collectionRef = useRef<PointPrimitiveCollection | null>(null);
  const pointMapRef   = useRef<Map<number, PointPrimitive>>(new Map());

  // Worker state
  const workerRef = useRef<Worker | null>(null);
  // Click handler for satellite selection
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);

  // Pre-filtered TLE records (recomputed when tleRecords or categoryFilters change)
  const filteredRef = useRef<TLEJsonRecord[]>([]);
  // noradId → name lookup for colour classification inside syncPositions
  const nameMapRef  = useRef<Map<number, string>>(new Map());
  // Last simulated time we sent a propagation request for
  const lastPropTimeRef = useRef<number | null>(null);

  // ---------------------------------------------------------------------------
  // Stable sync callback — always reads from refs so the worker onmessage
  // closure captures the latest state without recreating the handler.
  // ---------------------------------------------------------------------------
  const syncRef = useRef<((positions: Float32Array, count: number) => void) | null>(null);

  // Reassign on every render so syncRef.current is always current
  syncRef.current = (positions: Float32Array, count: number) => {
    const coll = collectionRef.current;
    if (!coll || coll.isDestroyed()) return;

    const map  = pointMapRef.current;
    const seen = new Set<number>();

    for (let i = 0; i < count; i++) {
      const off     = i * FLOATS_PER_SATELLITE;
      const noradId = positions[off]!;
      const lon     = positions[off + 1]!;
      const lat     = positions[off + 2]!;
      const altKm   = positions[off + 3]!;

      seen.add(noradId);

      Cartesian3.fromDegrees(lon, lat, altKm * 1_000, undefined, SCRATCH_POSITION);
      const existing = map.get(noradId);

      if (existing) {
        existing.position = SCRATCH_POSITION;
        existing.show = true;
      } else {
        const name  = nameMapRef.current.get(noradId) ?? '';
        const cat   = classifySatellite(name, noradId);
        const color = CATEGORY_COLOR[cat];
        const pt    = coll.add({
          position:  SCRATCH_POSITION,
          color,
          pixelSize: PIXEL_SIZE,
          id:        noradId,
          // No disableDepthTestDistance — matches live SatelliteLayer (default 0):
          // full depth testing enabled so the globe occludes far-side satellites.
        });
        map.set(noradId, pt);
      }
    }

    // Hide any points no longer in the propagation batch (category toggled off)
    map.forEach((pt, id) => {
      if (!seen.has(id)) pt.show = false;
    });

    // Mark scene dirty so toggling categories / pausing shows the update immediately
    const v = viewer as CesiumViewer | undefined;
    requestRender(v);
  };

  // ---------------------------------------------------------------------------
  // Keep filteredRef and nameMapRef up-to-date; reset propagation on change
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const filtered = tleRecords.filter((r) => {
      const cat = classifySatellite(r.OBJECT_NAME, r.NORAD_CAT_ID);
      return categoryFilters[cat];
    });
    filteredRef.current = filtered;

    const nameMap = new Map<number, string>();
    for (const r of filtered) nameMap.set(r.NORAD_CAT_ID, r.OBJECT_NAME);
    nameMapRef.current = nameMap;

    // Force re-propagation on next opportunity
    lastPropTimeRef.current = null;
  }, [tleRecords, categoryFilters]);

  // ---------------------------------------------------------------------------
  // Setup / teardown: Cesium collection + worker
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (!active) {
      workerRef.current?.terminate();
      workerRef.current = null;

      if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
        clickHandlerRef.current.destroy();
        clickHandlerRef.current = null;
      }

      if (collectionRef.current) {
        if (!v.isDestroyed()) v.scene.primitives.remove(collectionRef.current);
        if (!collectionRef.current.isDestroyed()) collectionRef.current.destroy();
        collectionRef.current = null;
      }
      pointMapRef.current.clear();
      lastPropTimeRef.current = null;
      return;
    }

    // Create PointPrimitiveCollection for satellite dots
    const coll = new PointPrimitiveCollection();
    v.scene.primitives.add(coll);
    collectionRef.current = coll;

    // Spawn a dedicated propagator worker (separate from the live 1-Hz worker)
    try {
      const worker = new Worker(
        new URL('../../lib/satellites/propagator.worker.ts', import.meta.url),
        { type: 'module' },
      );
      worker.onmessage = (event: MessageEvent<PropagateResponse>) => {
        syncRef.current?.(event.data.positions, event.data.count);
      };
      workerRef.current = worker;
    } catch (err) {
      console.warn('[PlaybackSatellites] Worker spawn failed:', err);
    }

    // Click handler — mirrors SatelliteLayer.tsx: numeric id on the point
    // primitive identifies the satellite; call setSelectedSatellite to open
    // the existing SatelliteInspector and trigger the cross-clear that clears
    // any open flight selection.
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const id = picked.primitive.id;
          if (typeof id === 'number' && pointMapRef.current.has(id)) {
            useSatellitesStore.getState().setSelectedSatellite(id);
            return;
          }
        }
      } catch {
        // Ignore Cesium pick errors silently
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;

      if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
        clickHandlerRef.current.destroy();
        clickHandlerRef.current = null;
      }

      if (collectionRef.current) {
        if (!v.isDestroyed()) v.scene.primitives.remove(collectionRef.current);
        if (!collectionRef.current.isDestroyed()) collectionRef.current.destroy();
        collectionRef.current = null;
      }
      pointMapRef.current.clear();
      lastPropTimeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, active]);

  // ---------------------------------------------------------------------------
  // Send throttled propagation requests when cursor advances
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!active) return;
    const w       = workerRef.current;
    const records = filteredRef.current;
    if (!w || records.length === 0) return;

    const last = lastPropTimeRef.current;
    if (last !== null && Math.abs(currentTime - last) < SIM_UPDATE_THRESHOLD_MS) return;

    lastPropTimeRef.current = currentTime;
    const msg: PropagateRequest = {
      type: 'propagate',
      tleJsonRecords: records,
      currentTime,
      maxEpochAgeDays: PLAYBACK_TLE_MAX_AGE_DAYS,
    };
    w.postMessage(msg);
  }, [active, currentTime]);

  // ---------------------------------------------------------------------------
  // Force immediate re-propagation when filter/records change (handles pause)
  // ---------------------------------------------------------------------------

  useEffect(() => {
    if (!active) return;
    const w       = workerRef.current;
    const records = filteredRef.current;
    if (!w || records.length === 0) return;

    // Read current playback time directly from the store to avoid stale closure
    const time = usePlaybackStore.getState().currentTime;
    lastPropTimeRef.current = time;
    w.postMessage({
      type: 'propagate',
      tleJsonRecords: records,
      currentTime: time,
      maxEpochAgeDays: PLAYBACK_TLE_MAX_AGE_DAYS,
    } as PropagateRequest);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tleRecords, categoryFilters]);

  return null;
}
