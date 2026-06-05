/**
 * SatelliteFootprint — Renders a translucent circle on the Earth's surface
 * showing the selected satellite's useful coverage area (ε=10° elevation).
 *
 * Only visible while a satellite is selected. Updates every second
 * as the satellite moves. Uses Cesium Entity with EllipseGraphics
 * for the coverage circle.
 */

import { useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  Color,
  Entity,
  CallbackProperty,
  HeightReference,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { footprintRadiusKm } from '@/lib/satellites/footprint';
import { requestRender } from '@/lib/cesium';

const FLOATS_PER_SATELLITE = 5;
const FOOTPRINT_COLOR = Color.fromCssColorString('rgba(34, 211, 238, 0.15)');
const FOOTPRINT_OUTLINE_COLOR = Color.fromCssColorString('#22d3ee').withAlpha(0.6);

function computeFootprintRadiusMeters(altitudeKm: number): number {
  return footprintRadiusKm(altitudeKm) * 1000;
}

function getPositionForNorad(
  noradId: number,
  positions: Float32Array | null,
  positionCount: number,
): { lat: number; lon: number; altKm: number } | null {
  if (!positions) return null;
  const count = Math.min(positionCount, Math.floor(positions.length / FLOATS_PER_SATELLITE));
  for (let i = 0; i < count; i++) {
    const offset = i * FLOATS_PER_SATELLITE;
    if (positions[offset] === noradId) {
      return {
        lon: positions[offset + 1]!,
        lat: positions[offset + 2]!,
        altKm: positions[offset + 3]!,
      };
    }
  }
  return null;
}

export function SatelliteFootprint() {
  const { viewer } = useCesium();
  const entityRef = useRef<Entity | null>(null);
  const currentPosRef = useRef<{ lat: number; lon: number; altKm: number } | null>(null);

  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    const positionCallback = new CallbackProperty(() => {
      const pos = currentPosRef.current;
      if (!pos) return Cartesian3.fromDegrees(0, 0, 0);
      return Cartesian3.fromDegrees(pos.lon, pos.lat, 0);
    }, false);

    const semiMajorCallback = new CallbackProperty(() => {
      const pos = currentPosRef.current;
      if (!pos) return 0;
      return computeFootprintRadiusMeters(pos.altKm);
    }, false);

    const semiMinorCallback = new CallbackProperty(() => {
      const pos = currentPosRef.current;
      if (!pos) return 0;
      return computeFootprintRadiusMeters(pos.altKm);
    }, false);

    const entity = cesiumViewer.entities.add({
      position: positionCallback as unknown as Cartesian3,
      show: false,
      ellipse: {
        semiMajorAxis: semiMajorCallback as unknown as number,
        semiMinorAxis: semiMinorCallback as unknown as number,
        material: FOOTPRINT_COLOR,
        outline: true,
        outlineColor: FOOTPRINT_OUTLINE_COLOR,
        outlineWidth: 2,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        granularity: Math.PI / 180,
      },
    });
    entityRef.current = entity;

    const update = () => {
      const { selectedNoradId, positions, positionCount, showFootprint } = useSatellitesStore.getState();

      if (!showFootprint || selectedNoradId === null) {
        entity.show = false;
        currentPosRef.current = null;
        requestRender(cesiumViewer);
        return;
      }

      const pos = getPositionForNorad(selectedNoradId, positions, positionCount);
      if (!pos) {
        entity.show = false;
        currentPosRef.current = null;
        requestRender(cesiumViewer);
        return;
      }

      currentPosRef.current = pos;
      entity.show = true;
      requestRender(cesiumViewer);
    };

    update();
    const unsubscribe = useSatellitesStore.subscribe(update);

    const interval = setInterval(update, 1000);

    return () => {
      unsubscribe();
      clearInterval(interval);
      if (!cesiumViewer.isDestroyed() && entity) {
        cesiumViewer.entities.remove(entity);
      }
      entityRef.current = null;
    };
  }, [viewer]);

  return null;
}
