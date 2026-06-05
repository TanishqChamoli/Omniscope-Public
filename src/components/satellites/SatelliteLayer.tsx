/**
 * SatelliteLayer — Renders up to ~8,000 satellites on the Cesium globe.
 *
 * Uses Cesium.PointPrimitiveCollection for efficient batch-rendered points
 * and a LabelCollection for per-satellite name labels. Positions update ~1Hz
 * from the satellites store's packed Float32Array.
 *
 * Label visibility is distance-conditioned (SAT_LABEL_MAX_DISTANCE) so labels
 * only appear when the camera is close to the orbital shell — keeping the
 * display uncluttered at global/regional view despite ~8k satellites.
 *
 * Satellites are colour-coded by category (Starlink=cyan, ISS=amber,
 * GPS/GNSS=green, Other=white). Each category can be toggled off from the
 * layer panel to declutter the view.
 *
 * Performance: O(n) iteration over the position array per update,
 * reuses Cartesian3 scratch instances, no allocations in the hot path.
 */

import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  BillboardCollection,
  PointPrimitiveCollection,
  LabelCollection,
  DistanceDisplayCondition,
  Cartesian3,
  Color,
  NearFarScalar,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  VerticalOrigin,
  HorizontalOrigin,
  LabelStyle,
  type Billboard,
  type PointPrimitive,
  type Label,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useSatellitesStore, DEFAULT_POINT_SIZE } from '@/store/useSatellitesStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useVisibleCountsStore } from '@/store/useVisibleCountsStore';
import type { TLEJsonRecord } from '@/lib/satellites/types';
import { classifySatellite, type SatelliteType } from '@/lib/satellites/category';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';
import { getHaloIcon } from '@/components/icons/glyphs';

const ISS_NORAD_ID = 25544;
const FLOATS_PER_SATELLITE = 5;

// Halo scale: ring clearly encircles the selected satellite point.
const HALO_SCALE = 1.2;

// ── Category colours (must match CATEGORY_COLOR in category.ts) ──────────────
const COLOR_DEFAULT  = Color.fromCssColorString('#ffffff').withAlpha(0.8);
const COLOR_ISS      = Color.fromCssColorString('#f59e0b');
const COLOR_GPS      = Color.fromCssColorString('#4ade80');
const COLOR_MILITARY = Color.fromCssColorString('#ef4444');
const COLOR_SELECTED = Color.fromCssColorString('#fde047');
const COLOR_STARLINK = Color.fromCssColorString('#22d3ee').withAlpha(0.7);
const COLOR_ONEWEB   = Color.fromCssColorString('#a78bfa').withAlpha(0.85);
const COLOR_WEATHER  = Color.fromCssColorString('#38bdf8').withAlpha(0.9);
const COLOR_SCIENCE  = Color.fromCssColorString('#f472b6').withAlpha(0.9);
const COLOR_DEBRIS   = Color.fromCssColorString('#94a3b8').withAlpha(0.55);

// Eyes-on-Point colours
const COLOR_EOP_MATCH  = Color.fromCssColorString('#4ade80'); // bright green
const COLOR_EOP_DIM    = Color.fromCssColorString('#ffffff').withAlpha(0.18); // dimmed
const COLOR_EOP_TARGET = Color.fromCssColorString('#f43f5e'); // target reticle

const SIZE_OFFSET_EOP_MATCH = 4;
const SIZE_OFFSET_ISS       = 8;
const SIZE_OFFSET_SELECTED  = 6;
const SIZE_OFFSET_STARLINK  = -1;

// Base scaleByDistance values tuned for DEFAULT_POINT_SIZE
const SCALE_NEAR_DISTANCE = 1_500_000;
const SCALE_NEAR_VALUE    = 4.0;
const SCALE_FAR_DISTANCE  = 40_000_000;
const SCALE_FAR_VALUE     = 1.0;

// Labels: only visible when camera is within 2,000 km of the satellite.
// ISS gets a more generous 5,000 km window.
const SAT_LABEL_MAX_DISTANCE     = 2_000_000;
const SAT_LABEL_ISS_MAX_DISTANCE = 5_000_000;
const SAT_LABEL_DISTANCE_CONDITION     = new DistanceDisplayCondition(0, SAT_LABEL_MAX_DISTANCE);
const SAT_LABEL_ISS_DISTANCE_CONDITION = new DistanceDisplayCondition(0, SAT_LABEL_ISS_MAX_DISTANCE);
// scaleByDistance: labels stay readable but don't grow excessively up close.
const SAT_LABEL_SCALE = new NearFarScalar(50_000, 0.9, 2_000_000, 0.6);

