/**
 * useFlightHighlightLayer — shared overlay-highlight engine for the two
 * "Intelligence" flight-derived layers (Emergency Squawks + Surveillance
 * Aircraft).
 *
 * Both layers are pure *derivations* over the flights that `FlightLayer` (live)
 * and `PlaybackLayer` (playback) already render. Rather than re-implement the
 * heavy billboard pipeline twice, this hook owns a single emphasis overlay:
 *
 *   - a `BillboardCollection` of coloured glow halos (one per matched aircraft)
 *   - a `LabelCollection` of always-on text labels (e.g. "HIJACK", "MILITARY")
 *
 * ### Why an overlay (and not mutating FlightLayer's billboards)
 *
 * FlightLayer / PlaybackLayer own their collections and diff them every frame;
 * reaching into them from another component would create ownership conflicts.
 * An independent halo overlay layered *on top* is self-contained, cannot fight
 * the base rendering, and disappears completely when the layer is toggled off
 * (zero visual effect when disabled — the collections are destroyed).
 *
 * ### Click pass-through (no own click handler)
 *
 * The halo / label primitives are given the **same `id`** as the underlying
 * base marker — `icao24` in live mode, `playback:flight:<hex>` in playback —
 * so the existing FlightLayer / PlaybackLayer click handlers resolve a click on
 * a halo to the correct aircraft and open the existing inspector. The halo
 * texture has a transparent centre, so even when a click lands dead-centre it
 * falls through to the base marker. Either way the inspector opens; this hook
 * registers no click handler of its own.
 *
 * ### Mode-specific sync strategy
 *
 *   - **Live**: the matched set changes only when flight data refreshes (~5s),
 *     so it is computed in a store subscription (`syncLive`) and the per-frame
 *     `onTick` merely dead-reckons the known matched set forward — mirroring
 *     FlightLayer's sync/tick split for efficiency.
 *   - **Playback**: positions are time-interpolated, so `onTick` rebuilds them
 *     each frame via `buildFlightPositionsAt` over the store's merged tracks —
 *     mirroring PlaybackLayer. It reads `usePlaybackStore.playbackFlightTracks`
 *     directly and does NOT call `usePlaybackData()` (which would trigger
 *     duplicate window fetches).
 *
 * The visible-match count is pushed to the owning store via `onCountChange`
 * only when it actually changes, so the badge never causes per-frame re-renders.
 */

import { useEffect, useRef } from 'react';
import { useCesium } from 'resium';
import {
  BillboardCollection,
  LabelCollection,
  LabelStyle,
  Cartesian3,
  Cartesian2,
  Color,
  NearFarScalar,
  VerticalOrigin,
  HorizontalOrigin,
  type Billboard,
  type Label,
  type Viewer as CesiumViewer,
} from 'cesium';
import { useFlightsStore } from '@/store/useFlightsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { predictPosition, type PositionSnapshot } from '@/components/flights/interpolation';
import { buildFlightPositionsAt } from '@/lib/playback/interpolate';
import { getGlowHaloIcon } from '@/components/icons/glyphs';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';
import type { Aircraft } from '@/lib/flights/types';
import type { InterpolatedFlightPosition } from '@/lib/playback/types';

// Playback flight billboard id prefix — MUST match PlaybackLayer.FLIGHT_ID_PREFIX
// so the playback click handler resolves a halo click back to the aircraft.
const PLAYBACK_FLIGHT_ID_PREFIX = 'playback:flight:';

// Feet → metres; playback altitudes arrive in feet (matches PlaybackLayer).
const FT_TO_M = 0.3048;
// Fallback altitude for playback flights with no reported altitude (matches PlaybackLayer).
const FALLBACK_FLIGHT_ALT_M = 8_000;

// Halo emphasis: slightly larger than the cyan selection halo (1.2) so the
// intelligence highlight clearly stands apart from a normal selection.
const HIGHLIGHT_HALO_SCALE = 1.5;
// Halo shrinks gently with distance, tracking the flight billboard's own scale curve.
const HALO_NEAR_FAR_SCALAR = new NearFarScalar(1_000, 1.6, 20_000_000, 0.45);
// Intel label sizing — near-constant, fading slightly at range; always visible
// (no distanceDisplayCondition) because surfacing these aircraft is the point.
const LABEL_NEAR_FAR_SCALAR = new NearFarScalar(100_000, 1.0, 8_000_000, 0.6);
const LABEL_PIXEL_OFFSET = new Cartesian2(0, -22);

