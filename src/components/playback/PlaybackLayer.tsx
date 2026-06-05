/**
 * PlaybackLayer — Cesium layer for playback mode.
 *
 * Renders interpolated flight (aircraft icon, rotated by heading, category-colored)
 * and ship (chevron icon, rotated by heading) positions from `usePlaybackData`
 * using `BillboardCollection` for batch GPU rendering — matching the look of the
 * live `FlightLayer` and `ShipLayer`.
 *
 * Clicking an entity opens the existing flight/ship inspector panel, populated
 * with a synthetic entity object built from the interpolated state at the
 * current scrubbed time.
 *
 * ### Performance architecture (GROUP 3 changes)
 *
 * The previous implementation caused React to re-render this component 60 times
 * per second: `usePlaybackData()` subscribed to `currentTime`, building
 * `InterpolatedFlightPosition[]` on every tick.  Every new `flights` array
 * reference triggered `useEffect([flights, ...])` which then updated billboard
 * positions via React's scheduler.
 *
 * The new approach:
 * - `usePlaybackData()` no longer returns `flights`/`ships`.  It only returns
 *   `flightTracks` / `shipTracks` (stable refs, updated only on cache revision)
 *   and `isLoading`.
 * - Billboard **position sync** happens imperatively inside `clock.onTick`,
 *   identical to how `FlightLayer` works.  Zero React renders per frame.
 * - `useEffect([flightTracks, shipTracks])` handles entity-set changes (add/
 *   remove billboards) only when new cache windows arrive (infrequent).
 *
 * Lifecycle:
 *  - Active only in `mode === 'playback'`; a no-op in live mode.
 *  - Creates BillboardCollections + LabelCollections on entering playback,
 *    destroys all primitives and clears selection state on exit.
 *  - Hooks `viewer.clock.onTick` to advance `currentTime` AND sync billboard
 *    positions in the same callback.
 *  - Debounces `camera.moveEnd` to update the store's `bbox` for server-side
 *    viewport filtering.
 *
 * Mount inside the ResiumViewer in Globe.tsx alongside other layer components.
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
import { usePlaybackStore, type Bbox } from '@/store/usePlaybackStore';
import { usePlaybackData } from '@/lib/playback/usePlaybackData';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useShipsStore } from '@/store/useShipsStore';
import type { Aircraft } from '@/lib/flights/types';
import type { Ship } from '@/lib/ships/types';
import type {
  InterpolatedFlightPosition,
  InterpolatedShipPosition,
  FlightTrack,
  ShipTrack,
} from '@/lib/playback/types';
import { buildFlightPositionsAt, buildShipPositionsAt } from '@/lib/playback/interpolate';
import { getIcons, selectIcon } from '@/components/flights/icons';
import { getShipIcons, selectShipIconByType } from '@/components/ships/icons';
import { getHaloIcon } from '@/components/icons/glyphs';
import { classifyFromDbFlags } from '@/lib/flights/category';
import { classifyShipTypeFromCode } from '@/lib/ships/types';
import { PlaybackSatellites } from './PlaybackSatellites';
import { PlaybackTrails } from './PlaybackTrails';
import { PlaybackEvents } from './PlaybackEvents';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BBOX_DEBOUNCE_MS = 400;

const GLOBE_WIDE_BBOX: Bbox = {
  minLat: -85,
  maxLat:  85,
  minLon: -180,
  maxLon:  180,
};

const FALLBACK_FLIGHT_ALT_M = 8_000;
const SHIP_HEIGHT_M = 50;

const FT_TO_M     = 0.3048;
const KNOTS_TO_MS = 0.514444;

const FLIGHT_BILLBOARD_SCALE = 0.5;
const SHIP_BILLBOARD_SCALE   = 0.45;
const NEAR_FAR_SCALAR_FLIGHT = new NearFarScalar(1_000, 1.5, 20_000_000, 0.4);
const NEAR_FAR_SCALAR_SHIP   = new NearFarScalar(500,   1.6, 20_000_000, 0.3);

const FLIGHT_LABEL_DISTANCE_CONDITION = new DistanceDisplayCondition(0, 2_500_000);
const SHIP_LABEL_DISTANCE_CONDITION   = new DistanceDisplayCondition(0, 1_500_000);
const FLIGHT_LABEL_SCALE = new NearFarScalar(100_000, 1.0, 2_500_000, 0.7);
const SHIP_LABEL_SCALE   = new NearFarScalar( 50_000, 1.0, 1_500_000, 0.7);

const FLIGHT_ID_PREFIX = 'playback:flight:';
const SHIP_ID_PREFIX   = 'playback:ship:';

// Pre-allocated scratch Cartesian3 for per-tick position updates.
// Cesium clones on billboard.position assignment (Billboard uses Cartesian3.clone
// internally), so reusing the same object across iterations is safe.
const SCRATCH_FLIGHT = new Cartesian3();
const SCRATCH_SHIP   = new Cartesian3();

// Halo scale: ~1.2× the base canvas size so the ring clearly encircles the
// selected billboard (matches the live FlightLayer / ShipLayer halo scale).
const HALO_SCALE = 1.2;

// ---------------------------------------------------------------------------
// Synthetic entity builders — playback position → inspector-compatible objects
// ---------------------------------------------------------------------------

/**
 * Build a synthetic {@link Aircraft} from an interpolated playback position.
 *
 * Feeds the existing `InspectorPanel` (which reads from `useFlightsStore`)
 * without any changes to the inspector itself.  Unit fields are converted
 * from the playback convention (ft, knots) to the store convention (m, m/s).
 */
