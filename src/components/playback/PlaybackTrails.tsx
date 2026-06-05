/**
 * PlaybackTrails — breadcrumb polyline trails in playback mode.
 *
 * ### Performance approach (per-entity Primitive with per-vertex colors)
 *
 * The previous implementation created one `Polyline` per trail segment, generating
 * up to 90,000–270,000 Polyline objects rebuilt every 500 ms.  This component
 * now creates **one `GeometryInstance` per entity**, bundled into two Primitives
 * (one for flights, one for ships) via `PolylineColorAppearance`.  Per-vertex
 * `Color` arrays preserve the original cyan (flights) and amber (ships) gradients.
 *
 * Object count: O(N) instead of O(N × segments).
 * 3,000 flight tracks × 30 pts → ~3,000 GeometryInstances vs ~90,000 Polylines.
 *
 * ### Rendering
 * - **Flights**: cyan alpha-gradient, identical colour ramp to live FlightTrails.
 * - **Ships**: amber/gold gradient, identical to live ShipTrails.
 * - Each trail is capped at {@link MAX_TRAIL_PTS} vertices via every-Nth decimation.
 * - Rebuilds are **throttled** to at most every {@link TRAIL_REBUILD_MS} ms.
 *   On rebuild: destroy both Primitives, recreate from scratch.  With `asynchronous: false`
 *   the geometry compiles synchronously — no 1-frame gap.
 *
 * ### Filters
 * - Respects `flightsEnabled` + `flightTypeFilter` (from `useFlightsStore`).
 * - Respects `shipsEnabled`   + `shipTypeFilters`  (from `useShipsStore`).
 * - Trail toggle and length controlled by playback-specific settings
 *   (`playbackFlightTrailsEnabled`, etc.) in {@link usePlaybackStore}.
 *
 * ### Lifecycle
 * - Mounted by {@link PlaybackLayer} only while `mode === 'playback'`.
 * - Rendered inside `<ResiumViewer>` so {@link useCesium} is available.
 */

import { memo, useEffect, useRef, useCallback } from 'react';
import { useCesium } from 'resium';
import {
  Primitive,
  GeometryInstance,
  PolylineGeometry,
  PolylineColorAppearance,
  Color,
  Cartesian3,
  type Viewer as CesiumViewer,
} from 'cesium';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useShipsStore } from '@/store/useShipsStore';
import type { FlightTrack, ShipTrack, FlightWindowPoint, ShipWindowPoint } from '@/lib/playback/types';
import { interpolateFlightPoint, interpolateShipPoint } from '@/lib/playback/interpolate';
import { classifyFromDbFlags } from '@/lib/flights/category';
import { classifyShipTypeFromCode } from '@/lib/ships/types';
import { haversineKm, MAX_SHIP_SPEED_KN } from '@/lib/ships/metadata';
import { trailColorStop } from '@/components/flights/trailColors';
import { shipTrailColorStop } from '@/components/ships/shipTrailColors';
import { requestRender } from '@/lib/cesium';
import { passesMinSpeed } from '@/lib/shared/trailSpeedFilter';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TRAIL_WIDTH = 2;

/**
 * Minimum real-time interval (ms) between full Primitive rebuilds.
 * Prevents regenerating all geometry at 60 fps — twice a second is plenty.
 */
const TRAIL_REBUILD_MS = 500;

/**
 * Maximum trail points per entity after decimation.
 * Playback trails can span multiple windows; cap keeps geometry bounded.
 */
const MAX_TRAIL_PTS = 50;

/** Camera height (metres) above which trail polylines are sub-pixel — enter cull state. */
const TRAIL_CULL_ON_M  = 5_000_000;
/** Camera height (metres) below which trails are re-enabled — 10 % hysteresis exit threshold. */
const TRAIL_CULL_OFF_M = 4_500_000;

// ---------------------------------------------------------------------------
// Props
// ---------------------------------------------------------------------------