// Pulse animation (emergency only): alpha oscillates to draw the eye.
const PULSE_PERIOD_MS = 1_400;
const PULSE_MIN_ALPHA = 0.45;
const PULSE_MAX_ALPHA = 1.0;

// Pre-allocated scratch so we don't allocate a Cartesian3 per matched aircraft
// per frame. Cesium clones on `billboard.position`/`label.position` assignment.
const SCRATCH_C3 = new Cartesian3();
// Reusable Color for the pulsing tint; Cesium clones on `billboard.color` assignment.
const SCRATCH_COLOR = new Color();

export interface UseFlightHighlightLayerOptions {
  /** Master toggle for the layer. When false the overlay is fully torn down. */
  enabled: boolean;
  /** Halo / label accent colour as an `[r, g, b]` byte triple (0–255). */
  rgb: readonly [number, number, number];
  /** When true the halo alpha pulses (use sparingly — keeps the scene rendering). */
  pulse?: boolean;
  /** Predicate: should this live aircraft be highlighted? */
  matchLive: (ac: Aircraft) => boolean;
  /** Label text for a highlighted live aircraft (null/empty → no label). */
  labelLive: (ac: Aircraft) => string | null;
  /** Predicate: should this interpolated playback position be highlighted? */
  matchPlayback: (pos: InterpolatedFlightPosition) => boolean;
  /** Label text for a highlighted playback position (null/empty → no label). */
  labelPlayback: (pos: InterpolatedFlightPosition) => string | null;
  /** Called with the visible-match count, only when the count changes. */
  onCountChange: (count: number) => void;
}

/**
 * Mounts a flight-highlight emphasis overlay driven by the supplied matchers.
 * Returns nothing; intended to be called from a renderer component mounted
 * inside the Resium `<Viewer>` (so {@link useCesium} resolves the viewer).
 */