export function buildSyntheticAircraft(pos: InterpolatedFlightPosition): Aircraft {
  return {
    icao24:         pos.id,
    callsign:       pos.callsign ?? null,
    registration:   null,
    aircraftType:   null,
    category:       null,
    latitude:       pos.lat,
    longitude:      pos.lon,
    altitudeM:      pos.alt != null ? pos.alt * FT_TO_M : null,
    velocityMS:     pos.gs  != null ? pos.gs  * KNOTS_TO_MS : null,
    heading:        pos.track,
    verticalRateMS: null,
    squawk:         null,
    onGround:       false,
    isMilitary:     ((pos.dbFlags ?? 0) & 1) !== 0,
    isInteresting:  ((pos.dbFlags ?? 0) & 2) !== 0,
    lastContact:    Math.floor(Date.now() / 1000),
    originCountry:  null,
  };
}

/**
 * Build a synthetic {@link Ship} from an interpolated playback position.
 *
 * Feeds the existing `ShipInspector` (which reads from `useShipsStore`)
 * without any changes to the inspector itself.
 */
export function buildSyntheticShip(pos: InterpolatedShipPosition): Ship {
  return {
    mmsi:       pos.id,
    name:       pos.name ?? '',
    lat:        pos.lat,
    lon:        pos.lon,
    sog:        pos.sog     ?? 0,
    cog:        pos.heading ?? 0,
    heading:    pos.heading ?? 0,
    lastUpdate: Date.now(),
    shipType:   classifyShipTypeFromCode(pos.shipTypeCode),
    navStatus:  0,
  };
}

// ---------------------------------------------------------------------------
// PlaybackLayer component
// ---------------------------------------------------------------------------

