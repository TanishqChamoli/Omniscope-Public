/**
 * DrawLayer — Cesium rendering for the drawing intel tools.
 *
 * Mounted inside the Resium `<Viewer>` so it can reach the live viewer via
 * `useCesium()`. It is purely a *renderer*: it subscribes to the draw stores and
 * reflects their state onto the globe as ground-clamped polylines, polygons +
 * point markers. All interaction (click → addVertex, double-click → commit,
 * Esc → cancel) lives in Globe.tsx; all geometry/maths lives in `@/lib/draw`.
 *
 * Four independent concerns, one effect each (so a change to one never churns
 * the others):
 *
 *  1. **Draft** — the in-progress path for whichever tool is active. Line tools
 *     (MEASURE / TRIPWIRE) draw an open amber polyline with a rubber-band to the
 *     cursor; the GEOFENCE tool draws a translucent filled polygon with a dashed
 *     closing segment. Both show cyan vertex dots.
 *  2. **Measure** — the finished MEASURE path, drawn cyan with vertex dots.
 *  3. **Tripwire** — the persisted TRIPWIRE line, drawn as a distinct dashed
 *     amber polyline with bold end caps.
 *  4. **Geofence** — the persisted GEOFENCE zones (drawn = amber, choke-point =
 *     cyan): a translucent fill, an outlined ring, and a name label. Keyed on a
 *     geometry signature so live occupancy updates never re-render the polygons.
 *
 * Every polyline/polygon is `clampToGround` / `ClassificationType.BOTH` so it
 * drapes over terrain *and* Google Photorealistic 3D Tiles; points + labels
 * clamp to ground and use a finite `disableDepthTestDistance` so they stay
 * visible against the surface near the camera (matching the app's ground graphics).
 *
 * Each effect adds only its own entities and removes exactly those in its
 * cleanup, so React's normal effect lifecycle keeps the globe in sync on every
 * state change and on unmount — no shared mutable entity bookkeeping.
 */

import { useEffect } from 'react';
import { useCesium } from 'resium';
import {
  Cartesian3,
  ClassificationType,
  Color,
  HeightReference,
  LabelStyle,
  PolygonHierarchy,
  PolylineDashMaterialProperty,
  VerticalOrigin,
  type Entity as CesiumEntity,
} from 'cesium';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';
import { ringCentroid, type LatLon } from '@/lib/draw/geometry';
import { useDrawStore } from '@/store/useDrawStore';
import { useMeasureStore } from '@/store/useMeasureStore';
import { useTripwireStore } from '@/store/useTripwireStore';
import { useGeofenceStore } from '@/store/useGeofenceStore';

const AMBER = Color.fromCssColorString('#f59e0b');
const CYAN = Color.fromCssColorString('#22d3ee');

const DRAFT_LINE_COLOR = AMBER.withAlpha(0.9);
const DRAFT_VERTEX_COLOR = CYAN.withAlpha(0.95);
const DRAFT_FILL_COLOR = AMBER.withAlpha(0.12);
const MEASURE_LINE_COLOR = CYAN.withAlpha(0.9);
const MEASURE_VERTEX_COLOR = CYAN.withAlpha(0.95);
const TRIPWIRE_LINE_COLOR = AMBER.withAlpha(0.95);
const TRIPWIRE_CAP_COLOR = AMBER.withAlpha(1);
const OUTLINE_COLOR = Color.BLACK.withAlpha(0.6);
const LABEL_OUTLINE_COLOR = Color.BLACK.withAlpha(0.85);

// Finished geofence zones: amber for user-drawn, cyan for choke-point presets.
const GEOFENCE_DRAWN_COLOR = AMBER;
const GEOFENCE_CHOKE_COLOR = CYAN;
const GEOFENCE_LABEL_FONT = '600 12px "JetBrains Mono", ui-monospace, monospace';

function toCartesians(points: readonly LatLon[]): Cartesian3[] {
  return points.map((p) => Cartesian3.fromDegrees(p.lon, p.lat));
}

