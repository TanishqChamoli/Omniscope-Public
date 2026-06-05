/**
 * ShipLayer — Renders ship positions on the Cesium globe using BillboardCollection.
 *
 * Uses the same efficient batch-rendering approach as FlightLayer. Ships are
 * represented by canvas-generated chevron icons colored by type, rotated
 * to match their course over ground.
 *
 * Selection halo: when a ship is selected, a soft cyan glow ring billboard is
 * added to a dedicated haloCollection (rendered before the main collection so
 * it draws behind the vessel marker). The halo position follows the ship's
 * billboard directly since ships don't use dead-reckoning interpolation.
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
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  ScreenSpaceEventHandler,
  ScreenSpaceEventType,
  Cartesian2,
  type Billboard,
  type Label,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useShipsStore } from '@/store/useShipsStore';
import { useAppStore } from '@/store/useAppStore';
import { useAisStream } from '@/lib/ships/useAisStream';
import { useVesselFinderViewport } from '@/lib/ships/useVesselFinderViewport';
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
import { getClusterIcon, CLUSTER_COLOR_SHIP } from '@/lib/cluster/markerIcon';
import { getShipIcons, type ShipIconCache } from './icons';
import type { Ship } from '@/lib/ships/types';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

const BILLBOARD_SCALE = 0.45;
const BILLBOARD_SCALE_SELECTED = 0.65;
const NEAR_FAR_SCALAR = new NearFarScalar(500, 1.6, 20_000_000, 0.3);

// Distant markers fade slightly at global view for natural depth perception.
const BILLBOARD_TRANSLUCENCY = new NearFarScalar(500_000, 1.0, 15_000_000, 0.4);

// Halo scale: ~1.2× the base canvas size so the ring clearly encircles the
// selected billboard (0.65 × 64 ≈ 41.6 px marker; 1.2 × 64 = 76.8 px halo).
const HALO_SCALE = 1.2;

// Number of animation frames to keep requesting renders after a selection halo
// is (re)created.  Ships — unlike flights — have NO continuous, data-driven
// render cadence: their positions only refresh on the ~5 s AIS poll, and the
// scene runs in `requestRenderMode` (redraws only when explicitly dirtied).
// A halo billboard's image is uploaded to the collection's texture atlas
// ASYNCHRONOUSLY, so the single `requestRender()` issued right after adding the
// halo fires BEFORE the texture is ready — the ring is skipped that frame.  With
// no further renders (the AIS feed may be sparse or stalled) the halo then stays
// invisible indefinitely.  Pumping a short burst of renders via `clock.onTick`
// guarantees a redraw lands once the texture has decoded, after which the scene
// returns to idle on-demand rendering.  ~90 frames ≈ 1.5 s @ 60 fps — a generous
// margin over PNG-decode latency with negligible cost.
const HALO_RENDER_PUMP_FRAMES = 90;

// Cluster badge sizing (shared design with FlightLayer). The 96px badge texture
// renders at ~53px and stays near-constant size with distance so the count stays
// legible at the global zoom where clustering is heaviest.
const CLUSTER_BILLBOARD_SCALE = 0.55;
const CLUSTER_NEAR_FAR_SCALAR = new NearFarScalar(1_000, 1.0, 30_000_000, 0.7);
// Clicking a cluster zooms toward its centroid (progressive drill-down), floored
// so a single click never punches straight to the surface.
const CLUSTER_ZOOM_FACTOR = 0.22;
const CLUSTER_ZOOM_MIN_HEIGHT_M = 150_000;

// Transient-empty guard. When the store momentarily reports zero vessels — e.g.
// a fast pan prunes every in-view ship out of the store for a poll or two before
// the next /api/ships/global fetch repopulates them — wiping all billboards
// instantly produces the ship "disappear → reappear" blink. Instead the layer
// keeps the existing vessels for this grace window and wipes only if the store
// is STILL empty when it elapses (a genuine empty area / disable). ~8 s ≈ 1.5
// poll cycles: long enough to ride out a transient prune, short enough that a
// real "no ships here" view clears promptly.
const SHIP_EMPTY_WIPE_GRACE_MS = 8_000;

/**
 * Tint applied to VesselFinder supplementary (gap-fill) ships.
 * Amber at 60% opacity — subtle but distinct from full-brightness AIS ships,
 * communicating the "unofficial / gap-fill" nature of these positions. Applied
 * by {@link shipBillboardColor} for vessels tagged `source === 'vesselfinder'`.
 */
const VF_SHIP_COLOR = Color.fromCssColorString('#fbbf24').withAlpha(0.6);

/**
 * Anomaly marker tints (applied at the layer opacity by {@link shipBillboardColor}).
 * Red = impossible-speed (suspected AIS spoofing / position jump); amber = went
 * dark (AIS vessel that stopped transmitting). Kept deliberately cheap — a single
 * per-billboard color, so it composes with the GPU batch path and the clusterer.
 */