export function useFlightHighlightLayer(opts: UseFlightHighlightLayerOptions): void {
  const { viewer } = useCesium();

  // Re-run the whole setup when the toggle flips or the globe's mode changes;
  // mode is captured per-effect-instance so the tick path is chosen once.
  const enabled = opts.enabled;
  const mode = usePlaybackStore((s) => s.mode);

  // Keep the latest matcher/label/count callbacks reachable from the long-lived
  // tick + subscription closures without re-running the setup effect on every
  // render (the matcher functions are recreated each render by the caller).
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    const v = viewer as CesiumViewer | undefined;
    if (!v || v.isDestroyed()) return;
    if (!enabled) return;

    const haloImage = getGlowHaloIcon(
      optsRef.current.rgb[0],
      optsRef.current.rgb[1],
      optsRef.current.rgb[2],
    );
    const labelOutline = Color.fromBytes(
      optsRef.current.rgb[0],
      optsRef.current.rgb[1],
      optsRef.current.rgb[2],
    );

    const haloCollection = new BillboardCollection({ scene: v.scene });
    v.scene.primitives.add(haloCollection);
    const labelCollection = new LabelCollection({ scene: v.scene });
    v.scene.primitives.add(labelCollection);

    const haloMap = new Map<string, Billboard>();
    const labelMap = new Map<string, Label>();
    /** Live-mode only: id → last-known snapshot (drives per-frame dead-reckoning). */
    const liveMatches = new Map<string, PositionSnapshot>();

    let prevCount = -1;
    const reportCount = (n: number) => {
      if (n !== prevCount) {
        prevCount = n;
        optsRef.current.onCountChange(n);
      }
    };

    /** Upsert a halo + optional label for `id` at the scratch position. */
    const upsert = (id: string, label: string | null) => {
      const existingHalo = haloMap.get(id);
      if (existingHalo) {
        existingHalo.position = SCRATCH_C3;
      } else {
        haloMap.set(
          id,
          haloCollection.add({
            position: SCRATCH_C3,
            image: haloImage,
            scale: HIGHLIGHT_HALO_SCALE,
            verticalOrigin: VerticalOrigin.CENTER,
            horizontalOrigin: HorizontalOrigin.CENTER,
            scaleByDistance: HALO_NEAR_FAR_SCALAR,
            disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
            // Same id as the base marker so existing click handlers resolve it.
            id,
          }),
        );
      }

      if (label && !labelCollection.isDestroyed()) {
        const existingLabel = labelMap.get(id);
        if (existingLabel) {
          existingLabel.position = SCRATCH_C3;
          if (existingLabel.text !== label) existingLabel.text = label;
        } else {
          labelMap.set(
            id,
            labelCollection.add({
              position: SCRATCH_C3,
              text: label,
              font: '700 11px ui-monospace, "JetBrains Mono", monospace',
              fillColor: Color.WHITE,
              outlineColor: labelOutline,
              outlineWidth: 3,
              style: LabelStyle.FILL_AND_OUTLINE,
              verticalOrigin: VerticalOrigin.BOTTOM,
              horizontalOrigin: HorizontalOrigin.CENTER,
              pixelOffset: LABEL_PIXEL_OFFSET,
              scaleByDistance: LABEL_NEAR_FAR_SCALAR,
              disableDepthTestDistance: SURFACE_DEPTH_TEST_DISTANCE_M,
              id,
            }),
          );
        }
      }
    };

    /** Remove every halo/label whose id is not in `seen`. */
    const prune = (seen: Set<string>) => {
      for (const id of Array.from(haloMap.keys())) {
        if (!seen.has(id)) {
          const bb = haloMap.get(id);
          if (bb && !haloCollection.isDestroyed()) haloCollection.remove(bb);
          haloMap.delete(id);
        }
      }
      for (const id of Array.from(labelMap.keys())) {
        if (!seen.has(id)) {
          const lbl = labelMap.get(id);
          if (lbl && !labelCollection.isDestroyed()) labelCollection.remove(lbl);
          labelMap.delete(id);
        }
      }
    };

    /** Clear the whole overlay (used on disable / data-empty). */
    const clearAll = () => {
      if (!haloCollection.isDestroyed()) haloCollection.removeAll();
      if (!labelCollection.isDestroyed()) labelCollection.removeAll();
      haloMap.clear();
      labelMap.clear();
      liveMatches.clear();
    };

    /** Apply the current pulse alpha to all halos (emergency emphasis). */
    const applyPulse = () => {
      if (!optsRef.current.pulse || haloMap.size === 0) return;
      const phase = ((Date.now() % PULSE_PERIOD_MS) / PULSE_PERIOD_MS) * Math.PI * 2;
      const k = 0.5 + 0.5 * Math.sin(phase);
      const alpha = PULSE_MIN_ALPHA + (PULSE_MAX_ALPHA - PULSE_MIN_ALPHA) * k;
      Color.fromAlpha(Color.WHITE, alpha, SCRATCH_COLOR);
      haloMap.forEach((bb) => {
        bb.color = SCRATCH_COLOR;
      });
    };

    // -----------------------------------------------------------------------
    // LIVE mode: subscription-driven matched-set sync + per-frame DR tick
    // -----------------------------------------------------------------------
    if (mode === 'live') {
      const syncLive = () => {
        if (haloCollection.isDestroyed()) return;
        // Defensive: if playback activated before this effect tears down, bail.
        if (usePlaybackStore.getState().mode === 'playback') return;

        const { aircraft, flightsEnabled } = useFlightsStore.getState();
        if (!flightsEnabled || aircraft.size === 0) {
          clearAll();
          reportCount(0);
          requestRender(v);
          return;
        }

        const seen = new Set<string>();
        liveMatches.clear();
        aircraft.forEach((ac, icao24) => {
          if (!optsRef.current.matchLive(ac)) return;
          seen.add(icao24);
          const label = optsRef.current.labelLive(ac);
          liveMatches.set(icao24, {
            latitude: ac.latitude,
            longitude: ac.longitude,
            altitude: ac.altitudeM,
            velocity: ac.velocityMS,
            heading: ac.heading,
            verticalRate: ac.verticalRateMS,
            timestamp: ac.lastContact * 1000,
          });

          Cartesian3.fromDegrees(ac.longitude, ac.latitude, ac.altitudeM ?? 0, undefined, SCRATCH_C3);
          upsert(icao24, label);
        });

        prune(seen);
        reportCount(seen.size);
        requestRender(v);
      };

      syncLive();

      // Narrow the subscription to the slices syncLive reads.
      let prev = useFlightsStore.getState();
      const unsubscribe = useFlightsStore.subscribe((state) => {
        if (state.aircraft !== prev.aircraft || state.flightsEnabled !== prev.flightsEnabled) {
          prev = state;
          syncLive();
        }
      });

      const onTick = () => {
        if (haloCollection.isDestroyed() || liveMatches.size === 0) return;
        const now = Date.now();
        liveMatches.forEach((snapshot, icao24) => {
          const predicted = predictPosition(snapshot, now);
          Cartesian3.fromDegrees(
            predicted.longitude,
            predicted.latitude,
            predicted.altitude,
            undefined,
            SCRATCH_C3,
          );
          const bb = haloMap.get(icao24);
          if (bb) bb.position = SCRATCH_C3;
          const lbl = labelMap.get(icao24);
          if (lbl) lbl.position = SCRATCH_C3;
        });
        applyPulse();
        // Keep the scene live so motion + pulse are visible under requestRenderMode.
        requestRender(v);
      };
      v.clock.onTick.addEventListener(onTick);

      return () => {
        unsubscribe();
        if (!v.isDestroyed()) v.clock.onTick.removeEventListener(onTick);
        if (!v.isDestroyed()) {
          v.scene.primitives.remove(labelCollection);
          v.scene.primitives.remove(haloCollection);
        }
        if (!labelCollection.isDestroyed()) labelCollection.destroy();
        if (!haloCollection.isDestroyed()) haloCollection.destroy();
        haloMap.clear();
        labelMap.clear();
        liveMatches.clear();
        optsRef.current.onCountChange(0);
        requestRender(v);
      };
    }

    // -----------------------------------------------------------------------
    // PLAYBACK mode: per-frame rebuild from interpolated positions
    // -----------------------------------------------------------------------
    const onTick = () => {
      if (haloCollection.isDestroyed()) return;
      if (usePlaybackStore.getState().mode !== 'playback') return;

      const { flightsEnabled } = useFlightsStore.getState();
      if (!flightsEnabled) {
        if (haloMap.size > 0 || labelMap.size > 0) {
          clearAll();
          requestRender(v);
        }
        reportCount(0);
        return;
      }

      const { currentTime, playbackFlightTracks } = usePlaybackStore.getState();
      const positions = buildFlightPositionsAt(playbackFlightTracks, currentTime);

      const seen = new Set<string>();
      for (const pos of positions) {
        if (!optsRef.current.matchPlayback(pos)) continue;
        const id = `${PLAYBACK_FLIGHT_ID_PREFIX}${pos.id}`;
        seen.add(id);
        const alt = pos.alt != null ? pos.alt * FT_TO_M : FALLBACK_FLIGHT_ALT_M;
        Cartesian3.fromDegrees(pos.lon, pos.lat, alt, undefined, SCRATCH_C3);
        upsert(id, optsRef.current.labelPlayback(pos));
      }

      prune(seen);
      applyPulse();
      reportCount(seen.size);
      requestRender(v);
    };
    v.clock.onTick.addEventListener(onTick);

    return () => {
      if (!v.isDestroyed()) v.clock.onTick.removeEventListener(onTick);
      if (!v.isDestroyed()) {
        v.scene.primitives.remove(labelCollection);
        v.scene.primitives.remove(haloCollection);
      }
      if (!labelCollection.isDestroyed()) labelCollection.destroy();
      if (!haloCollection.isDestroyed()) haloCollection.destroy();
      haloMap.clear();
      labelMap.clear();
      liveMatches.clear();
      optsRef.current.onCountChange(0);
      requestRender(v);
    };
  }, [viewer, enabled, mode]);
}