export function PlaybackLayer() {
  const { viewer } = useCesium();

  const mode    = usePlaybackStore((s) => s.mode);
  const playing = usePlaybackStore((s) => s.playing);
  const _tick   = usePlaybackStore((s) => s._tick);
  const setBbox = usePlaybackStore((s) => s.setBbox);

  // LayerPanel type filters + label toggles read in onTick via getState()
  // (no subscriptions needed here — onTick reads current values imperatively)
  const flightLabelsEnabled = useFlightsStore((s) => s.flightLabelsEnabled);
  const shipLabelsEnabled   = useShipsStore((s) => s.shipLabelsEnabled);

  // Subscribed so reactive effects below fire when these values change.
  // onTick continues to read them imperatively via getState() — these
  // subscriptions exist only to drive the useEffect dependency arrays.
  const flightsEnabled    = useFlightsStore((s) => s.flightsEnabled);
  const shipsEnabled      = useShipsStore((s) => s.shipsEnabled);
  const flightTypeFilter  = useFlightsStore((s) => s.flightTypeFilter);
  const minGroundSpeedKts = useFlightsStore((s) => s.minGroundSpeedKts);
  const shipTypeFilters   = useShipsStore((s) => s.shipTypeFilters);
  const minSpeedKnots     = useShipsStore((s) => s.minSpeedKnots);

  // For halo management: react to selection changes so the halo effect re-runs.
  const selectedIcao24 = useFlightsStore((s) => s.selectedIcao24);
  const selectedMmsi   = useShipsStore((s) => s.selectedMmsi);

  // flightTracks/shipTracks are the merged track sets from all cached windows.
  // They update only when new windows are fetched (revision change), NOT on
  // every currentTime tick — eliminating per-frame React re-renders.
  const { flightTracks, shipTracks } = usePlaybackData();

  // Flight primitives
  const flightColRef    = useRef<BillboardCollection | null>(null);
  const flightLblColRef = useRef<LabelCollection     | null>(null);
  const flightBbMapRef  = useRef<Map<string, Billboard>>(new Map());
  const flightLblMapRef = useRef<Map<string, Label>>(new Map());
  const flightPosRef    = useRef<Map<string, InterpolatedFlightPosition>>(new Map());

  // Ship primitives
  const shipColRef    = useRef<BillboardCollection | null>(null);
  const shipLblColRef = useRef<LabelCollection     | null>(null);
  const shipBbMapRef  = useRef<Map<string, Billboard>>(new Map());
  const shipLblMapRef = useRef<Map<string, Label>>(new Map());
  const shipPosRef    = useRef<Map<string, InterpolatedShipPosition>>(new Map());

  // Stable refs to current track data — read in onTick without stale closures
  const flightTracksRef = useRef<FlightTrack[]>(flightTracks);
  const shipTracksRef   = useRef<ShipTrack[]>(shipTracks);

  // Halo primitives — a single BillboardCollection ahead of the main ones so
  // the halo renders behind the marker billboard.  At most one halo at a time.
  const haloColRef         = useRef<BillboardCollection | null>(null);
  const haloRef            = useRef<Billboard | null>(null);
  const haloEntityIdRef    = useRef<string | null>(null);
  const haloEntityTypeRef  = useRef<'flight' | 'ship' | null>(null);

  // Tick driver
  const tickFnRef  = useRef<((c: unknown) => void) | null>(null);
  const lastRealMs = useRef<number>(0);

  // Click event handler
  const clickHandlerRef = useRef<ScreenSpaceEventHandler | null>(null);

  // Bbox debounce timer
  const bboxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ---------------------------------------------------------------------------
  // Keep track refs in sync when new windows arrive (infrequent)
  // ---------------------------------------------------------------------------
  useEffect(() => { flightTracksRef.current = flightTracks; }, [flightTracks]);
  useEffect(() => { shipTracksRef.current   = shipTracks;   }, [shipTracks]);

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  const destroyCollections = useCallback((v: CesiumViewer) => {
    if (tickFnRef.current) {
      if (!v.isDestroyed()) v.clock.onTick.removeEventListener(tickFnRef.current);
      tickFnRef.current = null;
    }

    if (clickHandlerRef.current && !clickHandlerRef.current.isDestroyed()) {
      clickHandlerRef.current.destroy();
      clickHandlerRef.current = null;
    }

    if (flightColRef.current) {
      if (!v.isDestroyed()) v.scene.primitives.remove(flightColRef.current);
      if (!flightColRef.current.isDestroyed()) flightColRef.current.destroy();
      flightColRef.current = null;
    }
    if (flightLblColRef.current) {
      if (!v.isDestroyed()) v.scene.primitives.remove(flightLblColRef.current);
      if (!flightLblColRef.current.isDestroyed()) flightLblColRef.current.destroy();
      flightLblColRef.current = null;
    }
    if (shipColRef.current) {
      if (!v.isDestroyed()) v.scene.primitives.remove(shipColRef.current);
      if (!shipColRef.current.isDestroyed()) shipColRef.current.destroy();
      shipColRef.current = null;
    }
    if (shipLblColRef.current) {
      if (!v.isDestroyed()) v.scene.primitives.remove(shipLblColRef.current);
      if (!shipLblColRef.current.isDestroyed()) shipLblColRef.current.destroy();
      shipLblColRef.current = null;
    }
    if (haloColRef.current) {
      if (!v.isDestroyed()) v.scene.primitives.remove(haloColRef.current);
      if (!haloColRef.current.isDestroyed()) haloColRef.current.destroy();
      haloColRef.current = null;
    }
    haloRef.current = null;
    haloEntityIdRef.current = null;
    haloEntityTypeRef.current = null;

    flightBbMapRef.current.clear();
    flightLblMapRef.current.clear();
    flightPosRef.current.clear();
    shipBbMapRef.current.clear();
    shipLblMapRef.current.clear();
    shipPosRef.current.clear();

    useFlightsStore.getState().setSelectedAircraft(null);
    useShipsStore.getState().setSelectedMmsi(null);
  }, []);

  // ---------------------------------------------------------------------------
  // Reset clock reference when play resumes
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (playing) {
      lastRealMs.current = Date.now();
    }
  }, [playing]);

  // ---------------------------------------------------------------------------
  // Create / destroy collections, tick listener, bbox listener, click handler
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    if (mode !== 'playback') {
      destroyCollections(v);
      return;
    }

    const icons      = getIcons();
    const shipIcons  = getShipIcons();

    // Halo collection added FIRST so it renders BEHIND the flight/ship billboard
    // collections in the scene's primitive draw order.
    const hc = new BillboardCollection({ scene: v.scene });
    v.scene.primitives.add(hc);
    haloColRef.current = hc;

    // Flight billboard + label collections
    const fc = new BillboardCollection({ scene: v.scene });
    v.scene.primitives.add(fc);
    flightColRef.current = fc;

    const flc = new LabelCollection({ scene: v.scene });
    v.scene.primitives.add(flc);
    flightLblColRef.current = flc;

    // Ship billboard + label collections
    const sc = new BillboardCollection({ scene: v.scene });
    v.scene.primitives.add(sc);
    shipColRef.current = sc;

    const slc = new LabelCollection({ scene: v.scene });
    v.scene.primitives.add(slc);
    shipLblColRef.current = slc;

    // -------------------------------------------------------------------------
    // onTick — advances simulated time AND syncs billboard positions.
    // This is the 60fps hot path.  No React state changes, no re-renders.
    // -------------------------------------------------------------------------
    lastRealMs.current = Date.now();

    const onTick = () => {
      // Advance simulated time
      const now   = Date.now();
      const delta = now - lastRealMs.current;
      lastRealMs.current = now;
      _tick(delta);

      if (fc.isDestroyed() || sc.isDestroyed()) return;

      const currentTime = usePlaybackStore.getState().currentTime;
      const {
        flightTypeFilter,
        flightsEnabled,
        flightLabelsEnabled: labelsEnabled,
        minGroundSpeedKts,
      } = useFlightsStore.getState();
      const {
        shipTypeFilters,
        shipsEnabled,
        shipLabelsEnabled: shipLabelsEn,
        minSpeedKnots,
      } = useShipsStore.getState();

      // ── Flight positions ──────────────────────────────────────────────────
      if (flightsEnabled) {
        const flightPositions = buildFlightPositionsAt(flightTracksRef.current, currentTime);
        const seenFlights = new Set<string>();

        for (const pos of flightPositions) {
          const category = classifyFromDbFlags(pos.dbFlags ?? 0);
          if (!flightTypeFilter[category]) continue;
          if ((pos.gs ?? 0) < minGroundSpeedKts) continue;

          seenFlights.add(pos.id);
          flightPosRef.current.set(pos.id, pos);

          const alt = pos.alt != null ? pos.alt * FT_TO_M : FALLBACK_FLIGHT_ALT_M;
          Cartesian3.fromDegrees(pos.lon, pos.lat, alt, undefined, SCRATCH_FLIGHT);

          const isMilitary    = (pos.dbFlags ?? 0) & 1;
          const isInteresting = (pos.dbFlags ?? 0) & 2;
          const icon     = selectIcon(icons, false, false, isMilitary !== 0, isInteresting !== 0);
          const rotation = -CesiumMath.toRadians(pos.track ?? 0);

          const existing = flightBbMapRef.current.get(pos.id);
          if (existing) {
            existing.position = SCRATCH_FLIGHT;
            existing.image    = icon;
            existing.rotation = rotation;
            existing.show     = true;
          } else {
            const bb = fc.add({
              position: SCRATCH_FLIGHT,
              image:    icon,
              rotation,
              scale:             FLIGHT_BILLBOARD_SCALE,
              verticalOrigin:    VerticalOrigin.CENTER,
              horizontalOrigin:  HorizontalOrigin.CENTER,
              scaleByDistance:   NEAR_FAR_SCALAR_FLIGHT,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
              id: `${FLIGHT_ID_PREFIX}${pos.id}`,
            });
            flightBbMapRef.current.set(pos.id, bb);
          }

          // Halo tracks the selected flight at the same interpolated position —
          // piggybacks on the existing SCRATCH_FLIGHT value at zero extra cost.
          if (haloRef.current && pos.id === haloEntityIdRef.current && haloEntityTypeRef.current === 'flight') {
            haloRef.current.position = SCRATCH_FLIGHT;
          }

          const labelText = pos.callsign?.trim() || pos.id.toUpperCase();
          if (!flc.isDestroyed()) {
            const existingLbl = flightLblMapRef.current.get(pos.id);
            if (existingLbl) {
              existingLbl.position = SCRATCH_FLIGHT;
              existingLbl.text     = labelText;
              existingLbl.show     = labelsEnabled;
            } else {
              const lbl = flc.add({
                position: SCRATCH_FLIGHT,
                text:             labelText,
                font:             '11px ui-monospace, "JetBrains Mono", monospace',
                fillColor:        Color.WHITE,
                outlineColor:     Color.BLACK,
                outlineWidth:     2,
                style:            LabelStyle.FILL_AND_OUTLINE,
                verticalOrigin:   VerticalOrigin.BOTTOM,
                horizontalOrigin: HorizontalOrigin.LEFT,
                pixelOffset:      new Cartesian2(6, -8),
                scaleByDistance:  FLIGHT_LABEL_SCALE,
                distanceDisplayCondition: FLIGHT_LABEL_DISTANCE_CONDITION,
                disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
                show: labelsEnabled,
              });
              flightLblMapRef.current.set(pos.id, lbl);
            }
          }
        }

        flightBbMapRef.current.forEach((bb, id) => {
          if (!seenFlights.has(id)) {
            bb.show = false;
            flightPosRef.current.delete(id);
            const lbl = flightLblMapRef.current.get(id);
            if (lbl) lbl.show = false;
          }
        });
      }

      // ── Ship positions ────────────────────────────────────────────────────
      if (shipsEnabled) {
        const shipPositions = buildShipPositionsAt(shipTracksRef.current, currentTime);
        const seenShips = new Set<string>();

        for (const pos of shipPositions) {
          const shipType = classifyShipTypeFromCode(pos.shipTypeCode);
          if (!shipTypeFilters[shipType]) continue;
          if ((pos.sog ?? 0) < minSpeedKnots) continue;

          seenShips.add(pos.id);
          shipPosRef.current.set(pos.id, pos);

          Cartesian3.fromDegrees(pos.lon, pos.lat, SHIP_HEIGHT_M, undefined, SCRATCH_SHIP);
          const rotation = -CesiumMath.toRadians(pos.heading ?? 0);
          const icon = selectShipIconByType(shipIcons, shipType);

          const existing = shipBbMapRef.current.get(pos.id);
          if (existing) {
            existing.position = SCRATCH_SHIP;
            existing.image    = icon;
            existing.rotation = rotation;
            existing.show     = true;
          } else {
            const bb = sc.add({
              position: SCRATCH_SHIP,
              image:    icon,
              rotation,
              scale:             SHIP_BILLBOARD_SCALE,
              verticalOrigin:    VerticalOrigin.CENTER,
              horizontalOrigin:  HorizontalOrigin.CENTER,
              scaleByDistance:   NEAR_FAR_SCALAR_SHIP,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
              id: `${SHIP_ID_PREFIX}${pos.id}`,
            });
            shipBbMapRef.current.set(pos.id, bb);
          }

          // Halo tracks the selected ship at the same interpolated position.
          if (haloRef.current && pos.id === haloEntityIdRef.current && haloEntityTypeRef.current === 'ship') {
            haloRef.current.position = SCRATCH_SHIP;
          }

          const labelText = pos.name?.trim() || pos.id;
          if (!slc.isDestroyed()) {
            const existingLbl = shipLblMapRef.current.get(pos.id);
            if (existingLbl) {
              existingLbl.position = SCRATCH_SHIP;
              existingLbl.text     = labelText;
              existingLbl.show     = shipLabelsEn;
            } else {
              const lbl = slc.add({
                position: SCRATCH_SHIP,
                text:             labelText,
                font:             '11px ui-monospace, "JetBrains Mono", monospace',
                fillColor:        Color.WHITE,
                outlineColor:     Color.BLACK,
                outlineWidth:     2,
                style:            LabelStyle.FILL_AND_OUTLINE,
                verticalOrigin:   VerticalOrigin.BOTTOM,
                horizontalOrigin: HorizontalOrigin.LEFT,
                pixelOffset:      new Cartesian2(6, -8),
                scaleByDistance:  SHIP_LABEL_SCALE,
                distanceDisplayCondition: SHIP_LABEL_DISTANCE_CONDITION,
                disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
                show: shipLabelsEn,
              });
              shipLblMapRef.current.set(pos.id, lbl);
            }
          }
        }

        shipBbMapRef.current.forEach((bb, id) => {
          if (!seenShips.has(id)) {
            bb.show = false;
            shipPosRef.current.delete(id);
            const lbl = shipLblMapRef.current.get(id);
            if (lbl) lbl.show = false;
          }
        });
      }

      // Dirty the scene so requestRenderMode redraws this frame.
      // Billboard mutations alone do not set scene._renderRequested.
      requestRender(v);
    };

    v.clock.onTick.addEventListener(onTick);
    tickFnRef.current = onTick;

    // Camera move end: debounced bbox update
    const computeAndSetBbox = () => {
      if (v.isDestroyed()) return;
      const rect = v.camera.computeViewRectangle();
      if (rect) {
        setBbox({
          minLat: CesiumMath.toDegrees(rect.south),
          maxLat: CesiumMath.toDegrees(rect.north),
          minLon: CesiumMath.toDegrees(rect.west),
          maxLon: CesiumMath.toDegrees(rect.east),
        });
      } else {
        setBbox(GLOBE_WIDE_BBOX);
      }
    };

    const scheduleBboxUpdate = () => {
      if (bboxTimerRef.current) clearTimeout(bboxTimerRef.current);
      bboxTimerRef.current = setTimeout(computeAndSetBbox, BBOX_DEBOUNCE_MS);
    };

    v.camera.moveEnd.addEventListener(scheduleBboxUpdate);
    computeAndSetBbox();

    // Click handler: select entity → inject synthetic object → open inspector
    const clickHandler = new ScreenSpaceEventHandler(v.scene.canvas);
    clickHandler.setInputAction((movement: { position: Cartesian2 }) => {
      try {
        const picked = v.scene.pick(movement.position);
        if (picked?.primitive instanceof Object && 'id' in picked.primitive) {
          const id = picked.primitive.id as unknown;
          if (typeof id === 'string') {
            if (id.startsWith(FLIGHT_ID_PREFIX)) {
              const hex = id.slice(FLIGHT_ID_PREFIX.length);
              const pos = flightPosRef.current.get(hex);
              if (pos) {
                const synthetic = buildSyntheticAircraft(pos);
                useFlightsStore.getState().setAircraft(new Map([[hex, synthetic]]));
                useFlightsStore.getState().setSelectedAircraft(hex);
                return;
              }
            } else if (id.startsWith(SHIP_ID_PREFIX)) {
              const mmsi = id.slice(SHIP_ID_PREFIX.length);
              const pos  = shipPosRef.current.get(mmsi);
              if (pos) {
                const synthetic = buildSyntheticShip(pos);
                useShipsStore.getState().upsertShips([synthetic]);
                useShipsStore.getState().setSelectedMmsi(mmsi);
                return;
              }
            }
          }
        }
        useFlightsStore.getState().setSelectedAircraft(null);
        useShipsStore.getState().setSelectedMmsi(null);
      } catch {
        // Ignore pick errors silently
      }
    }, ScreenSpaceEventType.LEFT_CLICK);
    clickHandlerRef.current = clickHandler;

    return () => {
      v.camera.moveEnd.removeEventListener(scheduleBboxUpdate);
      if (bboxTimerRef.current) clearTimeout(bboxTimerRef.current);
      destroyCollections(v);
      setBbox(null);
    };
    // _tick and setBbox are stable Zustand action refs — safe to omit
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, mode, destroyCollections]);

  // ---------------------------------------------------------------------------
  // Reactive label toggles — mirrors live FlightLayer/ShipLayer behaviour
  // ---------------------------------------------------------------------------
  useEffect(() => {
    flightLblMapRef.current.forEach((lbl) => { lbl.show = flightLabelsEnabled; });
    requestRender(viewer as CesiumViewer | undefined);
  }, [flightLabelsEnabled]);

  useEffect(() => {
    shipLblMapRef.current.forEach((lbl) => { lbl.show = shipLabelsEnabled; });
    requestRender(viewer as CesiumViewer | undefined);
  }, [shipLabelsEnabled]);

  // ---------------------------------------------------------------------------
  // Reactive layer-disable clear: immediately hide all playback billboards when
  // a layer's master toggle turns off, in both playing and paused states.
  //
  // requestRender() is called in both branches:
  //   - on disable → repaints the cleared scene immediately (critical when paused,
  //     because onTick doesn't fire in requestRenderMode with no pending render)
  //   - on re-enable → triggers the next onTick which re-populates billboards
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed() || mode !== 'playback') return;
    if (!flightsEnabled) {
      flightBbMapRef.current.forEach((bb)  => { bb.show  = false; });
      flightLblMapRef.current.forEach((lbl) => { lbl.show = false; });
      flightPosRef.current.clear();
    }
    requestRender(v);
  }, [flightsEnabled, mode, viewer]);

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed() || mode !== 'playback') return;
    if (!shipsEnabled) {
      shipBbMapRef.current.forEach((bb)  => { bb.show  = false; });
      shipLblMapRef.current.forEach((lbl) => { lbl.show = false; });
      shipPosRef.current.clear();
    }
    requestRender(v);
  }, [shipsEnabled, mode, viewer]);

  // ---------------------------------------------------------------------------
  // Reactive filter sync: when type-filter or speed-threshold changes, request
  // one render so onTick re-runs the seenFlights/seenShips reconciliation at the
  // current currentTime. This is essential when PAUSED — without it the scene
  // never repaints and stale filtered-out billboards stay visible. During active
  // playback the effect is harmless (the scene renders every frame already).
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (mode !== 'playback') return;
    requestRender(viewer as CesiumViewer | undefined);
  }, [flightTypeFilter, minGroundSpeedKts, mode, viewer]);

  useEffect(() => {
    if (mode !== 'playback') return;
    requestRender(viewer as CesiumViewer | undefined);
  }, [shipTypeFilters, minSpeedKnots, mode, viewer]);

  // ---------------------------------------------------------------------------
  // Selection halo — mirrors live FlightLayer / ShipLayer halo behaviour.
  //
  // A single halo billboard lives in the dedicated haloColRef collection which
  // was added BEFORE the flight/ship collections, ensuring the ring renders
  // behind the marker billboard.
  //
  // Lifecycle:
  //  - Fires whenever selectedIcao24 OR selectedMmsi changes (only one is set
  //    at a time thanks to the bidirectional-clearing convention).
  //  - Always clears the old halo first, then places a new one at the entity's
  //    current interpolated position (from flightPosRef / shipPosRef).
  //  - During playback the per-frame onTick callback keeps the halo co-located
  //    with the moving entity at zero extra cost (one Cartesian3 assignment).
  //  - No work is done when neither flight nor ship is selected.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (mode !== 'playback') return;
    const hc = haloColRef.current;
    if (!hc || hc.isDestroyed()) return;

    hc.removeAll();
    haloRef.current = null;
    haloEntityIdRef.current = null;
    haloEntityTypeRef.current = null;

    if (selectedIcao24) {
      const pos = flightPosRef.current.get(selectedIcao24);
      if (pos) {
        const alt = pos.alt != null ? pos.alt * FT_TO_M : FALLBACK_FLIGHT_ALT_M;
        const position = Cartesian3.fromDegrees(pos.lon, pos.lat, alt);
        const halo = hc.add({
          position,
          image:                    getHaloIcon(),
          scale:                    HALO_SCALE,
          verticalOrigin:           VerticalOrigin.CENTER,
          horizontalOrigin:         HorizontalOrigin.CENTER,
          scaleByDistance:          NEAR_FAR_SCALAR_FLIGHT,
          disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
        });
        haloRef.current = halo;
        haloEntityIdRef.current = selectedIcao24;
        haloEntityTypeRef.current = 'flight';
      }
    } else if (selectedMmsi) {
      const pos = shipPosRef.current.get(selectedMmsi);
      if (pos) {
        const position = Cartesian3.fromDegrees(pos.lon, pos.lat, SHIP_HEIGHT_M);
        const halo = hc.add({
          position,
          image:                    getHaloIcon(),
          scale:                    HALO_SCALE,
          verticalOrigin:           VerticalOrigin.CENTER,
          horizontalOrigin:         HorizontalOrigin.CENTER,
          scaleByDistance:          NEAR_FAR_SCALAR_SHIP,
          disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
        });
        haloRef.current = halo;
        haloEntityIdRef.current = selectedMmsi;
        haloEntityTypeRef.current = 'ship';
      }
    }

    requestRender(viewer as CesiumViewer | undefined);
  }, [selectedIcao24, selectedMmsi, mode, viewer]);

  return (
    <>
      <PlaybackSatellites />
      <PlaybackTrails flightTracks={flightTracks} shipTracks={shipTracks} />
      <PlaybackEvents />
    </>
  );
}