const SHIP_FLAG_COLOR_IMPOSSIBLE = Color.fromCssColorString('#ef4444'); // red-500
const SHIP_FLAG_COLOR_DARK = Color.fromCssColorString('#f59e0b');       // amber-500

/**
 * Small height offset (metres) applied to ship billboards.
 *
 * Ships live at sea level, but a billboard placed at exactly height 0 sits on
 * the globe surface and z-fights with it — with depth testing enabled the globe
 * usually wins and the ship becomes invisible. Lifting the billboard a few
 * metres above the surface guarantees it renders in front of the globe on the
 * near side, while the planet's bulk still occludes far-side ships.
 */
const SHIP_HEIGHT_M = 50;

function selectShipIcon(icons: ShipIconCache, ship: Ship, isSelected: boolean): string {
  if (isSelected) return icons.selected;
  switch (ship.shipType) {
    case 'cargo':     return icons.cargo;
    case 'tanker':    return icons.tanker;
    case 'passenger': return icons.passenger;
    case 'fishing':   return icons.fishing;
    case 'tug':       return icons.tug;
    case 'military':  return icons.military;
    case 'sailing':   return icons.sailing;
    case 'pleasure':  return icons.pleasure;
    case 'hsc':       return icons.hsc;
    default:          return icons.defaultIcon;
  }
}

/**
 * Effective billboard tint for a vessel at the given layer opacity: a red wash
 * for an impossible-speed flag, amber for a went-dark flag, the VesselFinder
 * gap-fill amber for a `source === 'vesselfinder'` vessel, else white. Anomaly
 * flags take precedence over the source tint (the stronger signal); among them
 * impossible-speed wins. Returns a fresh {@link Color}; `withAlpha` never mutates
 * the shared constant.
 */
function shipBillboardColor(ship: Ship, opacity: number): Color {
  if (ship.impossibleSpeed) return SHIP_FLAG_COLOR_IMPOSSIBLE.withAlpha(opacity);
  if (ship.wentDark) return SHIP_FLAG_COLOR_DARK.withAlpha(opacity);
  if (ship.source === 'vesselfinder') return VF_SHIP_COLOR.withAlpha(opacity * VF_SHIP_COLOR.alpha);
  return Color.WHITE.withAlpha(opacity);
}

// Labels: visible within 1,500 km of the vessel (city/region zoom level).
// Culled at global view to avoid clutter.
const SHIP_LABEL_MAX_DISTANCE = 1_500_000;
const SHIP_LABEL_DISTANCE_CONDITION = new DistanceDisplayCondition(0, SHIP_LABEL_MAX_DISTANCE);
// scaleByDistance keeps labels near-constant size but shrinks slightly at range.
const SHIP_LABEL_NEAR_FAR = new NearFarScalar(50_000, 1.0, 1_500_000, 0.7);

