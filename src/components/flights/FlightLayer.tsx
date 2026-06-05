/**
 * FlightLayer — Renders aircraft on the Cesium globe using BillboardCollection.
 *
 * Uses Cesium.BillboardCollection for batch-rendered icons (Option A) rather than
 * individual <Entity> components. This approach handles 7000+ aircraft at 60fps
 * because BillboardCollection is a single WebGL draw call with instancing, whereas
 * Entity-based rendering creates per-entity overhead in Cesium's entity framework.
 *
 * Position updates use dead-reckoning interpolation via Cesium's clock.onTick
 * to provide smooth movement between data snapshots.
 *
 * A companion LabelCollection renders callsign/registration text next to each
 * aircraft when the camera is within FLIGHT_LABEL_MAX_DISTANCE meters — hiding
 * at global view to avoid clutter.
 *
 * Selection halo: when an aircraft is selected, a soft cyan glow ring billboard
 * is added to a dedicated haloCollection (rendered before the main collection so
 * it draws behind the marker). The halo position is kept in sync by the per-frame
 * onTick listener at zero extra cost — it piggybacks on the existing dead-reckoning
 * loop and only updates when a selection exists.
 */

import { useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  BillboardCollection,
  LabelCollection,
  LabelStyle,
  DistanceDisplayCondition,
  Cartesian3,
  Color,
  Math as CesiumMath,
  type Billboard,
  type Label,
  type Viewer as CesiumViewer,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
} from 'cesium';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useAppStore } from '@/store/useAppStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useVisibleCountsStore } from '@/store/useVisibleCountsStore';
import { useViewportStore } from '@/store/useViewportStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { useClusterStore } from '@/store/useClusterStore';
import { bboxContains, isDegenerateBbox } from '@/lib/viewport/bbox';
import {
  clusterByGrid,
  cellSizeForHeight,
  formatClusterCount,
  type ClusterInput,
  type Cluster,
} from '@/lib/cluster/grid';
import { getClusterIcon, CLUSTER_COLOR_FLIGHT } from '@/lib/cluster/markerIcon';
import { predictPosition, type PositionSnapshot } from './interpolation';
import { getIcons, selectIcon } from './icons';
import { pickFlightLabelText } from '@/lib/shared/labels';
import { classifyAircraft } from '@/lib/flights/category';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

interface TooltipState {
  callsign: string;
  altitude: string;
  speed: string;
  screenX: number;
  screenY: number;
}

// Pre-allocated scratch object for the per-frame dead-reckoning position.
// Cesium clones on assignment (Billboard.position setter calls Cartesian3.clone
// internally), so reusing this single instance is safe and eliminates 420K+
// Cartesian3 allocations per second at 7K aircraft × 60fps.
const FLIGHT_SCRATCH_C3 = new Cartesian3();

const BILLBOARD_SCALE = 0.5;
const BILLBOARD_SCALE_SELECTED = 0.7;
const BILLBOARD_SCALE_MILITARY = 0.6;
const NEAR_FAR_SCALAR = new NearFarScalar(1_000, 1.5, 20_000_000, 0.4);

// Distant markers fade slightly (40% alpha at 15 Mm) to reduce visual clutter
// at global view while staying fully opaque when zoomed in.
const BILLBOARD_TRANSLUCENCY = new NearFarScalar(500_000, 1.0, 15_000_000, 0.4);

// Coasting aircraft (absent from the latest poll, kept alive during the store's
// grace window) render at this fraction of the layer opacity so an operator can
// tell the track is dead-reckoned, not a live fix.
const FLIGHT_STALE_ALPHA = 0.45;

// Halo scale: ~1.2× the base canvas size so the ring clearly encircles the
// selected billboard (0.7 × 64 ≈ 45 px marker; 1.2 × 64 = 76.8 px halo).
const HALO_SCALE = 1.2;

// Labels: visible within 2,500 km of the aircraft (city / region zoom level).
// Culled automatically at global view — keeps the display uncluttered.
const FLIGHT_LABEL_MAX_DISTANCE = 2_500_000;
const FLIGHT_LABEL_DISTANCE_CONDITION = new DistanceDisplayCondition(0, FLIGHT_LABEL_MAX_DISTANCE);
// scaleByDistance: labels stay near-constant size but shrink slightly at range.
const FLIGHT_LABEL_SCALE = new NearFarScalar(100_000, 1.0, 2_500_000, 0.7);