// Dark semi-transparent pill behind each label for legibility over any terrain.
const LABEL_BG_COLOR   = new Color(0.0, 0.0, 0.0, 0.65);
const LABEL_BG_PADDING = new Cartesian2(4, 2);

function buildScaleByDistance(pointSize: number): NearFarScalar {
  const factor = pointSize / DEFAULT_POINT_SIZE;
  return new NearFarScalar(
    SCALE_NEAR_DISTANCE,
    SCALE_NEAR_VALUE * factor,
    SCALE_FAR_DISTANCE,
    SCALE_FAR_VALUE * factor,
  );
}

// Reusable scratch Cartesian3 — avoids allocations in the hot path
const scratchCartesian = new Cartesian3();

/** Map each category to its point colour. */
function categoryToColor(category: SatelliteType): Color {
  switch (category) {
    case 'iss':      return COLOR_ISS;
    case 'starlink': return COLOR_STARLINK;
    case 'oneweb':   return COLOR_ONEWEB;
    case 'gps':      return COLOR_GPS;
    case 'weather':  return COLOR_WEATHER;
    case 'science':  return COLOR_SCIENCE;
    case 'debris':   return COLOR_DEBRIS;
    case 'military': return COLOR_MILITARY;
    default:         return COLOR_DEFAULT;
  }
}

function getPointColor(
  noradId: number,
  name: string | undefined,
  selId: number | null,
  eopEnabled: boolean,
  eopMatchIds: Set<number>,
): Color {
  if (eopEnabled) {
    if (eopMatchIds.has(noradId)) return COLOR_EOP_MATCH;
    return COLOR_EOP_DIM;
  }
  if (noradId === selId) return COLOR_SELECTED;
  return categoryToColor(classifySatellite(name ?? '', noradId));
}

function getPointSize(
  noradId: number,
  name: string | undefined,
  selId: number | null,
  baseSize: number,
  eopEnabled: boolean,
  eopMatchIds: Set<number>,
): number {
  if (eopEnabled) {
    if (eopMatchIds.has(noradId)) return baseSize + SIZE_OFFSET_EOP_MATCH;
    return Math.max(1, baseSize - 1);
  }
  if (noradId === selId) return baseSize + SIZE_OFFSET_SELECTED;
  const category = classifySatellite(name ?? '', noradId);
  if (category === 'iss')      return baseSize + SIZE_OFFSET_ISS;
  if (category === 'starlink') return Math.max(1, baseSize + SIZE_OFFSET_STARLINK);
  return baseSize;
}

interface PointEntry {
  point: PointPrimitive;
  noradId: number;
}

type NameLookup = Map<number, string>;

function buildNameLookup(records: TLEJsonRecord[]): NameLookup {
  const map = new Map<number, string>();
  for (const rec of records) {
    map.set(rec.NORAD_CAT_ID, rec.OBJECT_NAME);
  }
  return map;
}