export function ShipLayer() {
  const { viewer } = useCesium();
  const collectionRef = useRef<BillboardCollection | null>(null);
  /** Separate BillboardCollection for selection halos, added to the scene
   *  BEFORE the main collection so halos render behind the vessel markers. */
  const haloCollectionRef = useRef<BillboardCollection | null>(null);
  const billboardMapRef = useRef<Map<string, Billboard>>(new Map());
  const labelCollectionRef = useRef<LabelCollection | null>(null);
  const labelMapRef = useRef<Map<string, Label>>(new Map());
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const tooltipElRef = useRef<HTMLDivElement | null>(null);
  const hoverHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  /** Subscriptions that re-cluster on camera settle / cluster-toggle changes. */
  const unsubscribeViewportRef = useRef<(() => void) | null>(null);
  const unsubscribeClusterRef = useRef<(() => void) | null>(null);
  /** BillboardCollection holding cluster count-badges (separate from vessels). */
  const clusterCollectionRef = useRef<BillboardCollection | null>(null);
  /** cluster-id → its badge billboard (diffed in place, never recreated). */
  const clusterBillboardMapRef = useRef<Map<string, Billboard>>(new Map());
  /** cluster-id → centroid + count, for click-to-zoom and hover tooltips. */
  const clusterInfoMapRef = useRef<Map<string, { lat: number; lon: number; count: number }>>(
    new Map(),
  );
  /** Billboard ids (`ship:${mmsi}`) currently merged into a cluster badge ⇒
   *  their individual billboard is hidden. Read by the filter-visibility effect
   *  so it never re-shows a clustered vessel. */
  const clusteredIdsRef = useRef<Set<string>>(new Set());
  /** The currently active halo billboard (at most one at a time). */
  const haloRef = useRef<Billboard | null>(null);
  /** MMSI of the ship the halo is tracking. */
  const selectedMmsiForHaloRef = useRef<string | null>(null);
  /** clock.onTick handle — keeps the halo glued to its vessel + pumps renders. */
  const tickListenerRef = useRef<(() => void) | null>(null);
  /** Frames remaining to pump `requestRender` after a halo (re)creation so the
   *  freshly-added halo billboard is drawn once its texture finishes decoding
   *  (see {@link HALO_RENDER_PUMP_FRAMES}).  0 ⇒ no pump pending. */
  const haloPumpRef = useRef<number>(0);
  /** Pending deferred whole-layer wipe (transient-empty guard). `null` ⇒ none
   *  scheduled. Armed when the store reports zero vessels while billboards are
   *  still shown; cancelled if vessels return before {@link SHIP_EMPTY_WIPE_GRACE_MS}. */
  const emptyWipeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const shipsEnabled = useShipsStore((s) => s.shipsEnabled);
  const selectedMmsi = useShipsStore((s) => s.selectedMmsi);
  const shipLabelsEnabled = useShipsStore((s) => s.shipLabelsEnabled);
  const shipTypeFilters = useShipsStore((s) => s.shipTypeFilters);
  const minSpeedKnots = useShipsStore((s) => s.minSpeedKnots);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  // Activate the AIS stream connection (no-ops in playback mode internally)
  useAisStream();
  // Densify the in-view ship set from VesselFinder when zoomed in (no-ops when
  // whole-globe or in playback mode internally).
  useVesselFinderViewport();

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
        border: 1px solid rgba(34, 211, 238, 0.4);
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

  const showTooltip = useCallback(
    (name: string, sog: number, screenX: number, screenY: number) => {
      const el = ensureTooltipEl();
      const displayName = name || 'Unknown vessel';
      const speed = sog > 0 ? `${sog.toFixed(1)} kn` : 'Stationary';
      el.innerHTML = `<strong style="color:#22d3ee">${displayName}</strong> · ${speed}`;
      el.style.display = 'block';
      el.style.left = `${screenX + 12}px`;
      el.style.top = `${screenY - 20}px`;
    },
    [ensureTooltipEl],
  );

  const showClusterTooltip = useCallback(
    (count: number, screenX: number, screenY: number) => {
      const el = ensureTooltipEl();
      el.innerHTML = `<strong style="color:#38bdf8">${formatClusterCount(count)}</strong> vessels · click to zoom`;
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
    }
    tickListenerRef.current = null;
    haloPumpRef.current = 0;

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
    clusteredIdsRef.current.clear();

    // Halo collection is added before the main collection; destroy it last.
    if (haloCollectionRef.current && cesiumViewer && !cesiumViewer.isDestroyed()) {
      cesiumViewer.scene.primitives.remove(haloCollectionRef.current);
      if (!haloCollectionRef.current.isDestroyed()) {
        haloCollectionRef.current.destroy();
      }
      haloCollectionRef.current = null;
    }

    haloRef.current = null;
    selectedMmsiForHaloRef.current = null;
    billboardMapRef.current.clear();
    if (emptyWipeTimerRef.current) {
      clearTimeout(emptyWipeTimerRef.current);
      emptyWipeTimerRef.current = null;
    }
    hideTooltip();
    useVisibleCountsStore.getState().setVisibleShips(0);
    requestRender(cesiumViewer);
  }, [viewer, hideTooltip]);

  // Main effect: set up/tear down the ship visualization
  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed()) return;

    if (!shipsEnabled || isPlayback) {
      cleanup();
      return;
    }

    const icons = getShipIcons();

    // Halo collection added FIRST so it sits behind the main billboard collection
    // in the scene's primitive draw order.
    const haloCollection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(haloCollection);
    haloCollectionRef.current = haloCollection;

    const collection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(collection);
    collectionRef.current = collection;

    // Cluster badges draw above the individual markers (added after the main
    // collection) but below labels.
    const clusterCollection = new BillboardCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(clusterCollection);
    clusterCollectionRef.current = clusterCollection;

    const labelCollection = new LabelCollection({ scene: cesiumViewer.scene });
    cesiumViewer.scene.primitives.add(labelCollection);
    labelCollectionRef.current = labelCollection;

    const billboardMap = billboardMapRef.current;
    const labelMap = labelMapRef.current;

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
        const position = Cartesian3.fromDegrees(cl.lon, cl.lat, SHIP_HEIGHT_M);
        const image = getClusterIcon(cl.count, CLUSTER_COLOR_SHIP);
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

    /**
     * Tear down every ship primitive (billboards, labels, clusters, halo) and
     * reset the visible-count. Shared by the intentional wipe paths (playback /
     * layer-off) and the deferred transient-empty wipe so they can never drift.
     */
    const clearAllPrimitives = () => {
      collection.removeAll();
      billboardMap.clear();
      if (!labelCollection.isDestroyed()) labelCollection.removeAll();
      labelMap.clear();
      if (!clusterCollection.isDestroyed()) clusterCollection.removeAll();
      clusterBillboardMap.clear();
      clusterInfoMap.clear();
      clusteredIdsRef.current.clear();
      if (!haloCollection.isDestroyed()) haloCollection.removeAll();
      haloRef.current = null;
      selectedMmsiForHaloRef.current = null;
      useVisibleCountsStore.getState().setVisibleShips(0);
      requestRender(cesiumViewer);
    };

    const syncShips = () => {
      if (collection.isDestroyed()) return;

      // Any sync invocation supersedes a pending transient-empty wipe: either
      // vessels are back (normal render below) or another wipe path runs now.
      if (emptyWipeTimerRef.current) {
        clearTimeout(emptyWipeTimerRef.current);
        emptyWipeTimerRef.current = null;
      }

      // Guard against the race window between playback mode activating and
      // React's cleanup effect firing.  If any subscription (AIS, VesselFinder,
      // filter change) fires while the live billboard collection is still alive
      // but playback is already active, clear immediately and bail out so no
      // live ships are drawn on top of the playback entities.
      if (usePlaybackStore.getState().mode === 'playback') {
        clearAllPrimitives();
        return;
      }

      const {
        ships,
        shipsEnabled: shipsOn,
        selectedMmsi: selMmsi,
        shipTypeFilters,
        shipLabelsEnabled: labelsEnabled,
        minSpeedKnots: minSog,
      } = useShipsStore.getState();

      // Layer opacity drives the per-billboard alpha; anomaly flags drive the
      // hue (red = impossible speed, amber = went dark) via shipBillboardColor.
      const shipOpacity = useAppStore.getState().layerOpacity['ships'] ?? 1;

      // Honour the master ships toggle even when the subscription fires just
      // before React's cleanup effect has had a chance to tear down the layer.
      if (!shipsOn) {
        clearAllPrimitives();
        return;
      }

      if (ships.size === 0) {
        // Transient-empty guard (ship disappear→reappear fix). A fast pan can
        // prune every in-view vessel out of the store for a poll or two before
        // the next fetch repopulates them; wiping all billboards instantly is
        // the blink. If nothing is currently drawn there is nothing to protect —
        // reset cheaply. Otherwise keep the existing vessels and arm a one-shot
        // wipe that fires only if the store is STILL empty after the grace
        // window (a genuine empty area). Any earlier sync clears this timer.
        useVisibleCountsStore.getState().setVisibleShips(0);
        if (billboardMap.size === 0 && clusterBillboardMap.size === 0) {
          clearAllPrimitives();
          return;
        }
        emptyWipeTimerRef.current = setTimeout(() => {
          emptyWipeTimerRef.current = null;
          if (collection.isDestroyed()) return;
          // Re-check: vessels may have returned, or another mode (playback) may
          // own teardown now — in either case the normal sync already handled it.
          if (useShipsStore.getState().ships.size !== 0) return;
          if (usePlaybackStore.getState().mode === 'playback') return;
          clearAllPrimitives();
        }, SHIP_EMPTY_WIPE_GRACE_MS);
        requestRender(cesiumViewer);
        return;
      }

      // Current viewport drives the in-view render cull. `bbox` is the UNEXPANDED
      // visible rectangle. The cull is fail-SAFE: it only runs when we have a
      // valid, non-whole-globe bbox AND the user hasn't asked to load everything.
      // A null/degenerate bbox (camera not settled yet) or a whole-globe view
      // keeps EVERY vessel, so ships still appear on the first frame and when
      // zoomed out — never dropping to empty. (Regression fix: ships were the
      // worst-hit layer because they are ALSO pruned from the store on a bad bbox.)
      const { bbox: viewBbox, wholeGlobe } = useViewportStore.getState();
      const loadAllGlobally = useDisplaySettingsStore.getState().loadAllGlobally;
      const cullBbox =
        !loadAllGlobally && !wholeGlobe && !isDegenerateBbox(viewBbox) ? viewBbox : null;

      // The selected vessel bypasses the in-view cull below via `mmsi !== selMmsi`
      // so it stays drawn even when panned off-screen. All vessels — AIS and
      // VesselFinder gap-fills alike — now live in the unified `ships` map keyed
      // by MMSI (or a `vfsfl:` position key for anonymous VF blips).

      // PASS 2a — AIS + VesselFinder billboards + labels + halo. Apply the type +
      // speed filters and the fail-safe in-view cull directly; there is no count
      // cap, so every in-view vessel renders. The selected vessel bypasses the
      // in-view cull (not the user's type/speed filters) so it stays drawn after
      // being panned away. VesselFinder vessels carry `source === 'vesselfinder'`
      // and are tinted amber by shipBillboardColor; otherwise they render exactly
      // like AIS vessels through this one path.
      const currentMmsis = new Set<string>();
      // Kept-set positions (id == billboard id) fed to the clusterer below.
      const keptEntities: ClusterInput[] = [];

      ships.forEach((ship, mmsi) => {
        if (shipTypeFilters[ship.shipType] === false) return;
        if ((ship.sog ?? 0) < minSog) return;
        if (cullBbox && mmsi !== selMmsi && !bboxContains(cullBbox, ship.lat, ship.lon)) return;
        currentMmsis.add(mmsi);
        keptEntities.push({ id: `ship:${mmsi}`, lat: ship.lat, lon: ship.lon });

        const isSelected = mmsi === selMmsi;
        const icon = selectShipIcon(icons, ship, isSelected);
        const position = Cartesian3.fromDegrees(ship.lon, ship.lat, SHIP_HEIGHT_M);
        const rotation = -CesiumMath.toRadians(ship.cog);

        const existing = billboardMap.get(mmsi);
        if (existing) {
          existing.position = position;
          existing.image = icon;
          existing.rotation = rotation;
          existing.scale = isSelected ? BILLBOARD_SCALE_SELECTED : BILLBOARD_SCALE;
          existing.color = shipBillboardColor(ship, shipOpacity);
          existing.show = true;

          // Keep the halo co-located with the ship as its position updates.
          // Also create the halo here if the selection effect fired before this
          // billboard was first added (selection-before-sync race condition).
          if (isSelected) {
            if (haloRef.current && mmsi === selectedMmsiForHaloRef.current) {
              haloRef.current.position = position;
            } else if (!haloCollection.isDestroyed()) {
              if (haloRef.current) haloCollection.remove(haloRef.current);
              haloRef.current = haloCollection.add({
                position,
                image: icons.haloIcon,
                scale: HALO_SCALE,
                verticalOrigin: VerticalOrigin.CENTER,
                horizontalOrigin: HorizontalOrigin.CENTER,
                disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
                id: `${mmsi}_halo`,
              });
              selectedMmsiForHaloRef.current = mmsi;
              haloPumpRef.current = HALO_RENDER_PUMP_FRAMES;
            }
          }
        } else {
          const bb = collection.add({
            position,
            image: icon,
            rotation,
            scale: isSelected ? BILLBOARD_SCALE_SELECTED : BILLBOARD_SCALE,
            color: shipBillboardColor(ship, shipOpacity),
            verticalOrigin: VerticalOrigin.CENTER,
            horizontalOrigin: HorizontalOrigin.CENTER,
            scaleByDistance: NEAR_FAR_SCALAR,
            translucencyByDistance: BILLBOARD_TRANSLUCENCY,
            show: true,
            // Disable depth testing within SURFACE_DEPTH_TEST_DISTANCE_M so
            // near-side markers aren't hidden by Photoreal 3D Tile terrain.
            // Beyond that distance normal depth testing resumes, so the globe
            // correctly occludes ships on the far side of the Earth.
            disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
            id: `ship:${mmsi}`,
          });
          billboardMap.set(mmsi, bb);

          // When a new billboard is created for the currently-selected ship,
          // add the halo immediately (the selection effect already fired but
          // found no billboard in the map at that point).
          if (isSelected && !haloCollection.isDestroyed()) {
            if (haloRef.current) haloCollection.remove(haloRef.current);
            haloRef.current = haloCollection.add({
              position,
              image: icons.haloIcon,
              scale: HALO_SCALE,
              verticalOrigin: VerticalOrigin.CENTER,
              horizontalOrigin: HorizontalOrigin.CENTER,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
              id: `${mmsi}_halo`,
            });
            selectedMmsiForHaloRef.current = mmsi;
            haloPumpRef.current = HALO_RENDER_PUMP_FRAMES;
          }
        }

        // Label: ship name (or MMSI fallback) alongside each vessel icon.
        // Anonymous VesselFinder SFL gap-fill blips (keyed `vfsfl:<lat>:<lon>`,
        // no name/MMSI) get NO label — their position-hash key is not meaningful
        // to show. Named or real-MMSI vessels (AIS or VF) label as usual.
        const labelText = ship.name.trim() || (ship.mmsi.startsWith('vfsfl:') ? '' : ship.mmsi);
        if (labelText && !labelCollection.isDestroyed()) {
          const existingLabel = labelMap.get(mmsi);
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
              scaleByDistance: SHIP_LABEL_NEAR_FAR,
              distanceDisplayCondition: SHIP_LABEL_DISTANCE_CONDITION,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
              show: labelsEnabled,
            });
            labelMap.set(mmsi, lbl);
          }
        }
      });

      // Remove stale AIS billboards
      const toRemove: string[] = [];
      billboardMap.forEach((_bb, mmsi) => {
        if (!currentMmsis.has(mmsi)) {
          toRemove.push(mmsi);
        }
      });
      for (const mmsi of toRemove) {
        const bb = billboardMap.get(mmsi);
        if (bb) collection.remove(bb);
        billboardMap.delete(mmsi);

        const lbl = labelMap.get(mmsi);
        if (lbl && !labelCollection.isDestroyed()) labelCollection.remove(lbl);
        labelMap.delete(mmsi);

        // If the removed ship was being tracked by the halo, clear it.
        if (mmsi === selectedMmsiForHaloRef.current) {
          if (!haloCollection.isDestroyed()) haloCollection.removeAll();
          haloRef.current = null;
          selectedMmsiForHaloRef.current = null;
        }
      }

      // ── LOD clustering ────────────────────────────────────────────────────
      // Bin the kept (filtered + in-view) vessel set — AIS and VesselFinder
      // gap-fills alike — into a camera-height-driven grid. At global/continental
      // zoom this collapses thousands of markers into a handful of count badges;
      // past the detail threshold cellSizeForHeight returns null and every vessel
      // renders individually (today's behaviour). The selected vessel is
      // force-kept as an individual (keepIds) so it is never swallowed by a badge.
      // Recompute runs here on each sync — including the debounced camera-settle
      // (viewport revision) subscription below — and never per frame.
      const clusteringEnabled = useClusterStore.getState().clusteringEnabled;
      const cameraHeight =
        cesiumViewer.camera.positionCartographic?.height ?? Number.POSITIVE_INFINITY;
      const cellSize = clusteringEnabled ? cellSizeForHeight(cameraHeight) : null;

      if (cellSize !== null) {
        // keepIds is expressed in the kept-entity id space (`ship:${mmsi}`).
        const keepIds = new Set<string>();
        if (selMmsi && ships.has(selMmsi)) keepIds.add(`ship:${selMmsi}`);
        const { clusters } = clusterByGrid(keptEntities, { cellSizeDeg: cellSize, keepIds });
        syncClusters(clusters);
        const clustered = new Set<string>();
        for (const cl of clusters) {
          for (const mid of cl.memberIds) clustered.add(mid);
        }
        clusteredIdsRef.current = clustered;
      } else {
        syncClusters([]);
        clusteredIdsRef.current = new Set();
      }

      // Hide the individual markers (+ labels) merged into a cluster badge; show
      // the rest. The selected vessel is never in the clustered set. This composes
      // with the dedicated filter-visibility effect, which also honours
      // clusteredIdsRef so it never re-shows a clustered vessel on a filter change.
      const clusteredIds = clusteredIdsRef.current;
      billboardMap.forEach((bb, mmsi) => {
        bb.show = !clusteredIds.has(`ship:${mmsi}`);
      });
      if (!labelCollection.isDestroyed()) {
        labelMap.forEach((lbl, mmsi) => {
          if (clusteredIds.has(`ship:${mmsi}`)) lbl.show = false;
        });
      }

      // Report the rendered count (post type/speed filter, post in-view cull) so
      // the stats strip shows the true in-view total, e.g. "842 / 3,000". Clustered
      // vessels still count — the badge represents them, they aren't dropped.
      useVisibleCountsStore.getState().setVisibleShips(currentMmsis.size);

      requestRender(cesiumViewer);
    };

    syncShips();
    // #6 — narrow the store subscription so a full resync only runs when a
    // slice syncShips actually READS changes. Previously this fired on EVERY
    // useShipsStore mutation — connection state, the 30 s trail-buffer poll,
    // trail window/bucket sliders, tracked-MMSI toggles, global/selected-trail
    // toggles — none of which syncShips reads, yet each forced a full O(ships)
    // re-iteration on top of the dedicated selection/filter/opacity effects.
    //
    // selectedMmsi is deliberately KEPT as a trigger: AreaScanPanel can select
    // a vessel that is currently off-screen (hence culled), and syncShips'
    // keepId cull-bypass is the ONLY path that creates a billboard for it.
    // shipTypeFilters / shipLabelsEnabled / minSpeedKnots are also kept — the
    // dedicated filter-visibility effect toggles `.show`, but syncShips is what
    // adds/removes billboards + labels, so both run on a filter change exactly
    // as before (the filter effect's own comment documents this intent).
    let prevSync = useShipsStore.getState();
    const unsubscribe = useShipsStore.subscribe((state) => {
      if (
        state.ships !== prevSync.ships ||
        state.selectedMmsi !== prevSync.selectedMmsi ||
        state.shipTypeFilters !== prevSync.shipTypeFilters ||
        state.minSpeedKnots !== prevSync.minSpeedKnots ||
        state.shipLabelsEnabled !== prevSync.shipLabelsEnabled ||
        state.shipsEnabled !== prevSync.shipsEnabled
      ) {
        prevSync = state;
        syncShips();
      }
    });
    unsubscribeRef.current = unsubscribe;

    // Re-cluster on camera settle. useViewportStore.revision bumps on the
    // debounced moveEnd (camera-settle) handler — never per frame — so this
    // recomputes the LOD band + grid only when the camera stops. syncShips reads
    // the fresh camera height each run.
    let prevRevision = useViewportStore.getState().revision;
    const unsubscribeViewport = useViewportStore.subscribe((state) => {
      if (state.revision !== prevRevision) {
        prevRevision = state.revision;
        syncShips();
      }
    });
    unsubscribeViewportRef.current = unsubscribeViewport;

    // Toggling clustering on/off (DisplayControls) re-runs the sync immediately.
    let prevClustering = useClusterStore.getState().clusteringEnabled;
    const unsubscribeCluster = useClusterStore.subscribe((state) => {
      if (state.clusteringEnabled !== prevClustering) {
        prevClustering = state.clusteringEnabled;
        syncShips();
      }
    });
    unsubscribeClusterRef.current = unsubscribeCluster;

    // Per-frame halo upkeep.  Ships have no dead-reckoning tick (their markers
    // only move on the ~5 s AIS poll), so this does two things:
    //   1. Keeps the selection halo co-located with its vessel's billboard —
    //      cheap insurance against the halo lagging the marker on any render.
    //   2. For a short burst after each halo (re)creation (haloPumpRef), pumps
    //      requestRender so the freshly-added halo billboard is actually drawn
    //      once its texture has finished decoding into the atlas.  This is the
    //      fix for the halo never appearing in live view: a single post-add
    //      requestRender races the async texture upload and, with no further
    //      data-driven renders, the ring would otherwise stay invisible.
    // When nothing is selected the callback is a near-no-op and requests no
    // render, so the scene returns to idle on-demand rendering.
    const onTick = () => {
      if (collection.isDestroyed()) return;
      const haloMmsi = selectedMmsiForHaloRef.current;
      if (haloRef.current && haloMmsi) {
        const bb = billboardMap.get(haloMmsi);
        if (bb) haloRef.current.position = bb.position;
      }
      if (haloPumpRef.current > 0) {
        haloPumpRef.current -= 1;
        requestRender(cesiumViewer);
      }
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
          if (typeof id === 'string') {
            const cluster = clusterInfoMap.get(id);
            if (cluster) {
              showClusterTooltip(cluster.count, movement.endPosition.x, movement.endPosition.y);
              return;
            }
            if (id.startsWith('ship:')) {
              const mmsi = id.slice(5);
              const ship = useShipsStore.getState().ships.get(mmsi);
              if (ship) {
                // Anonymous VesselFinder SFL gap-fills (keyed `vfsfl:…`, no name)
                // show a friendly placeholder instead of the position-hash key.
                const displayName =
                  ship.name.trim() || (mmsi.startsWith('vfsfl:') ? 'Unknown [VF]' : ship.mmsi);
                showTooltip(displayName, ship.sog, movement.endPosition.x, movement.endPosition.y);
                return;
              }
            }
          }
        }
        hideTooltip();
      } catch {
        hideTooltip();
      }
    }, ScreenSpaceEventType.MOUSE_MOVE);
    hoverHandlerRef.current = hoverHandler;

    // Click interaction — only select ships whose type is currently visible
    const clickHandler = new ScreenSpaceEventHandler(cesiumViewer.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = cesiumViewer.scene.pick(movement.position);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const id = picked.primitive.id as string;
          if (typeof id === 'string') {
            const cluster = clusterInfoMap.get(id);
            if (cluster) {
              // Progressive drill-down: fly toward the cluster centroid, floored
              // at CLUSTER_ZOOM_MIN_HEIGHT_M so one click never reaches the surface.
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
            if (id.startsWith('ship:')) {
              const mmsi = id.slice(5);
              const { ships, shipTypeFilters: filters } = useShipsStore.getState();
              const ship = ships.get(mmsi);
              if (ship && filters[ship.shipType] !== false) {
                useShipsStore.getState().setSelectedMmsi(mmsi);
                return;
              }
            }
          }
        }
        useShipsStore.getState().setSelectedMmsi(null);
      } catch {
        // Ignore pick errors
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      cleanup();
    };
  }, [viewer, shipsEnabled, isPlayback, cleanup, showTooltip, showClusterTooltip, hideTooltip]);

  // Update selection visuals when selectedMmsi changes.
  // Manages the halo billboard: clears any existing halo, adds a new one behind
  // the newly selected vessel.
  useEffect(() => {
    const collection = collectionRef.current;
    const haloCollection = haloCollectionRef.current;
    if (!collection || collection.isDestroyed()) return;

    const icons = getShipIcons();
    const ships = useShipsStore.getState().ships;

    // Clear previous halo unconditionally before potentially adding a new one.
    if (haloCollection && !haloCollection.isDestroyed()) {
      haloCollection.removeAll();
    }
    haloRef.current = null;
    selectedMmsiForHaloRef.current = null;
    haloPumpRef.current = 0;

    billboardMapRef.current.forEach((bb, mmsi) => {
      const ship = ships.get(mmsi);
      if (!ship) return;
      const isSelected = mmsi === selectedMmsi;
      bb.image = selectShipIcon(icons, ship, isSelected);
      bb.scale = isSelected ? BILLBOARD_SCALE_SELECTED : BILLBOARD_SCALE;

      if (isSelected && haloCollection && !haloCollection.isDestroyed()) {
        const position = Cartesian3.fromDegrees(ship.lon, ship.lat, SHIP_HEIGHT_M);
        const halo = haloCollection.add({
          position,
          image: icons.haloIcon,
          scale: HALO_SCALE,
          verticalOrigin: VerticalOrigin.CENTER,
          horizontalOrigin: HorizontalOrigin.CENTER,
          scaleByDistance: NEAR_FAR_SCALAR,
          disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
          id: `${mmsi}_halo`,
        });
        haloRef.current = halo;
        selectedMmsiForHaloRef.current = mmsi;
        haloPumpRef.current = HALO_RENDER_PUMP_FRAMES;
      }
    });
    requestRender(viewer as CesiumViewer | undefined);
  }, [selectedMmsi, viewer]);

  // Re-apply type-filter visibility whenever shipTypeFilters changes.
  // This is the authoritative reactive path: the Zustand subscription inside the
  // main effect also fires on filter changes (for position-update batches), but
  // having an explicit useEffect dep guarantees the billboard show/hide update
  // runs synchronously with React's commit phase — matching PlaybackLayer.
  useEffect(() => {
    const collection = collectionRef.current;
    const labelCollection = labelCollectionRef.current;
    if (!collection || collection.isDestroyed()) return;

    const { ships, minSpeedKnots: minSog } = useShipsStore.getState();

    let visibleAis = 0;
    billboardMapRef.current.forEach((bb, mmsi) => {
      const ship = ships.get(mmsi);
      if (!ship) return;
      const visible = shipTypeFilters[ship.shipType] !== false && (ship.sog ?? 0) >= minSog;
      const clustered = clusteredIdsRef.current.has(`ship:${mmsi}`);
      bb.show = visible && !clustered;
      if (visible) visibleAis++;
      if (labelCollection && !labelCollection.isDestroyed()) {
        const lbl = labelMapRef.current.get(mmsi);
        if (lbl) lbl.show = visible && shipLabelsEnabled && !clustered;
      }
    });

    useVisibleCountsStore.getState().setVisibleShips(visibleAis);
    requestRender(viewer as CesiumViewer | undefined);
  }, [shipTypeFilters, shipLabelsEnabled, minSpeedKnots, viewer]);

  // Reactive ships opacity
  useEffect(() => {
    const collection = collectionRef.current;
    if (!collection || collection.isDestroyed()) return;

    // AIS billboards are keyed by bare MMSI, so we can recover the ship to
    // preserve its anomaly hue (red/amber) while re-applying the layer alpha.
    // Cluster aggregate markers represent many vessels, so they stay white.
    const applyOpacity = (opacity: number) => {
      const ships = useShipsStore.getState().ships;
      billboardMapRef.current.forEach((bb, mmsi) => {
        const ship = ships.get(mmsi);
        bb.color = ship ? shipBillboardColor(ship, opacity) : Color.WHITE.withAlpha(opacity);
      });
      const clusterTint = Color.WHITE.withAlpha(opacity);
      clusterBillboardMapRef.current.forEach((bb) => {
        bb.color = clusterTint;
      });
    };

    let prevOpacity = useAppStore.getState().layerOpacity['ships'] ?? 1;
    applyOpacity(prevOpacity);

    const unsubscribe = useAppStore.subscribe((state) => {
      const newOpacity = state.layerOpacity['ships'] ?? 1;
      if (newOpacity === prevOpacity) return;
      prevOpacity = newOpacity;
      if (!collectionRef.current || collectionRef.current.isDestroyed()) return;
      applyOpacity(newOpacity);
      requestRender(viewer as CesiumViewer | undefined);
    });

    return unsubscribe;
  }, [shipsEnabled, viewer]);

  // Selected ship breadcrumb trail — draws the recent observed path as a thin
  // cyan polyline (last MAX_TRAIL_POINTS positions, already deduplicated by the
  // store). Hidden when nothing is selected or fewer than two points exist.
  useEffect(() => {
    const cesiumViewer = viewer as CesiumViewer | undefined;
    if (!cesiumViewer || cesiumViewer.isDestroyed() || !shipsEnabled || isPlayback) return;

    const MAX_TRAIL_POINTS = 50;
    const trailEntity = cesiumViewer.entities.add({
      show: false,
      polyline: {
        positions: [],
        width: 2,
        material: Color.fromCssColorString('#22d3ee').withAlpha(0.7),
        clampToGround: false,
      },
    });

    const updateTrail = () => {
      if (cesiumViewer.isDestroyed() || !trailEntity.polyline) return;
      const { selectedMmsi: sel, tracks } = useShipsStore.getState();
      const pts = sel ? tracks.get(sel) : undefined;
      if (!sel || !pts || pts.length < 2) {
        trailEntity.show = false;
        return;
      }
      const slice = pts.slice(Math.max(0, pts.length - MAX_TRAIL_POINTS));
      const positions = slice.map((p) =>
        Cartesian3.fromDegrees(p.lon, p.lat, SHIP_HEIGHT_M),
      );
      (trailEntity.polyline.positions as unknown as {
        setValue: (v: Cartesian3[]) => void;
      }).setValue(positions);
      trailEntity.show = true;
    };

    updateTrail();
    const unsubscribeTrail = useShipsStore.subscribe(updateTrail);

    return () => {
      unsubscribeTrail();
      if (!cesiumViewer.isDestroyed()) {
        cesiumViewer.entities.remove(trailEntity);
      }
    };
  }, [viewer, shipsEnabled, isPlayback]);

  // Tooltip cleanup on unmount
  useEffect(() => {
    return () => {
      if (tooltipElRef.current) {
        tooltipElRef.current.remove();
        tooltipElRef.current = null;
      }
    };
  }, []);

  return null;
}
