/**
 * OrbitPath — Renders the selected satellite's orbital trajectory as a
 * glowing cyan polyline on the Cesium globe at orbital altitude.
 *
 * Computes one full orbital period via the SGP4 propagator worker, then
 * displays the resulting positions as a polyline. Updates when selection
 * changes or every 60 seconds for the same satellite.
 */

import { useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  Entity,
  PolylineGlowMaterialProperty,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import type { TLEJsonRecord, ComputeOrbitRequest, ComputeOrbitResponse } from '@/lib/satellites/types';

const ORBIT_COLOR = Color.fromCssColorString('#22d3ee').withAlpha(0.6);
const ORBIT_WIDTH = 2;
const ORBIT_GLOW_POWER = 0.25;
const ORBIT_REFRESH_INTERVAL_MS = 60_000;
const ORBIT_SAMPLE_STEP_MS = 10_000;

export function OrbitPath() {
  const { viewer } = useCesium();
  const entityRef = useRef<Entity | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const currentNoradRef = useRef<number | null>(null);
  const refreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    // Create the orbit polyline entity (initially hidden)
    const entity = cesiumViewer.entities.add({
      show: false,
      polyline: {
        positions: [],
        width: ORBIT_WIDTH,
        material: new PolylineGlowMaterialProperty({
          glowPower: ORBIT_GLOW_POWER,
          color: ORBIT_COLOR,
        }),
        clampToGround: false,
      },
    });
    entityRef.current = entity;

    // Set up the worker for orbit computation
    const worker = new Worker(
      new URL('@/lib/satellites/propagator.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<ComputeOrbitResponse>) => {
      if (event.data.type !== 'orbit-result') return;
      if (!entityRef.current || cesiumViewer.isDestroyed()) return;

      const { noradId, positions, pointCount } = event.data;

      // Ensure the result is still for the currently selected satellite
      if (noradId !== currentNoradRef.current) return;

      if (pointCount === 0) {
        entityRef.current.show = false;
        return;
      }

      // Convert to Cartesian3 array
      const cartesians: Cartesian3[] = [];
      for (let i = 0; i < pointCount; i++) {
        const offset = i * 3;
        const lon = positions[offset]!;
        const lat = positions[offset + 1]!;
        const altKm = positions[offset + 2]!;
        cartesians.push(Cartesian3.fromDegrees(lon, lat, altKm * 1000));
      }

      if (entityRef.current.polyline) {
        (entityRef.current.polyline.positions as unknown as { setValue: (v: Cartesian3[]) => void }).setValue(cartesians);
      }
      entityRef.current.show = true;
    };

    const computeOrbit = () => {
      const { selectedNoradId, tleRecords } = useSatellitesStore.getState();

      if (selectedNoradId === null) {
        if (entityRef.current) entityRef.current.show = false;
        currentNoradRef.current = null;
        return;
      }

      const tleRecord = tleRecords.find(
        (r: TLEJsonRecord) => r.NORAD_CAT_ID === selectedNoradId,
      );
      if (!tleRecord) {
        if (entityRef.current) entityRef.current.show = false;
        return;
      }

      currentNoradRef.current = selectedNoradId;

      // Compute orbital period: period_min = 1440 / mean_motion
      const periodMin = 1440 / tleRecord.MEAN_MOTION;
      const periodMs = periodMin * 60 * 1000;

      const msg: ComputeOrbitRequest = {
        type: 'computeOrbit',
        tleRecord,
        periodMs,
        sampleStepMs: ORBIT_SAMPLE_STEP_MS,
        startTime: Date.now(),
      };

      workerRef.current?.postMessage(msg);
    };

    // Subscribe to selection changes
    let prevNoradId: number | null = null;
    const unsubscribe = useSatellitesStore.subscribe((state) => {
      if (state.selectedNoradId !== prevNoradId) {
        prevNoradId = state.selectedNoradId;
        computeOrbit();
      }
    });

    // Initial computation
    computeOrbit();

    // Periodic refresh for the same selected satellite
    refreshTimerRef.current = setInterval(computeOrbit, ORBIT_REFRESH_INTERVAL_MS);

    return () => {
      unsubscribe();
      if (refreshTimerRef.current) {
        clearInterval(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      if (workerRef.current) {
        workerRef.current.terminate();
        workerRef.current = null;
      }
      if (!cesiumViewer.isDestroyed() && entityRef.current) {
        cesiumViewer.entities.remove(entityRef.current);
      }
      entityRef.current = null;
    };
  }, [viewer]);

  return null;
}