export interface PlaybackTrailsProps {
  /**
   * Merged flight tracks from all cached windows (stable reference between
   * cache updates, NOT updated on every `currentTime` tick).
   */
  flightTracks: FlightTrack[];
  /**
   * Merged ship tracks. Same semantics as {@link PlaybackTrailsProps.flightTracks}.
   */
  shipTracks: ShipTrack[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Downsample `pts` to at most `maxPts` via uniform every-Nth selection,
 * always preserving the first and last elements.
 */
function decimate<T>(pts: T[], maxPts: number): T[] {
  if (pts.length <= maxPts) return pts;
  const result: T[] = [];
  const step = (pts.length - 1) / (maxPts - 1);
  for (let i = 0; i < maxPts; i++) {
    result.push(pts[Math.round(i * step)]!);
  }
  return result;
}

/**
 * Build (or destroy+rebuild) a Primitive for one set of entity trails.
 *
 * Returns `null` if there are no visible entities; the caller should skip
 * `scene.primitives.add()` in that case and keep the existing primitive.
 */
function buildPrimitive(instances: GeometryInstance[]): Primitive | null {
  if (instances.length === 0) return null;
  return new Primitive({
    geometryInstances: instances,
    appearance: new PolylineColorAppearance(),
    asynchronous: false,
  });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

/**
 * Renders playback breadcrumb trails using one Primitive per entity type.
 *
 * Wrapped in `React.memo` so it only re-renders when `flightTracks` /
 * `shipTracks` change by reference (i.e. when new cache windows arrive),
 * not on every `currentTime` animation-frame tick.
 */
export const PlaybackTrails = memo(function PlaybackTrails({
  flightTracks,
  shipTracks,
}: PlaybackTrailsProps) {
  const { viewer } = useCesium();

  const flightPrimRef = useRef<Primitive | null>(null);
  const shipPrimRef   = useRef<Primitive | null>(null);

  // Keep track data accessible from rebuild without stale closures
  const flightTracksRef = useRef<FlightTrack[]>(flightTracks);
  const shipTracksRef   = useRef<ShipTrack[]>(shipTracks);

  useEffect(() => { flightTracksRef.current = flightTracks; }, [flightTracks]);
  useEffect(() => { shipTracksRef.current   = shipTracks;   }, [shipTracks]);

  // ---------------------------------------------------------------------------
  // Create / destroy Primitives on mount / unmount
  // ---------------------------------------------------------------------------
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    // Primitives are created lazily on first rebuild — nothing to add here.

    return () => {
      if (flightPrimRef.current) {
        if (!v.isDestroyed()) v.scene.primitives.remove(flightPrimRef.current);
        if (!flightPrimRef.current.isDestroyed()) flightPrimRef.current.destroy();
        flightPrimRef.current = null;
      }
      if (shipPrimRef.current) {
        if (!v.isDestroyed()) v.scene.primitives.remove(shipPrimRef.current);
        if (!shipPrimRef.current.isDestroyed()) shipPrimRef.current.destroy();
        shipPrimRef.current = null;
      }
    };
  }, [viewer]);

  // ---------------------------------------------------------------------------
  // Core rebuild — replaces both Primitives atomically
  // ---------------------------------------------------------------------------
  const doRebuild = useCallback(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;

    // Altitude cull: at global/continental zoom trails are sub-pixel — skip geometry.
    if (v.camera.positionCartographic.height > TRAIL_CULL_ON_M) {
      if (flightPrimRef.current) {
        if (!v.isDestroyed()) v.scene.primitives.remove(flightPrimRef.current);
        if (!flightPrimRef.current.isDestroyed()) flightPrimRef.current.destroy();
        flightPrimRef.current = null;
      }
      if (shipPrimRef.current) {
        if (!v.isDestroyed()) v.scene.primitives.remove(shipPrimRef.current);
        if (!shipPrimRef.current.isDestroyed()) shipPrimRef.current.destroy();
        shipPrimRef.current = null;
      }
      requestRender(v);
      return;
    }

    const {
      playbackFlightTrailsEnabled,
      playbackFlightTrailMinutes,
      playbackShipTrailsEnabled,
      playbackShipTrailMinutes,
      currentTime,
      getBucketSec,
    } = usePlaybackStore.getState();

    const { flightTypeFilter, flightsEnabled, minGroundSpeedKts } = useFlightsStore.getState();
    const { shipTypeFilters,   shipsEnabled, minSpeedKnots }  = useShipsStore.getState();

    // ── Flight trails ────────────────────────────────────────────────────────
    const flightInstances: GeometryInstance[] = [];

    if (flightsEnabled && playbackFlightTrailsEnabled) {
      const trailMs      = playbackFlightTrailMinutes * 60_000;
      const trailStartMs = currentTime - trailMs;

      for (const track of flightTracksRef.current) {
        const category = classifyFromDbFlags(track.dbFlags ?? 0);
        if (!flightTypeFilter[category]) continue;

        // Skip flights that haven't started yet in simulated time (lookahead windows)
        const firstFlightPt = track.points[0];
        if (!firstFlightPt || firstFlightPt.ts > currentTime) continue;

        // Interpolated tip first; null only if points array is empty
        const endPos = interpolateFlightPoint(track.points, currentTime);
        if (!endPos) continue;

        // Mirror PlaybackLayer's min-ground-speed filter using the interpolated
        // tip speed (kts), so trails for below-threshold aircraft aren't drawn.
        if (!passesMinSpeed(endPos.gs, minGroundSpeedKts)) continue;

        // Collect trail window points (may be empty for very recently-started flights)
        const windowPts: FlightWindowPoint[] = [];
        for (const p of track.points) {
          if (p.ts > currentTime) break;
          if (p.ts >= trailStartMs) windowPts.push(p);
        }

        // Always append the interpolated tip so active flights get at least a stub trail
        const allPts: FlightWindowPoint[] = [
          ...windowPts,
          { ts: currentTime, lat: endPos.lat, lon: endPos.lon,
            alt: endPos.alt, gs: endPos.gs, track: endPos.track },
        ];

        const capped = decimate(allPts, MAX_TRAIL_PTS);
        const n = capped.length;
        if (n < 2) continue;

        const positions: Cartesian3[] = [];
        const colors: Color[] = [];
        for (let i = 0; i < n; i++) {
          const pt = capped[i]!;
          const t = n > 1 ? i / (n - 1) : 1;
          const [r, g, b, a] = trailColorStop(t);
          positions.push(Cartesian3.fromDegrees(pt.lon, pt.lat, 0));
          colors.push(new Color(r / 255, g / 255, b / 255, a));
        }

        flightInstances.push(
          new GeometryInstance({
            geometry: new PolylineGeometry({
              positions,
              colors,
              colorsPerVertex: true,
              width: TRAIL_WIDTH,
            }),
          }),
        );
      }
    }

    // ── Ship trails ──────────────────────────────────────────────────────────
    const shipInstances: GeometryInstance[] = [];

    if (shipsEnabled && playbackShipTrailsEnabled) {
      const trailMs      = playbackShipTrailMinutes * 60_000;
      const trailStartMs = currentTime - trailMs;

      for (const track of shipTracksRef.current) {
        const shipType = classifyShipTypeFromCode(track.shipTypeCode);
        if (!shipTypeFilters[shipType]) continue;

        // Skip ships that haven't started yet in simulated time (lookahead windows)
        const firstShipPt = track.points[0];
        if (!firstShipPt || firstShipPt.ts > currentTime) continue;

        // Interpolated tip first; null only if points array is empty
        const endPos = interpolateShipPoint(track.points, currentTime);
        if (!endPos) continue;

        // Mirror PlaybackLayer's min-speed filter using the interpolated tip
        // SOG (kts), so trails for below-threshold vessels aren't drawn.
        if (!passesMinSpeed(endPos.sog, minSpeedKnots)) continue;

        const windowPts: ShipWindowPoint[] = [];
        for (const p of track.points) {
          if (p.ts > currentTime) break;
          if (p.ts >= trailStartMs) windowPts.push(p);
        }

        // Reject AIS outliers: skip any point whose implied speed vs the last
        // accepted point exceeds MAX_SHIP_SPEED_KN (60 kn). Converts dKm/dtH
        // from km/h to knots by dividing by 1.852.
        const filteredPts: ShipWindowPoint[] = [];
        for (let i = 0; i < windowPts.length; i++) {
          const p = windowPts[i]!;
          if (filteredPts.length === 0) { filteredPts.push(p); continue; }
          const prev = filteredPts[filteredPts.length - 1]!;
          const dtH  = (p.ts - prev.ts) / 3_600_000;
          const dKm  = haversineKm(prev.lat, prev.lon, p.lat, p.lon);
          if (dtH > 0 && dKm / (dtH * 1.852) <= MAX_SHIP_SPEED_KN) filteredPts.push(p);
        }

        // Split filtered points into contiguous segments at AIS dark-period gaps
        // (gap > 2 × bucketSec). Emit one GeometryInstance per segment so
        // cross-map bridging lines are never drawn over dark periods.
        const GAP_THRESHOLD_MS = getBucketSec() * 2 * 1_000;
        const tipPt: ShipWindowPoint = {
          ts: currentTime, lat: endPos.lat, lon: endPos.lon,
          sog: endPos.sog, heading: endPos.heading,
        };
        const segments: ShipWindowPoint[][] = [];
        let seg: ShipWindowPoint[] = [];
        for (const pt of filteredPts) {
          if (seg.length > 0 && pt.ts - seg[seg.length - 1]!.ts > GAP_THRESHOLD_MS) {
            segments.push(seg);
            seg = [];
          }
          seg.push(pt);
        }
        // Append interpolated tip to the final (active) segment.
        seg.push(tipPt);
        segments.push(seg);

        for (const s of segments) {
          const capped = decimate(s, MAX_TRAIL_PTS);
          const n = capped.length;
          if (n < 2) continue;

          const positions: Cartesian3[] = [];
          const colors: Color[] = [];
          for (let i = 0; i < n; i++) {
            const pt = capped[i]!;
            const t = n > 1 ? i / (n - 1) : 1;
            const [r, g, b, a] = shipTrailColorStop(t);
            positions.push(Cartesian3.fromDegrees(pt.lon, pt.lat, 0));
            colors.push(new Color(r / 255, g / 255, b / 255, a));
          }

          shipInstances.push(
            new GeometryInstance({
              geometry: new PolylineGeometry({
                positions,
                colors,
                colorsPerVertex: true,
                width: TRAIL_WIDTH,
              }),
            }),
          );
        }
      }
    }

    // ── Atomically swap both Primitives ──────────────────────────────────────
    if (flightPrimRef.current) {
      if (!v.isDestroyed()) v.scene.primitives.remove(flightPrimRef.current);
      if (!flightPrimRef.current.isDestroyed()) flightPrimRef.current.destroy();
      flightPrimRef.current = null;
    }
    const fp = buildPrimitive(flightInstances);
    if (fp) { v.scene.primitives.add(fp); flightPrimRef.current = fp; }

    if (shipPrimRef.current) {
      if (!v.isDestroyed()) v.scene.primitives.remove(shipPrimRef.current);
      if (!shipPrimRef.current.isDestroyed()) shipPrimRef.current.destroy();
      shipPrimRef.current = null;
    }
    const sp = buildPrimitive(shipInstances);
    if (sp) { v.scene.primitives.add(sp); shipPrimRef.current = sp; }

    requestRender(v);
  }, [viewer]); // all state read imperatively via getState() / refs — stable dep

  // ---------------------------------------------------------------------------
  // Throttled rebuild subscription — fires on store changes, coalesced to 500ms
  // ---------------------------------------------------------------------------
  useEffect(() => {
    let lastRebuildMs   = 0;
    let pendingTimer: ReturnType<typeof setTimeout> | null = null;

    const schedule = () => {
      const now     = Date.now();
      const elapsed = now - lastRebuildMs;
      if (elapsed >= TRAIL_REBUILD_MS) {
        if (pendingTimer !== null) { clearTimeout(pendingTimer); pendingTimer = null; }
        lastRebuildMs = now;
        doRebuild();
      } else if (pendingTimer === null) {
        pendingTimer = setTimeout(() => {
          pendingTimer  = null;
          lastRebuildMs = Date.now();
          doRebuild();
        }, TRAIL_REBUILD_MS - elapsed);
      }
    };

    const u1 = usePlaybackStore.subscribe((next, prev) => {
      if (
        next.currentTime                    !== prev.currentTime                    ||
        next.playbackFlightTrailsEnabled    !== prev.playbackFlightTrailsEnabled    ||
        next.playbackShipTrailsEnabled      !== prev.playbackShipTrailsEnabled      ||
        next.playbackFlightTrailMinutes     !== prev.playbackFlightTrailMinutes     ||
        next.playbackShipTrailMinutes       !== prev.playbackShipTrailMinutes
      ) {
        schedule();
      }
    });

    const u2 = useFlightsStore.subscribe((next, prev) => {
      if (
        next.flightTypeFilter !== prev.flightTypeFilter ||
        next.flightsEnabled !== prev.flightsEnabled ||
        next.minGroundSpeedKts !== prev.minGroundSpeedKts
      ) {
        schedule();
      }
    });

    const u3 = useShipsStore.subscribe((next, prev) => {
      if (
        next.shipTypeFilters !== prev.shipTypeFilters ||
        next.shipsEnabled !== prev.shipsEnabled ||
        next.minSpeedKnots !== prev.minSpeedKnots
      ) {
        schedule();
      }
    });

    doRebuild();

    return () => {
      u1(); u2(); u3();
      if (pendingTimer !== null) clearTimeout(pendingTimer);
    };
  }, [doRebuild]);

  // Immediate rebuild when track data changes (new windows fetched)
  useEffect(() => {
    doRebuild();
  }, [flightTracks, shipTracks, doRebuild]);

  // Re-evaluate altitude cull when zoom crosses the threshold (fires only on crossing).
  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;
    let prevCulled = v.camera.positionCartographic.height > TRAIL_CULL_ON_M;
    const onCameraChanged = () => {
      // Hysteresis: once culled, require height to drop below TRAIL_CULL_OFF_M before
      // re-enabling; once enabled, cull only above TRAIL_CULL_ON_M. Prevents pop-pop
      // when camera oscillates near the boundary.
      const nowCulled = prevCulled
        ? v.camera.positionCartographic.height > TRAIL_CULL_OFF_M
        : v.camera.positionCartographic.height > TRAIL_CULL_ON_M;
      if (nowCulled !== prevCulled) {
        prevCulled = nowCulled;
        doRebuild();
      }
    };
    v.camera.changed.addEventListener(onCameraChanged);
    return () => {
      if (!v.isDestroyed()) v.camera.changed.removeEventListener(onCameraChanged);
    };
  }, [viewer, doRebuild]);

  return null;
});