export function SatelliteLayer() {
  const { viewer } = useCesium();

  const pointCollectionRef = useRef<PointPrimitiveCollection | null>(null);
  const labelCollectionRef = useRef<LabelCollection | null>(null);
  const pointMapRef        = useRef<Map<number, PointEntry>>(new Map());
  // Per-satellite name labels
  const satLabelMapRef  = useRef<Map<number, Label>>(new Map());
  const nameLookupRef   = useRef<NameLookup>(new Map());
  const tooltipElRef    = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef  = useRef<(() => void) | null>(null);
  // Target reticle point for Eyes-on-Point mode
  const targetPointCollectionRef = useRef<PointPrimitiveCollection | null>(null);
  const targetPointRef           = useRef<PointPrimitive | null>(null);
  /** Dedicated BillboardCollection for selection halo (added before point collection). */
  const haloCollectionRef          = useRef<BillboardCollection | null>(null);
  /** The currently active halo billboard (at most one at a time). */
  const haloRef                    = useRef<Billboard | null>(null);
  /** NORAD ID of the satellite the halo is currently tracking. */
  const selectedNoradIdForHaloRef  = useRef<number | null>(null);

  const satellitesEnabled    = useSatellitesStore((s) => s.satellitesEnabled);
  const selectedNoradId      = useSatellitesStore((s) => s.selectedNoradId);
  const pointSize            = useSatellitesStore((s) => s.pointSize);
  const satelliteLabelsEnabled = useSatellitesStore((s) => s.satelliteLabelsEnabled);
  const eyesOnPointEnabled   = useSatellitesStore((s) => s.eyesOnPointEnabled);
  const eyesOnPointTarget    = useSatellitesStore((s) => s.eyesOnPointTarget);
  const eyesOnPointMatches   = useSatellitesStore((s) => s.eyesOnPointMatches);
  // Hide live satellites in playback mode — PlaybackSatellites renders them instead.
  const playbackMode         = usePlaybackStore((s) => s.mode);

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.style.display = 'none';
    }
  }, []);

  const destroyTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.remove();
      tooltipElRef.current = null;
    }
  }, []);

  const showTooltip = useCallback((name: string, altKm: number, screenX: number, screenY: number) => {
    let el = tooltipElRef.current;
    if (!el) {
      el = document.createElement('div');
      el.style.cssText = `
        position: fixed;
        pointer-events: none;
        z-index: 9999;
        background: rgba(15, 23, 42, 0.92);
        border: 1px solid rgba(34, 211, 238, 0.4);
        border-radius: 4px;
        padding: 4px 8px;
        font-family: 'JetBrains Mono', ui-monospace, monospace;
        font-size: 10px;
        color: #e2e8f0;
        white-space: nowrap;
        backdrop-filter: blur(4px);
      `;
      document.body.appendChild(el);
      tooltipElRef.current = el;
    }

    el.innerHTML = `<strong style="color:#22d3ee">${name}</strong> · ${Math.round(altKm)} km`;
    el.style.display = 'block';
    el.style.left = `${screenX + 12}px`;
    el.style.top  = `${screenY - 20}px`;
  }, []);

  const cleanup = useCallback(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;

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

    if (labelCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(labelCollectionRef.current);
      if (!labelCollectionRef.current.isDestroyed()) {
        labelCollectionRef.current.destroy();
      }
      labelCollectionRef.current = null;
    }
    satLabelMapRef.current.clear();

    if (pointCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(pointCollectionRef.current);
      if (!pointCollectionRef.current.isDestroyed()) {
        pointCollectionRef.current.destroy();
      }
      pointCollectionRef.current = null;
    }
    pointMapRef.current.clear();

    if (targetPointCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(targetPointCollectionRef.current);
      if (!targetPointCollectionRef.current.isDestroyed()) {
        targetPointCollectionRef.current.destroy();
      }
      targetPointCollectionRef.current = null;
    }
    targetPointRef.current = null;

    if (haloCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(haloCollectionRef.current);
      if (!haloCollectionRef.current.isDestroyed()) {
        haloCollectionRef.current.destroy();
      }
      haloCollectionRef.current = null;
    }
    haloRef.current = null;
    selectedNoradIdForHaloRef.current = null;

    hideTooltip();
    useVisibleCountsStore.getState().setVisibleSatellites(0);
    requestRender(cesiumViewer);
  }, [viewer, hideTooltip]);

  // Main effect: set up / tear down satellite visualization
  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!satellitesEnabled || playbackMode === 'playback') {
      cleanup();
      return;
    }

    // Halo collection added FIRST so it sits behind the satellite points
    // in the scene's primitive draw order.
    const haloCollection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(haloCollection);
    haloCollectionRef.current = haloCollection;

    const pointCollection = new PointPrimitiveCollection();
    cesiumViewer.scene.primitives.add(pointCollection);
    pointCollectionRef.current = pointCollection;

    const labelCollection = new LabelCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(labelCollection);
    labelCollectionRef.current = labelCollection;

    const pointMap   = pointMapRef.current;
    const satLabelMap = satLabelMapRef.current;

    const syncPositions = () => {
      if (pointCollection.isDestroyed()) return;

      // Guard against the race window between playback mode activating and
      // React's cleanup effect firing.  PlaybackSatellites renders satellites
      // in playback; this live layer must stay dark.
      if (usePlaybackStore.getState().mode === 'playback') {
        pointCollection.removeAll();
        pointMap.clear();
        if (!labelCollection.isDestroyed()) labelCollection.removeAll();
        satLabelMap.clear();
        useVisibleCountsStore.getState().setVisibleSatellites(0);
        requestRender(cesiumViewer);
        return;
      }

      const {
        positions,
        positionCount,
        selectedNoradId: selId,
        tleRecords,
        pointSize: size,
        satelliteLabelsEnabled: labelsEnabled,
        eyesOnPointEnabled: eopEnabled,
        eyesOnPointMatches: eopMatches,
        categoryFilters,
      } = useSatellitesStore.getState();

      // Build a fast Set of matching NORAD IDs for O(1) lookup
      const eopMatchIds = new Set<number>(eopMatches.map((m) => m.noradId));

      // Rebuild name lookup when records change
      nameLookupRef.current = buildNameLookup(tleRecords);
      const nameLookup = nameLookupRef.current;

      if (!positions || positionCount === 0) {
        pointCollection.removeAll();
        pointMap.clear();
        if (!labelCollection.isDestroyed()) labelCollection.removeAll();
        satLabelMap.clear();
        useVisibleCountsStore.getState().setVisibleSatellites(0);
        requestRender(cesiumViewer);
        return;
      }

      const validCount = Math.min(
        positionCount,
        Math.floor(positions.length / FLOATS_PER_SATELLITE),
      );
      const seenNoradIds = new Set<number>();
      const scaleByDistance = buildScaleByDistance(size);
      let visibleSatCount = 0;

      for (let i = 0; i < validCount; i++) {
        const offset  = i * FLOATS_PER_SATELLITE;
        const noradId = positions[offset]!;
        const lon     = positions[offset + 1]!;
        const lat     = positions[offset + 2]!;
        const altKm   = positions[offset + 3]!;

        // Defensive: skip duplicates
        if (seenNoradIds.has(noradId)) continue;
        seenNoradIds.add(noradId);

        const altMeters = altKm * 1000;
        Cartesian3.fromDegrees(lon, lat, altMeters, undefined, scratchCartesian);

        const name      = nameLookup.get(noradId);
        const category  = classifySatellite(name ?? '', noradId);
        const isVisible = categoryFilters[category];
        if (isVisible) visibleSatCount++;
        const color     = getPointColor(noradId, name, selId, eopEnabled, eopMatchIds);
        const pixelSize = getPointSize(noradId, name, selId, size, eopEnabled, eopMatchIds);

        const existing = pointMap.get(noradId);
        if (existing) {
          existing.point.position  = Cartesian3.clone(scratchCartesian);
          existing.point.color     = color;
          existing.point.pixelSize = pixelSize;
          existing.point.show      = isVisible;
        } else {
          const point = pointCollection.add({
            position: Cartesian3.clone(scratchCartesian),
            color,
            pixelSize,
            scaleByDistance,
            show: isVisible,
            id: noradId,
          });
          pointMap.set(noradId, { point, noradId });
        }

        // Halo: keep a ring billboard co-located with the selected satellite.
        if (noradId === selId) {
          if (haloRef.current && selectedNoradIdForHaloRef.current === noradId) {
            // Update existing halo position each tick.
            haloRef.current.position = Cartesian3.clone(scratchCartesian);
          } else if (!haloCollection.isDestroyed()) {
            // Create halo (first selection or NORAD ID changed).
            if (haloRef.current) haloCollection.remove(haloRef.current);
            haloRef.current = haloCollection.add({
              position: Cartesian3.clone(scratchCartesian),
              image: getHaloIcon(),
              scale: HALO_SCALE,
              verticalOrigin: VerticalOrigin.CENTER,
              horizontalOrigin: HorizontalOrigin.CENTER,
              // Satellites are in orbit — disable depth testing entirely so the
              // halo is always visible on the near side.
              disableDepthTestDistance: Number.POSITIVE_INFINITY,
            });
            selectedNoradIdForHaloRef.current = noradId;
          }
        }

        // Per-satellite name label — distanceDisplayCondition culls all labels at global view
        if (name && !labelCollection.isDestroyed()) {
          const isIss      = noradId === ISS_NORAD_ID;
          const showLabel  = labelsEnabled && isVisible;
          const labelColor = categoryToColor(category);
          const existingLabel = satLabelMap.get(noradId);
          if (existingLabel) {
            existingLabel.position = Cartesian3.clone(scratchCartesian);
            existingLabel.show     = showLabel;
          } else {
            const lbl = labelCollection.add({
              position: Cartesian3.clone(scratchCartesian),
              text:     name,
              // Larger font + dark background pill for legibility over any terrain
              font: isIss
                ? '13px "JetBrains Mono", ui-monospace, monospace'
                : '12px "JetBrains Mono", ui-monospace, monospace',
              fillColor:         labelColor,
              outlineColor:      Color.BLACK,
              outlineWidth:      2,
              style:             LabelStyle.FILL_AND_OUTLINE,
              showBackground:    true,
              backgroundColor:   LABEL_BG_COLOR,
              backgroundPadding: LABEL_BG_PADDING,
              verticalOrigin:    VerticalOrigin.BOTTOM,
              horizontalOrigin:  HorizontalOrigin.LEFT,
              pixelOffset:       new Cartesian2(5, -6),
              scaleByDistance:   SAT_LABEL_SCALE,
              distanceDisplayCondition: isIss
                ? SAT_LABEL_ISS_DISTANCE_CONDITION
                : SAT_LABEL_DISTANCE_CONDITION,
              // Satellites are in orbit — full depth testing so the globe
              // occludes labels when the satellite is behind the Earth.
              disableDepthTestDistance: 0,
              show: showLabel,
              id:   noradId,
            });
            satLabelMap.set(noradId, lbl);
          }
        }
      }

      // Remove points and labels for satellites no longer in position data
      const toRemove: number[] = [];
      pointMap.forEach((_, noradId) => {
        if (!seenNoradIds.has(noradId)) {
          toRemove.push(noradId);
        }
      });
      for (const noradId of toRemove) {
        const entry = pointMap.get(noradId);
        if (entry) pointCollection.remove(entry.point);
        pointMap.delete(noradId);

        const lbl = satLabelMap.get(noradId);
        if (lbl && !labelCollection.isDestroyed()) labelCollection.remove(lbl);
        satLabelMap.delete(noradId);
      }

      // Clear selection if selected satellite decayed / left the set
      if (selId !== null && !seenNoradIds.has(selId)) {
        useSatellitesStore.getState().setSelectedSatellite(null);
      }

      // Report post-filter visible count (category filters applied).
      useVisibleCountsStore.getState().setVisibleSatellites(visibleSatCount);

      requestRender(cesiumViewer);
    };

    syncPositions();
    const unsubscribe = useSatellitesStore.subscribe(syncPositions);
    unsubscribeRef.current = unsubscribe;

    // Hover interaction — uses numeric id to distinguish from flight billboards (string ids)
    const hoverHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.endPosition);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const id = picked.primitive.id;
          if (typeof id === 'number' && pointMap.has(id)) {
            const nameLookup = nameLookupRef.current;
            const name = nameLookup.get(id) ?? `NORAD ${id}`;

            const { positions, positionCount } = useSatellitesStore.getState();
            let altKm = 0;
            if (positions) {
              const count = Math.min(positionCount, Math.floor(positions.length / FLOATS_PER_SATELLITE));
              for (let i = 0; i < count; i++) {
                if (positions[i * FLOATS_PER_SATELLITE] === id) {
                  altKm = positions[i * FLOATS_PER_SATELLITE + 3]!;
                  break;
                }
              }
            }

            showTooltip(name, altKm, movement.endPosition.x, movement.endPosition.y);
            return;
          }
        }
        hideTooltip();
      } catch {
        hideTooltip();
      }
    }, ScreenSpaceEventType.MOUSE_MOVE);
    hoverHandlerRef.current = hoverHandler;

    // Click interaction — numeric id = satellite, string id = flight (coexistence).
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const id = picked.primitive.id;
          if (typeof id === 'number' && pointMap.has(id)) {
            useSatellitesStore.getState().setSelectedSatellite(id);
            return;
          }
        }
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, satellitesEnabled, playbackMode, cleanup, showTooltip, hideTooltip]);

  // Update selection visuals reactively without full rebuild
  useEffect(() => {
    const pointCollection = pointCollectionRef.current;
    if (!pointCollection || pointCollection.isDestroyed()) return;

    const nameLookup = nameLookupRef.current;
    const { pointSize: size, eyesOnPointEnabled: eopEnabled, eyesOnPointMatches: eopMatches } =
      useSatellitesStore.getState();
    const eopMatchIds = new Set<number>(eopMatches.map((m) => m.noradId));

    pointMapRef.current.forEach((entry) => {
      const name = nameLookup.get(entry.noradId);
      entry.point.color     = getPointColor(entry.noradId, name, selectedNoradId, eopEnabled, eopMatchIds);
      entry.point.pixelSize = getPointSize(entry.noradId, name, selectedNoradId, size, eopEnabled, eopMatchIds);
    });
    requestRender(viewer as CesiumViewer | undefined);
  }, [selectedNoradId]);

  // Clear the halo when the selection changes (a new halo is created next tick
  // by syncPositions). When selectedNoradId becomes null, remove permanently.
  useEffect(() => {
    const haloCollection = haloCollectionRef.current;
    if (!haloCollection || haloCollection.isDestroyed()) return;
    if (haloRef.current) {
      haloCollection.remove(haloRef.current);
      haloRef.current = null;
    }
    selectedNoradIdForHaloRef.current = null;
    requestRender(viewer as CesiumViewer | undefined);
  }, [selectedNoradId, viewer]);

  // Resize existing points when the user changes the base point size — no rebuild
  useEffect(() => {
    const pointCollection = pointCollectionRef.current;
    if (!pointCollection || pointCollection.isDestroyed()) return;

    const nameLookup = nameLookupRef.current;
    const { selectedNoradId: selId, eyesOnPointEnabled: eopEnabled, eyesOnPointMatches: eopMatches } =
      useSatellitesStore.getState();
    const eopMatchIds = new Set<number>(eopMatches.map((m) => m.noradId));
    const scaleByDistance = buildScaleByDistance(pointSize);

    pointMapRef.current.forEach((entry) => {
      const name = nameLookup.get(entry.noradId);
      entry.point.pixelSize      = getPointSize(entry.noradId, name, selId, pointSize, eopEnabled, eopMatchIds);
      entry.point.scaleByDistance = scaleByDistance;
    });
    requestRender(viewer as CesiumViewer | undefined);
  }, [pointSize]);

  // Reactively update point colours/sizes when EyesOnPoint matches change
  useEffect(() => {
    const pointCollection = pointCollectionRef.current;
    if (!pointCollection || pointCollection.isDestroyed()) return;

    const nameLookup = nameLookupRef.current;
    const { selectedNoradId: selId, pointSize: size } = useSatellitesStore.getState();
    const eopMatchIds = new Set<number>(eyesOnPointMatches.map((m) => m.noradId));

    pointMapRef.current.forEach((entry) => {
      const name = nameLookup.get(entry.noradId);
      entry.point.color     = getPointColor(entry.noradId, name, selId, eyesOnPointEnabled, eopMatchIds);
      entry.point.pixelSize = getPointSize(entry.noradId, name, selId, size, eyesOnPointEnabled, eopMatchIds);
    });
    requestRender(viewer as CesiumViewer | undefined);
  }, [eyesOnPointMatches, eyesOnPointEnabled]);

  // Toggle label visibility when the user flips the labels switch — respect category filter
  useEffect(() => {
    const { categoryFilters } = useSatellitesStore.getState();
    const nameLookup = nameLookupRef.current;
    satLabelMapRef.current.forEach((lbl, noradId) => {
      const name     = nameLookup.get(noradId);
      const category = classifySatellite(name ?? '', noradId);
      lbl.show = satelliteLabelsEnabled && categoryFilters[category];
    });
    requestRender(viewer as CesiumViewer | undefined);
  }, [satelliteLabelsEnabled]);

  // Tooltip cleanup on unmount
  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  // ── Target reticle for Eyes-on-Point mode ───────────────────────────────────
  // Manages a dedicated PointPrimitiveCollection with a single glowing point
  // at the target lat/lon. Separate collection so it renders above satellite
  // points (added later in the primitives list).
  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    // Ensure collection exists
    if (!targetPointCollectionRef.current || targetPointCollectionRef.current.isDestroyed()) {
      const coll = new PointPrimitiveCollection();
      cesiumViewer.scene.primitives.add(coll);
      targetPointCollectionRef.current = coll;
    }

    const coll = targetPointCollectionRef.current;
    if (!coll || coll.isDestroyed()) return;

    if (!eyesOnPointEnabled || !eyesOnPointTarget) {
      coll.removeAll();
      targetPointRef.current = null;
      requestRender(cesiumViewer);
      return;
    }

    const position = Cartesian3.fromDegrees(eyesOnPointTarget.lon, eyesOnPointTarget.lat, 0);

    if (targetPointRef.current) {
      // Move existing reticle
      targetPointRef.current.position = position;
    } else {
      // Create reticle: large, bright, with outline effect via two stacked points
      targetPointRef.current = coll.add({
        position,
        color:                   COLOR_EOP_TARGET,
        pixelSize:               14,
        outlineColor:            Color.WHITE.withAlpha(0.9),
        outlineWidth:            2,
        // The reticle is a surface marker (ground target location) — use the
        // shared threshold so it's occluded when the target is on the far side
        // of the globe, not drawn through the Earth.
        disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
      });
    }
    requestRender(cesiumViewer);
  }, [viewer, eyesOnPointEnabled, eyesOnPointTarget]);

  return null;
}