// Cluster badge sizing. The 96px badge texture renders at ~53px on screen and
// stays a near-constant size with distance (it represents many aircraft, so it
// must remain legible at the global zoom where clustering is heaviest).
const CLUSTER_BILLBOARD_SCALE = 0.55;
const CLUSTER_NEAR_FAR_SCALAR = new NearFarScalar(1_000, 1.0, 30_000_000, 0.7);
// Clicking a cluster zooms toward its centroid by this factor (progressive
// drill-down), floored so a single click never punches straight to ground.
const CLUSTER_ZOOM_FACTOR = 0.22;
const CLUSTER_ZOOM_MIN_HEIGHT_M = 150_000;

export function FlightLayer() {
  const { viewer } = useCesium();
  const collectionRef = useRef<BillboardCollection | null>(null);
  /** Separate BillboardCollection for selection halos, added to the scene
   *  BEFORE the main collection so halos render behind the aircraft markers. */
  const haloCollectionRef = useRef<BillboardCollection | null>(null);
  const billboardMapRef = useRef<Map<string, Billboard>>(new Map());
  const labelCollectionRef = useRef<LabelCollection | null>(null);
  const labelMapRef = useRef<Map<string, Label>>(new Map());
  const snapshotsRef = useRef<Map<string, PositionSnapshot>>(new Map());
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const tickListenerRef = useRef<((clock: unknown) => void) | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  /** Subscriptions that re-cluster on camera settle / cluster-toggle changes. */
  const unsubscribeViewportRef = useRef<(() => void) | null>(null);
  const unsubscribeClusterRef = useRef<(() => void) | null>(null);
  /** BillboardCollection holding cluster count-badges (separate from singles). */
  const clusterCollectionRef = useRef<BillboardCollection | null>(null);
  /** cluster-id → its badge billboard (diffed in place, never recreated). */
  const clusterBillboardMapRef = useRef<Map<string, Billboard>>(new Map());
  /** cluster-id → centroid + count, for click-to-zoom and hover tooltips. */
  const clusterInfoMapRef = useRef<Map<string, { lat: number; lon: number; count: number }>>(
    new Map(),
  );
  /** The currently active halo billboard (at most one at a time). */
  const haloRef = useRef<Billboard | null>(null);
  /** ICAO24 of the aircraft the halo is tracking (for tick-time lookup). */
  const selectedIcaoForHaloRef = useRef<string | null>(null);

  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const selectedIcao24 = useFlightsStore((s) => s.selectedIcao24);
  const flightLabelsEnabled = useFlightsStore((s) => s.flightLabelsEnabled);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const destroyTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.remove();
      tooltipElRef.current = null;
    }
  }, []);

  const hideTooltip = useCallback(() => {
    if (tooltipElRef.current) {
      tooltipElRef.current.style.display = 'none';
    }
  }, []);

  const ensureTooltipEl = useCallback(() => {
    let el = tooltipElRef.current;
    if (!el) {
      el = document.createElement('div');
      el.style.cssText = `
        position: fixed;
        pointer-events: none;
        z-index: 9999;
        background: rgba(15, 23, 42, 0.92);
        border: 1px solid rgba(245, 158, 11, 0.4);
        border-radius: 4px;
        padding: 4px 8px;
        font-family: ui-monospace, monospace;
        font-size: 10px;
        color: #e2e8f0;
        white-space: nowrap;
        backdrop-filter: blur(4px);
      `;
      document.body.appendChild(el);
      tooltipElRef.current = el;
    }
    return el;
  }, []);

  const showTooltip = useCallback((data: TooltipState) => {
    const el = ensureTooltipEl();
    el.innerHTML = `<strong style="color:#f59e0b">${data.callsign}</strong> · ${data.altitude} · ${data.speed}`;
    el.style.display = 'block';
    el.style.left = `${data.screenX + 12}px`;
    el.style.top = `${data.screenY - 20}px`;
  }, [ensureTooltipEl]);

  const showClusterTooltip = useCallback(
    (count: number, screenX: number, screenY: number) => {
      const el = ensureTooltipEl();
      el.innerHTML = `<strong style="color:#fbbf24">${formatClusterCount(count)}</strong> aircraft · click to zoom`;
      el.style.display = 'block';
      el.style.left = `${screenX + 12}px`;
      el.style.top = `${screenY - 20}px`;
    },
    [ensureTooltipEl],
  );

  const cleanup = useCallback(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;

    if (unsubscribeRef.current) {
      unsubscribeRef.current();
      unsubscribeRef.current = null;
    }

    if (unsubscribeViewportRef.current) {
      unsubscribeViewportRef.current();
      unsubscribeViewportRef.current = null;
    }

    if (unsubscribeClusterRef.current) {
      unsubscribeClusterRef.current();
      unsubscribeClusterRef.current = null;
    }

    if (tickListenerRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.clock.onTick.removeEventListener(tickListenerRef.current);
      tickListenerRef.current = null;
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
    labelMapRef.current.clear();

    if (collectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(collectionRef.current);
      if (!collectionRef.current.isDestroyed()) {
        collectionRef.current.destroy();
      }
      collectionRef.current = null;
    }

    if (clusterCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(clusterCollectionRef.current);
      if (!clusterCollectionRef.current.isDestroyed()) {
        clusterCollectionRef.current.destroy();
      }
      clusterCollectionRef.current = null;
    }
    clusterBillboardMapRef.current.clear();
    clusterInfoMapRef.current.clear();

    // Halo collection is added before the main collection; destroy it last so
    // the GPU draw order is preserved until the very end of cleanup.
    if (haloCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(haloCollectionRef.current);
      if (!haloCollectionRef.current.isDestroyed()) {
        haloCollectionRef.current.destroy();
      }
      haloCollectionRef.current = null;
    }

    haloRef.current = null;
    selectedIcaoForHaloRef.current = null;
    billboardMapRef.current.clear();
    snapshotsRef.current.clear();
    hideTooltip();
    useVisibleCountsStore.getState().setVisibleFlights(0);
    requestRender(cesiumViewer);
  }, [viewer, hideTooltip]);

  // Main effect: set up/tear down the flight visualization
  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!flightsEnabled || isPlayback) {
      cleanup();
      return;
    }

    const icons = getIcons();

    // Halo collection added FIRST so it sits behind the main billboard collection
    // in the scene's primitive draw order.
    const haloCollection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(haloCollection);
    haloCollectionRef.current = haloCollection;

    const collection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(collection);
    collectionRef.current = collection;

    // Cluster badges draw above the individual markers (added after the main
    // collection) but below labels — a count badge should never be occluded by
    // a single aircraft icon.
    const clusterCollection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(clusterCollection);
    clusterCollectionRef.current = clusterCollection;

    const labelCollection = new LabelCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(labelCollection);
    labelCollectionRef.current = labelCollection;

    const billboardMap = billboardMapRef.current;
    const labelMap = labelMapRef.current;
    const snapshots = snapshotsRef.current;
    const clusterBillboardMap = clusterBillboardMapRef.current;
    const clusterInfoMap = clusterInfoMapRef.current;

    /**
     * Diff the cluster badge collection in place against a freshly computed
     * cluster set: update existing badges (position + count texture), add new
     * cells, remove vanished ones. Cluster ids are cell-derived so a cell that
     * persists across recomputes keeps its billboard (no churn).
     */
    const syncClusters = (clusters: Cluster<ClusterInput>[]) => {
      if (clusterCollection.isDestroyed()) return;
      const seen = new Set<string>();
      for (const cl of clusters) {
        seen.add(cl.id);
        clusterInfoMap.set(cl.id, { lat: cl.lat, lon: cl.lon, count: cl.count });
        const position = Cartesian3.fromDegrees(cl.lon, cl.lat, 0);
        const image = getClusterIcon(cl.count, CLUSTER_COLOR_FLIGHT);
        const existing = clusterBillboardMap.get(cl.id);
        if (existing) {
          existing.position = position;
          if (existing.image !== image) existing.image = image;
        } else {
          const bb = clusterCollection.add({
            position,
            image,
            scale: CLUSTER_BILLBOARD_SCALE,
            verticalOrigin: VerticalOrigin.CENTER,
            horizontalOrigin: HorizontalOrigin.CENTER,
            scaleByDistance: CLUSTER_NEAR_FAR_SCALAR,
            disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
            id: cl.id,
          });
          clusterBillboardMap.set(cl.id, bb);
        }
      }
      const toRemove: string[] = [];
      clusterBillboardMap.forEach((_bb, id) => {
        if (!seen.has(id)) toRemove.push(id);
      });
      for (const id of toRemove) {
        const bb = clusterBillboardMap.get(id);
        if (bb) clusterCollection.remove(bb);
        clusterBillboardMap.delete(id);
        clusterInfoMap.delete(id);
      }
    };


    const syncAircraft = () => {
      if (collection.isDestroyed()) return;

      // Guard against the race window between playback mode activating and
      // React's cleanup effect firing.  If the flights store subscription fires
      // while the live billboard collection is still alive but playback is
      // already active, clear immediately so no live aircraft appear on top of
      // the playback entities.
      if (usePlaybackStore.getState().mode === 'playback') {
        collection.removeAll();
        billboardMap.clear();
        snapshots.clear();
        if (!labelCollection.isDestroyed()) labelCollection.removeAll();
        labelMap.clear();
        if (!clusterCollection.isDestroyed()) clusterCollection.removeAll();
        clusterBillboardMap.clear();
        clusterInfoMap.clear();
        if (!haloCollection.isDestroyed()) haloCollection.removeAll();
        haloRef.current = null;
        selectedIcaoForHaloRef.current = null;
        useVisibleCountsStore.getState().setVisibleFlights(0);
        requestRender(cesiumViewer);
        return;
      }

      const {
        aircraft,
        selectedIcao24: selIcao,
        flightLabelsEnabled: labelsEnabled,
        flightTypeFilter,
        minGroundSpeedKts,
      } = useFlightsStore.getState();

      // Base layer opacity, multiplied by FLIGHT_STALE_ALPHA for coasting craft.
      const flightsOpacity = useAppStore.getState().layerOpacity['flights'] ?? 1;

      if (aircraft.size === 0) {
        collection.removeAll();
        billboardMap.clear();
        snapshots.clear();
        if (!labelCollection.isDestroyed()) labelCollection.removeAll();
        labelMap.clear();
        if (!clusterCollection.isDestroyed()) clusterCollection.removeAll();
        clusterBillboardMap.clear();
        clusterInfoMap.clear();
        if (!haloCollection.isDestroyed()) haloCollection.removeAll();
        haloRef.current = null;
        selectedIcaoForHaloRef.current = null;
        useVisibleCountsStore.getState().setVisibleFlights(0);
        requestRender(cesiumViewer);
        return;
      }

      // Current viewport drives the in-view render cull. `bbox` is the UNEXPANDED
      // visible rectangle. The cull is fail-SAFE: it only runs when we have a
      // valid, non-whole-globe bbox AND the user hasn't asked to load everything.
      // A null/degenerate bbox (camera not settled yet) or a whole-globe view
      // keeps EVERY aircraft, so flights still appear on the first frame and when
      // zoomed out — never dropping to empty.
      const { bbox: viewBbox, wholeGlobe } = useViewportStore.getState();
      const loadAllGlobally = useDisplaySettingsStore.getState().loadAllGlobally;
      const cullBbox =
        !loadAllGlobally && !wholeGlobe && !isDegenerateBbox(viewBbox) ? viewBbox : null;

      // PASS 1 — apply the type + speed + in-view filters and collect the kept
      // set (id + position). The selected aircraft bypasses the in-view cull so
      // it stays drawn after being panned off-screen. There is no count cap.
      const currentIcaos = new Set<string>();
      const keptEntities: ClusterInput[] = [];
      aircraft.forEach((ac, icao24) => {
        const category = classifyAircraft(ac.isMilitary, ac.isInteresting);
        if (!flightTypeFilter[category]) return;

        // velocityMS is m/s; convert to knots (÷ 0.514444). Null velocity is
        // treated as 0 kts so unknown-speed parked craft are hidden when the
        // threshold > 0 — matches the "hide parked planes" intent.
        const gsKts = ac.velocityMS != null ? ac.velocityMS / 0.514444 : 0;
        if (gsKts < minGroundSpeedKts) return;

        const isSelectedCandidate = icao24 === selIcao;
        if (cullBbox && !isSelectedCandidate && !bboxContains(cullBbox, ac.latitude, ac.longitude)) {
          return;
        }

        currentIcaos.add(icao24);
        keptEntities.push({ id: icao24, lat: ac.latitude, lon: ac.longitude });
      });

      // Report the in-view total (post type/speed filter + cull) BEFORE
      // clustering — the stats strip shows how many aircraft are in view, not
      // how many billboards/badges clustering happens to draw.
      useVisibleCountsStore.getState().setVisibleFlights(currentIcaos.size);

      // LEVEL OF DETAIL — at zoomed-out camera heights, merge the kept set into
      // grid clusters and render only the sparse "singles" individually; past
      // the detail-zoom threshold cellSizeForHeight() returns null and every
      // kept aircraft renders individually (legacy behaviour). The selected
      // aircraft is always kept out of clusters so its halo/inspector keep
      // working. Clustering is LIVE-mode only (playback returned above).
      const clusteringEnabled = useClusterStore.getState().clusteringEnabled;
      const cameraHeight =
        cesiumViewer.camera.positionCartographic?.height ?? Number.POSITIVE_INFINITY;
      const cellSizeDeg = clusteringEnabled ? cellSizeForHeight(cameraHeight) : null;

      let individualIcaos: Set<string>;
      if (cellSizeDeg != null) {
        const { clusters, singles } = clusterByGrid(keptEntities, {
          cellSizeDeg,
          keepIds: selIcao ? [selIcao] : null,
        });
        syncClusters(clusters);
        individualIcaos = new Set(singles.map((s) => s.id));
      } else {
        syncClusters([]);
        individualIcaos = currentIcaos;
      }

      // PASS 2 — create/update billboards + labels for the individually-rendered
      // set only (clustered members are represented by their badge instead).
      individualIcaos.forEach((icao24) => {
        const ac = aircraft.get(icao24);
        if (!ac) return;

        const snapshot: PositionSnapshot = {
          latitude: ac.latitude,
          longitude: ac.longitude,
          altitude: ac.altitudeM,
          velocity: ac.velocityMS,
          heading: ac.heading,
          verticalRate: ac.verticalRateMS,
          timestamp: ac.lastContact * 1000,
        };
        snapshots.set(icao24, snapshot);

        const isSelected = icao24 === selIcao;
        const icon = selectIcon(icons, ac.onGround, isSelected, ac.isMilitary, ac.isInteresting);
        const position = Cartesian3.fromDegrees(
          ac.longitude,
          ac.latitude,
          ac.altitudeM ?? 0,
        );
        const rotation = -CesiumMath.toRadians(ac.heading ?? 0);
        const scale = isSelected
          ? BILLBOARD_SCALE_SELECTED
          : ac.isMilitary
            ? BILLBOARD_SCALE_MILITARY
            : BILLBOARD_SCALE;
        // Dim coasting (stale) aircraft so an extrapolated track is distinct
        // from a live one; respects the reactive flights layer opacity.
        const color = Color.WHITE.withAlpha(flightsOpacity * (ac.stale ? FLIGHT_STALE_ALPHA : 1));

        const existing = billboardMap.get(icao24);
        if (existing) {
          existing.position = position;
          existing.image = icon;
          existing.rotation = rotation;
          existing.scale = scale;
          existing.color = color;
        } else {
          const bb = collection.add({
            position,
            image: icon,
            rotation,
            scale,
            color,
            verticalOrigin: VerticalOrigin.CENTER,
            horizontalOrigin: HorizontalOrigin.CENTER,
            scaleByDistance: NEAR_FAR_SCALAR,
            translucencyByDistance: BILLBOARD_TRANSLUCENCY,
            disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
            id: icao24,
          });
          billboardMap.set(icao24, bb);
        }

        // Label: callsign (or registration fallback) next to each aircraft icon
        const labelText = pickFlightLabelText(ac.callsign, ac.registration);
        if (labelText && !labelCollection.isDestroyed()) {
          const existingLabel = labelMap.get(icao24);
          if (existingLabel) {
            existingLabel.position = position;
            existingLabel.text = labelText;
            existingLabel.show = labelsEnabled;
          } else {
            const lbl = labelCollection.add({
              position,
              text: labelText,
              font: '11px ui-monospace, "JetBrains Mono", monospace',
              fillColor: Color.WHITE,
              outlineColor: Color.BLACK,
              outlineWidth: 2,
              style: LabelStyle.FILL_AND_OUTLINE,
              verticalOrigin: VerticalOrigin.BOTTOM,
              horizontalOrigin: HorizontalOrigin.LEFT,
              pixelOffset: new Cartesian2(6, -8),
              scaleByDistance: FLIGHT_LABEL_SCALE,
              distanceDisplayCondition: FLIGHT_LABEL_DISTANCE_CONDITION,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
              show: labelsEnabled,
            });
            labelMap.set(icao24, lbl);
          }
        }
      });

      // Remove billboards/labels for aircraft no longer rendered individually —
      // gone from the data set, filtered/culled out, OR now merged into a
      // cluster badge. Clustered members live on only as part of their badge.
      const toRemove: string[] = [];
      billboardMap.forEach((_bb, icao24) => {
        if (!individualIcaos.has(icao24)) {
          toRemove.push(icao24);
        }
      });
      for (const icao24 of toRemove) {
        const bb = billboardMap.get(icao24);
        if (bb) collection.remove(bb);
        billboardMap.delete(icao24);
        snapshots.delete(icao24);

        const lbl = labelMap.get(icao24);
        if (lbl && !labelCollection.isDestroyed()) labelCollection.remove(lbl);
        labelMap.delete(icao24);

        // If the removed aircraft was being tracked by the halo, clear it.
        if (icao24 === selectedIcaoForHaloRef.current) {
          if (!haloCollection.isDestroyed()) haloCollection.removeAll();
          haloRef.current = null;
          selectedIcaoForHaloRef.current = null;
        }
      }

      requestRender(cesiumViewer);
    };

    syncAircraft();
    // #6 — narrow the store subscription so a full resync only runs when a
    // slice syncAircraft actually READS changes. Previously this fired on EVERY
    // useFlightsStore mutation — the 30 s trail-buffer poll (_setGlobalTrails),
    // lastFetchAt/poll metadata written every 5 s poll, trail window/bucket
    // sliders, global/selected-trail toggles, poll-interval and camera-center
    // writes — none of which syncAircraft reads, yet each forced a full
    // O(aircraft) re-iteration on top of the dedicated selection/label/opacity
    // effects.
    //
    // selectedIcao24 is deliberately KEPT as a trigger: AreaScanPanel can select
    // an aircraft that is currently off-screen (hence culled), and syncAircraft's
    // cull-bypass (isSelectedCandidate) is the ONLY path that creates a billboard
    // for it. flightTypeFilter / minGroundSpeedKts MUST also trigger it — unlike
    // ships there is NO dedicated filter-visibility effect, so syncAircraft is the
    // sole path that applies those filters (add/remove billboards).
    let prevSync = useFlightsStore.getState();
    const unsubscribe = useFlightsStore.subscribe((state) => {
      if (
        state.aircraft !== prevSync.aircraft ||
        state.selectedIcao24 !== prevSync.selectedIcao24 ||
        state.flightTypeFilter !== prevSync.flightTypeFilter ||
        state.minGroundSpeedKts !== prevSync.minGroundSpeedKts ||
        state.flightLabelsEnabled !== prevSync.flightLabelsEnabled
      ) {
        prevSync = state;
        syncAircraft();
      }
    });
    unsubscribeRef.current = unsubscribe;

    // Re-cluster on camera settle. Globe bumps useViewportStore.revision on
    // moveEnd (debounced), so this fires once per settled camera — NOT per
    // frame — and recomputes the LOD band + cull from the new camera height.
    let prevRevision = useViewportStore.getState().revision;
    const unsubscribeViewport = useViewportStore.subscribe((state) => {
      if (state.revision !== prevRevision) {
        prevRevision = state.revision;
        syncAircraft();
      }
    });
    unsubscribeViewportRef.current = unsubscribeViewport;

    // Re-sync when the user flips the clustering toggle so individuals collapse
    // into badges (or expand back) immediately.
    let prevClustering = useClusterStore.getState().clusteringEnabled;
    const unsubscribeCluster = useClusterStore.subscribe((state) => {
      if (state.clusteringEnabled !== prevClustering) {
        prevClustering = state.clusteringEnabled;
        syncAircraft();
      }
    });
    unsubscribeClusterRef.current = unsubscribeCluster;

    // Interpolation tick — updates billboard, label AND halo positions every frame
    const onTick = () => {
      if (collection.isDestroyed()) return;
      const now = Date.now();

      billboardMap.forEach((bb, icao24) => {
        const snap = snapshots.get(icao24);
        if (!snap) return;

        const predicted = predictPosition(snap, now);
        // Write into module-level scratch; Cesium clones on assignment so
        // reusing the same object across iterations is safe.
        Cartesian3.fromDegrees(
          predicted.longitude,
          predicted.latitude,
          predicted.altitude,
          undefined,       // ellipsoid (use default WGS84)
          FLIGHT_SCRATCH_C3,
        );
        bb.position = FLIGHT_SCRATCH_C3;

        // Halo tracks the selected aircraft at the same interpolated position —
        // zero extra work since the prediction is already computed above.
        if (haloRef.current && icao24 === selectedIcaoForHaloRef.current) {
          haloRef.current.position = FLIGHT_SCRATCH_C3;
        }

        const lbl = labelMap.get(icao24);
        if (lbl) lbl.position = FLIGHT_SCRATCH_C3;
      });
    };

    cesiumViewer.clock.onTick.addEventListener(onTick);
    tickListenerRef.current = onTick;

    // Hover interaction
    const hoverHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    hoverHandler.setInputAction((movement: { endPosition: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.endPosition);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const id = picked.primitive.id as string;
          const cluster = clusterInfoMap.get(id);
          if (cluster) {
            showClusterTooltip(cluster.count, movement.endPosition.x, movement.endPosition.y);
            return;
          }
          if (billboardMap.has(id)) {
            const ac = useFlightsStore.getState().aircraft.get(id);
            if (ac) {
              const METERS_TO_FEET = 3.28084;
              const MS_TO_KNOTS = 1.94384;
              showTooltip({
                callsign: ac.callsign?.trim() || ac.icao24.toUpperCase(),
                altitude: ac.altitudeM !== null ? `${Math.round(ac.altitudeM * METERS_TO_FEET).toLocaleString()} ft` : 'GND',
                speed: ac.velocityMS !== null ? `${Math.round(ac.velocityMS * MS_TO_KNOTS)} kts` : '—',
                screenX: movement.endPosition.x,
                screenY: movement.endPosition.y,
              });
              return;
            }
          }
        }
        hideTooltip();
      } catch {
        hideTooltip();
      }
    }, ScreenSpaceEventType.MOUSE_MOVE);
    hoverHandlerRef.current = hoverHandler;

    // Click interaction
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const id = picked.primitive.id as string;
          // Cluster badge → fly toward its centroid, zooming in so the next
          // settled-camera recompute resolves it into finer cells / individuals.
          const cluster = clusterInfoMap.get(id);
          if (cluster) {
            const currentHeight =
              cesiumViewer.camera.positionCartographic?.height ?? Number.POSITIVE_INFINITY;
            const targetHeight = Math.max(
              Number.isFinite(currentHeight) ? currentHeight * CLUSTER_ZOOM_FACTOR : 2_000_000,
              CLUSTER_ZOOM_MIN_HEIGHT_M,
            );
            cesiumViewer.camera.flyTo({
              destination: Cartesian3.fromDegrees(cluster.lon, cluster.lat, targetHeight),
              duration: 0.8,
            });
            return;
          }
          const { aircraft } = useFlightsStore.getState();
          if (aircraft.has(id)) {
            useFlightsStore.getState().setSelectedAircraft(id);
            return;
          }
        }
        useFlightsStore.getState().setSelectedAircraft(null);
      } catch {
        // Ignore pick errors silently
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, flightsEnabled, isPlayback, cleanup, showTooltip, showClusterTooltip, hideTooltip]);

  // Update selection visuals when selectedIcao24 changes (without full rebuild).
  // Manages the halo billboard: clears any existing halo, adds a new one behind
  // the newly selected aircraft.  requestRender is always called so the halo
  // appears (or disappears) on the very next frame.
  useEffect(() => {
    const collection = collectionRef.current;
    const haloCollection = haloCollectionRef.current;
    if (!collection || collection.isDestroyed()) return;

    const icons = getIcons();
    const aircraft = useFlightsStore.getState().aircraft;

    // Clear previous halo unconditionally before potentially adding a new one.
    if (haloCollection && !haloCollection.isDestroyed()) {
      haloCollection.removeAll();
    }
    haloRef.current = null;
    selectedIcaoForHaloRef.current = null;

    billboardMapRef.current.forEach((bb, icao24) => {
      const ac = aircraft.get(icao24);
      if (!ac) return;
      const isSelected = icao24 === selectedIcao24;
      bb.image = selectIcon(icons, ac.onGround, isSelected, ac.isMilitary, ac.isInteresting);
      bb.scale = isSelected
        ? BILLBOARD_SCALE_SELECTED
        : ac.isMilitary
          ? BILLBOARD_SCALE_MILITARY
          : BILLBOARD_SCALE;

      if (isSelected && haloCollection && !haloCollection.isDestroyed()) {
        const position = Cartesian3.fromDegrees(
          ac.longitude,
          ac.latitude,
          ac.altitudeM ?? 0,
        );
        const halo = haloCollection.add({
          position,
          image: icons.haloIcon,
          scale: HALO_SCALE,
          verticalOrigin: VerticalOrigin.CENTER,
          horizontalOrigin: HorizontalOrigin.CENTER,
          scaleByDistance: NEAR_FAR_SCALAR,
          disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
          id: `${icao24}_halo`,
        });
        haloRef.current = halo;
        selectedIcaoForHaloRef.current = icao24;
      }
    });

    requestRender(viewer as CesiumViewer | undefined);
  }, [selectedIcao24, viewer]);

  // Toggle label visibility when the user flips the labels switch
  useEffect(() => {
    labelMapRef.current.forEach((lbl) => {
      lbl.show = flightLabelsEnabled;
    });
    requestRender(viewer as CesiumViewer | undefined);
  }, [flightLabelsEnabled, viewer]);

  // Reactive flights opacity — applies alpha tint to all billboards
  useEffect(() => {
    const collection = collectionRef.current;
    if (!collection || collection.isDestroyed()) return;

    let prevOpacity = useAppStore.getState().layerOpacity['flights'] ?? 1;
    // Individual markers honour per-aircraft staleness (coasting craft are
    // dimmed); cluster badges represent many aircraft so they take the plain tint.
    const applyTint = (opacity: number) => {
      const aircraft = useFlightsStore.getState().aircraft;
      billboardMapRef.current.forEach((bb, id) => {
        const stale = aircraft.get(id)?.stale ?? false;
        bb.color = Color.WHITE.withAlpha(opacity * (stale ? FLIGHT_STALE_ALPHA : 1));
      });
      const tint = Color.WHITE.withAlpha(opacity);
      clusterBillboardMapRef.current.forEach((bb) => {
        bb.color = tint;
      });
    };
    applyTint(prevOpacity);

    const unsubscribe = useAppStore.subscribe((state) => {
      const newOpacity = state.layerOpacity['flights'] ?? 1;
      if (newOpacity === prevOpacity) return;
      prevOpacity = newOpacity;
      if (!collectionRef.current || collectionRef.current.isDestroyed()) return;
      applyTint(newOpacity);
      requestRender(viewer as CesiumViewer | undefined);
    });

    return unsubscribe;
  }, [flightsEnabled, viewer]);

  // Tooltip cleanup on unmount
  useEffect(() => {
    return () => {
      destroyTooltip();
    };
  }, [destroyTooltip]);

  return null;
}
