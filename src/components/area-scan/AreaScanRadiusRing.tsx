/**
 * AreaScanRadiusRing — draws an amber ellipse on the globe surface showing the
 * current Area Scan radius centred on the scan point.
 *
 * Renders inside the Cesium <ResiumViewer>. Uses Cesium Entities so ring
 * changes participate in requestRenderMode (Cesium's dirty-flag system) and
 * trigger renders automatically. We also call scene.requestRender() explicitly
 * after add/remove for safety.
 *
 * Also renders a small crosshair point at the scan center.
 *
 * ── Ring visibility over Google Photorealistic 3D Tiles ────────────────────
 * Problem: at height 0 (WGS84 ellipsoid), both the fill and outline are buried
 * under the photorealistic tile surface (buildings, terrain mesh, etc.).
 *
 * Solution — two complementary primitives:
 *
 * 1. Fill ellipse  (EllipseGraphics, ClassificationType.BOTH)
 *    ClassificationType.BOTH instructs Cesium to rasterise the filled ellipse
 *    directly onto both terrain AND 3D tile geometry — the canonical "drape on
 *    tiles" approach.  The `height` property is intentionally omitted because
 *    classified/draped primitives ignore it; they follow the surface.
 *
 * 2. Outline ring  (PolylineGraphics, depthFailMaterial)
 *    ClassificationPrimitive (used by EllipseGraphics when classificationType
 *    is set) does NOT support outline geometry, so the outline is rendered as a
 *    separate PolylineGraphics entity.  Setting `depthFailMaterial` to the same
 *    amber colour as `material` guarantees the ring outline is always visible:
 *    when the polyline passes depth test (above tile surface) it uses `material`;
 *    when it fails (below tile surface) it falls back to `depthFailMaterial` —
 *    same colour, always rendered.
 *
 * Appearance when Photoreal 3D Tiles are OFF: identical to the original design
 * (subtle amber fill + faint amber stroke) because both layers simply render
 * on the WGS84 ellipsoid surface without any occlusion issue.
 */

import { useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  ClassificationType,
  Color,
  type Entity as CesiumEntity,
} from 'cesium';
import { useAreaScanStore } from '@/store/useAreaScanStore';

const RING_FILL_COLOR = Color.fromCssColorString('#f59e0b').withAlpha(0.06);
const RING_OUTLINE_COLOR = Color.fromCssColorString('#f59e0b').withAlpha(0.55);
const CENTER_COLOR = Color.fromCssColorString('#f59e0b').withAlpha(0.9);

// 360 segments = 1° per segment, matching EllipseGraphics default granularity.
const RING_SEGMENTS = 360;

/**
 * Generate a closed geodesic ring as Cartesian3 positions.
 *
 * Uses the spherical "destination given bearing and distance" formula so the
 * ring correctly follows Earth's curvature at all radii (1–3 000 km).
 * The last point equals the first, closing the polyline.
 */
function geodesicCirclePositions(
  centerLat: number,
  centerLon: number,
  radiusM: number,
  segments = RING_SEGMENTS,
): Cartesian3[] {
  const d = radiusM / 6_371_000; // angular distance in radians
  const lat0 = centerLat * (Math.PI / 180);
  const lon0 = centerLon * (Math.PI / 180);
  const positions: Cartesian3[] = [];
  for (let i = 0; i <= segments; i++) {
    const bearing = (2 * Math.PI * i) / segments;
    const lat1 = Math.asin(
      Math.sin(lat0) * Math.cos(d) + Math.cos(lat0) * Math.sin(d) * Math.cos(bearing),
    );
    const lon1 =
      lon0 +
      Math.atan2(
        Math.sin(bearing) * Math.sin(d) * Math.cos(lat0),
        Math.cos(d) - Math.sin(lat0) * Math.sin(lat1),
      );
    positions.push(Cartesian3.fromRadians(lon1, lat1, 0));
  }
  return positions;
}

export function AreaScanRadiusRing() {
  const { viewer } = useCesium();
  const areaScanEnabled = useAreaScanStore((s) => s.areaScanEnabled);
  const scanPoint = useAreaScanStore((s) => s.scanPoint);
  const scanRadiusKm = useAreaScanStore((s) => s.scanRadiusKm);

  const ringFillRef = useRef<CesiumEntity | null>(null);
  const ringOutlineRef = useRef<CesiumEntity | null>(null);
  const centerEntityRef = useRef<CesiumEntity | null>(null);

  useEffect(() => {
    if (!viewer) return;

    // Remove previous entities
    if (ringFillRef.current) {
      viewer.entities.remove(ringFillRef.current);
      ringFillRef.current = null;
    }
    if (ringOutlineRef.current) {
      viewer.entities.remove(ringOutlineRef.current);
      ringOutlineRef.current = null;
    }
    if (centerEntityRef.current) {
      viewer.entities.remove(centerEntityRef.current);
      centerEntityRef.current = null;
    }

    if (!areaScanEnabled || !scanPoint) {
      viewer.scene.requestRender();
      return;
    }

    const pos = Cartesian3.fromDegrees(scanPoint.lon, scanPoint.lat, 0);
    const radiusM = scanRadiusKm * 1000;

    // Fill ellipse — draped onto terrain AND 3D tile surfaces via ClassificationType.BOTH.
    // `height` is intentionally omitted (draped primitives ignore it).
    ringFillRef.current = viewer.entities.add({
      position: pos,
      ellipse: {
        semiMajorAxis: radiusM,
        semiMinorAxis: radiusM,
        material: RING_FILL_COLOR,
        classificationType: ClassificationType.BOTH,
        granularity: Math.PI / 180,
      },
    });

    // Outline ring — polyline with depthFailMaterial === material so the
    // amber stroke is always visible whether it's above or below tile/terrain
    // geometry (depth pass → material; depth fail → depthFailMaterial).
    ringOutlineRef.current = viewer.entities.add({
      polyline: {
        positions: geodesicCirclePositions(scanPoint.lat, scanPoint.lon, radiusM),
        width: 2,
        material: RING_OUTLINE_COLOR,
        depthFailMaterial: RING_OUTLINE_COLOR,
      },
    });

    // Center marker
    centerEntityRef.current = viewer.entities.add({
      position: pos,
      point: {
        pixelSize: 8,
        color: CENTER_COLOR,
        outlineColor: Color.BLACK.withAlpha(0.6),
        outlineWidth: 1,
      },
    });

    viewer.scene.requestRender();

    return () => {
      if (!viewer.isDestroyed()) {
        if (ringFillRef.current) {
          viewer.entities.remove(ringFillRef.current);
          ringFillRef.current = null;
        }
        if (ringOutlineRef.current) {
          viewer.entities.remove(ringOutlineRef.current);
          ringOutlineRef.current = null;
        }
        if (centerEntityRef.current) {
          viewer.entities.remove(centerEntityRef.current);
          centerEntityRef.current = null;
        }
        viewer.scene.requestRender();
      }
    };
  }, [viewer, areaScanEnabled, scanPoint, scanRadiusKm]);

  return null;
}