export function DrawLayer() {
  const { viewer } = useCesium();
  const mode = useDrawStore((s) => s.mode);
  const draft = useDrawStore((s) => s.draft);
  const cursor = useDrawStore((s) => s.cursor);
  const measurePath = useMeasureStore((s) => s.path);
  const tripwireLine = useTripwireStore((s) => s.line);
  // Geometry-only signature for finished geofence zones: changes when a zone is
  // added / removed / renamed / re-sourced, but NOT on per-poll member updates —
  // so live counting never churns the globe polygons.
  const zoneSig = useGeofenceStore((s) =>
    s.zones.map((z) => `${z.id}:${z.source}:${z.ring.length}:${z.name}`).join('|'),
  );

  // ── Draft (in-progress) path: amber line/polygon + rubber-band + cyan vertices ──
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return;

    const added: CesiumEntity[] = [];
    const drawing = mode !== 'none' && draft.length > 0;

    if (drawing && mode === 'geofence') {
      // Closed-polygon preview: translucent fill once a triangle is implied,
      // an amber chain to the live cursor, and a dashed segment hinting closure.
      const previewVerts = cursor ? [...draft, cursor] : draft;

      if (previewVerts.length >= 3) {
        added.push(
          viewer.entities.add({
            polygon: {
              hierarchy: new PolygonHierarchy(toCartesians(previewVerts)),
              material: DRAFT_FILL_COLOR,
              classificationType: ClassificationType.BOTH,
            },
          }),
        );
      }

      const chain = cursor ? [...draft, cursor] : [...draft];
      if (chain.length >= 2) {
        added.push(
          viewer.entities.add({
            polyline: {
              positions: toCartesians(chain),
              width: 2,
              clampToGround: true,
              material: DRAFT_LINE_COLOR,
              classificationType: ClassificationType.BOTH,
            },
          }),
        );
      }

      if (previewVerts.length >= 3) {
        const closing = [previewVerts[previewVerts.length - 1]!, previewVerts[0]!];
        added.push(
          viewer.entities.add({
            polyline: {
              positions: toCartesians(closing),
              width: 1.5,
              clampToGround: true,
              material: new PolylineDashMaterialProperty({
                color: DRAFT_LINE_COLOR,
                dashLength: 12,
              }),
              classificationType: ClassificationType.BOTH,
            },
          }),
        );
      }
    } else if (drawing) {
      // Line tools (MEASURE / TRIPWIRE): open polyline + rubber-band to cursor.
      const positions = toCartesians(draft);
      if (cursor) positions.push(Cartesian3.fromDegrees(cursor.lon, cursor.lat));

      if (positions.length >= 2) {
        added.push(
          viewer.entities.add({
            polyline: {
              positions,
              width: 2,
              clampToGround: true,
              material: DRAFT_LINE_COLOR,
              classificationType: ClassificationType.BOTH,
            },
          }),
        );
      }
    }

    if (drawing) {
      for (const p of draft) {
        added.push(
          viewer.entities.add({
            position: Cartesian3.fromDegrees(p.lon, p.lat),
            point: {
              pixelSize: 7,
              color: DRAFT_VERTEX_COLOR,
              outlineColor: OUTLINE_COLOR,
              outlineWidth: 1,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
            },
          }),
        );
      }
    }

    requestRender(viewer);
    return () => {
      if (viewer.isDestroyed()) return;
      for (const e of added) viewer.entities.remove(e);
      requestRender(viewer);
    };
  }, [viewer, mode, draft, cursor]);

  // ── Finished MEASURE path: cyan line + vertices ─────────────────────────────
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return;

    const added: CesiumEntity[] = [];

    if (measurePath && measurePath.length >= 2) {
      added.push(
        viewer.entities.add({
          polyline: {
            positions: toCartesians(measurePath),
            width: 2,
            clampToGround: true,
            material: MEASURE_LINE_COLOR,
            classificationType: ClassificationType.BOTH,
          },
        }),
      );

      for (const p of measurePath) {
        added.push(
          viewer.entities.add({
            position: Cartesian3.fromDegrees(p.lon, p.lat),
            point: {
              pixelSize: 7,
              color: MEASURE_VERTEX_COLOR,
              outlineColor: OUTLINE_COLOR,
              outlineWidth: 1,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
            },
          }),
        );
      }
    }

    requestRender(viewer);
    return () => {
      if (viewer.isDestroyed()) return;
      for (const e of added) viewer.entities.remove(e);
      requestRender(viewer);
    };
  }, [viewer, measurePath]);

  // ── TRIPWIRE line: dashed amber polyline + bold end caps ────────────────────
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return;

    const added: CesiumEntity[] = [];

    if (tripwireLine && tripwireLine.length >= 2) {
      added.push(
        viewer.entities.add({
          polyline: {
            positions: toCartesians(tripwireLine),
            width: 3,
            clampToGround: true,
            material: new PolylineDashMaterialProperty({
              color: TRIPWIRE_LINE_COLOR,
              dashLength: 16,
            }),
            classificationType: ClassificationType.BOTH,
          },
        }),
      );

      // Bold end caps at the first + last vertex mark the wire's extent.
      for (const idx of [0, tripwireLine.length - 1]) {
        const p = tripwireLine[idx]!;
        added.push(
          viewer.entities.add({
            position: Cartesian3.fromDegrees(p.lon, p.lat),
            point: {
              pixelSize: 9,
              color: TRIPWIRE_CAP_COLOR,
              outlineColor: OUTLINE_COLOR,
              outlineWidth: 1,
              heightReference: HeightReference.CLAMP_TO_GROUND,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
            },
          }),
        );
      }
    }

    requestRender(viewer);
    return () => {
      if (viewer.isDestroyed()) return;
      for (const e of added) viewer.entities.remove(e);
      requestRender(viewer);
    };
  }, [viewer, tripwireLine]);

  // ── Finished GEOFENCE zones: translucent fill + outlined ring + name label ──
  // Re-runs only when the zone geometry signature changes (add/remove/rename),
  // never on per-poll occupancy updates. Drawn zones are amber, choke-points cyan.
  useEffect(() => {
    if (!viewer || viewer.isDestroyed()) return;

    const added: CesiumEntity[] = [];
    const zones = useGeofenceStore.getState().zones;

    for (const zone of zones) {
      if (zone.ring.length < 3) continue;
      const color = zone.source === 'chokepoint' ? GEOFENCE_CHOKE_COLOR : GEOFENCE_DRAWN_COLOR;
      const positions = toCartesians(zone.ring);

      added.push(
        viewer.entities.add({
          polygon: {
            hierarchy: new PolygonHierarchy(positions),
            material: color.withAlpha(0.12),
            classificationType: ClassificationType.BOTH,
          },
        }),
      );

      // Closed outline drawn as a ground-clamped polyline (crisp on terrain + 3D
      // tiles, unlike a draped polygon's own outline).
      added.push(
        viewer.entities.add({
          polyline: {
            positions: [...positions, positions[0]!],
            width: 2,
            clampToGround: true,
            material: color.withAlpha(0.85),
            classificationType: ClassificationType.BOTH,
          },
        }),
      );

      const c = ringCentroid(zone.ring);
      added.push(
        viewer.entities.add({
          position: Cartesian3.fromDegrees(c.lon, c.lat),
          label: {
            text: zone.name,
            font: GEOFENCE_LABEL_FONT,
            fillColor: color,
            style: LabelStyle.FILL_AND_OUTLINE,
            outlineColor: LABEL_OUTLINE_COLOR,
            outlineWidth: 3,
            verticalOrigin: VerticalOrigin.CENTER,
            heightReference: HeightReference.CLAMP_TO_GROUND,
            disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
          },
        }),
      );
    }

    requestRender(viewer);
    return () => {
      if (viewer.isDestroyed()) return;
      for (const e of added) viewer.entities.remove(e);
      requestRender(viewer);
    };
  }, [viewer, zoneSig]);

  return null;
}
