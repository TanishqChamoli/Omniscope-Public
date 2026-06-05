/**
 * useShipHighlightLayer — shared overlay-highlight engine for ship-derived
 * "Intelligence" layers (currently the Sanctioned Vessels flag overlay).
 *
 * The maritime sibling of {@link import('./useFlightHighlightLayer').useFlightHighlightLayer}.
 * Rather than reach into ShipLayer / PlaybackLayer (which own their billboard
 * collections and diff them every frame), this hook owns a single emphasis
 * overlay layered on top of the base ship markers:
 *
 *   - a `BillboardCollection` of coloured glow halos (one per matched vessel)
 *   - a `LabelCollection` of always-on text labels (e.g. "SANCTIONED")
 *
 * ### Click pass-through (no own click handler)
 *
 * Halo / label primitives are given the **same `id`** as the underlying base
 * marker — `ship:<mmsi>` in live mode, `playback:ship:<mmsi>` in playback — so
 * the existing ShipLayer / PlaybackLayer click handlers resolve a click on a
 * halo to the correct vessel and open the existing ship inspector. The halo
 * texture has a transparent centre, so a dead-centre click falls through to the
 * base marker. This hook registers no click handler of its own.
 *
 * ### Mode-specific sync strategy
 *
 *   - **Live**: vessel positions update only when AIS data refreshes (the base
 *     ShipLayer doesn't dead-reckon between fixes), so the matched set is
 *     computed in a store subscription (`syncLive`) — no per-frame tick unless
 *     `pulse` is requested. This keeps request-render mode's power savings.
 *   - **Playback**: positions are time-interpolated, so `onTick` rebuilds them
 *     each frame via `buildShipPositionsAt` over the store's merged ship tracks
 *     — mirroring PlaybackLayer. Interpolated positions carry only an MMSI (no
 *     IMO), so playback matching is MMSI-only; live matching uses both.
 *
 * The visible-match count is pushed to the owning store via `onCountChange`
 * only when it actually changes, so the badge never causes per-frame re-renders.
 * `syncSignal` lets the caller force a re-sync when the matching basis changes
 * (e.g. the sanctions dataset finishes loading after the layer is enabled).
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
import { useShipsStore } from '@/store/useShipsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { buildShipPositionsAt } from '@/lib/playback/interpolate';
import { getGlowHaloIcon } from '@/components/icons/glyphs';
import { requestRender, SURFACE_DEPTH_TEST_DISTANCE_M } from '@/lib/cesium';
import type { Ship } from '@/lib/ships/types';
import type { InterpolatedShipPosition } from '@/lib/playback/types';

// Live ship billboard id prefix — MUST match ShipLayer's `ship:${mmsi}` scheme
// so the live click handler resolves a halo click back to the vessel.
const LIVE_SHIP_ID_PREFIX = 'ship:';
// Playback ship billboard id prefix — MUST match PlaybackLayer.SHIP_ID_PREFIX.
const PLAYBACK_SHIP_ID_PREFIX = 'playback:ship:';

// Height offset (metres) for ship billboards — matches ShipLayer/PlaybackLayer
// SHIP_HEIGHT_M so the halo sits exactly on the base vessel marker.
const SHIP_HEIGHT_M = 50;

// Halo emphasis scale; halo shrinks gently with distance, tracking the vessel
// billboard's own curve so it reads at city zoom without ballooning at range.
const HIGHLIGHT_HALO_SCALE = 1.4;
const HALO_NEAR_FAR_SCALAR = new NearFarScalar(1_000, 1.5, 20_000_000, 0.4);
// Intel label sizing — near-constant, fading slightly at range; always visible
// (no distanceDisplayCondition) because surfacing these vessels is the point.
const LABEL_NEAR_FAR_SCALAR = new NearFarScalar(100_000, 1.0, 8_000_000, 0.6);
const LABEL_PIXEL_OFFSET = new Cartesian2(0, -20);

// Pulse animation (optional): alpha oscillates to draw the eye to danger.
const PULSE_PERIOD_MS = 1_600;
const PULSE_MIN_ALPHA = 0.5;
const PULSE_MAX_ALPHA = 1.0;

// Pre-allocated scratch so we don't allocate per matched vessel per frame.
// Cesium clones on `billboard.position` / `label.position` assignment.
const SCRATCH_C3 = new Cartesian3();
// Reusable Color for the pulsing tint; Cesium clones on `billboard.color` assignment.
const SCRATCH_COLOR = new Color();

export interface UseShipHighlightLayerOptions {
  /** Master toggle for the layer. When false the overlay is fully torn down. */
  enabled: boolean;
  /** Halo / label accent colour as an `[r, g, b]` byte triple (0–255). */
  rgb: readonly [number, number, number];
  /** When true the halo alpha pulses (keeps the scene rendering — use sparingly). */
  pulse?: boolean;
  /** Predicate: should this live ship be highlighted? */
  matchLive: (ship: Ship) => boolean;
  /** Label text for a highlighted live ship (null/empty → no label). */
  labelLive: (ship: Ship) => string | null;
  /** Predicate: should this interpolated playback position be highlighted? */
  matchPlayback: (pos: InterpolatedShipPosition) => boolean;
  /** Label text for a highlighted playback position (null/empty → no label). */
  labelPlayback: (pos: InterpolatedShipPosition) => string | null;
  /** Called with the visible-match count, only when the count changes. */
  onCountChange: (count: number) => void;
  /**
   * Opaque value whose identity change forces a full re-sync (teardown +
   * rebuild). Pass the matching dataset (e.g. the sanctions index) so the
   * overlay refreshes the moment the data finishes loading after enable.
   */
  syncSignal?: unknown;
}

/**
 * Mounts a ship-highlight emphasis overlay driven by the supplied matchers.
 * Returns nothing; intended to be called from a renderer component mounted
 * inside the Resium `<Viewer>` (so {@link useCesium} resolves the viewer).
 */
export function useShipHighlightLayer(opts: UseShipHighlightLayerOptions): void {
  const { viewer } = useCesium();

  const enabled = opts.enabled;
  const mode = usePlaybackStore((s) => s.mode);
  const syncSignal = opts.syncSignal;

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
    };

    /** Apply the current pulse alpha to all halos (optional emphasis). */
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
    // LIVE mode: subscription-driven matched-set sync (+ optional pulse tick)
    // -----------------------------------------------------------------------
    if (mode === 'live') {
      const syncLive = () => {
        if (haloCollection.isDestroyed()) return;
        // Defensive: if playback activated before this effect tears down, bail.
        if (usePlaybackStore.getState().mode === 'playback') return;

        const { ships, shipsEnabled } = useShipsStore.getState();
        if (!shipsEnabled || ships.size === 0) {
          clearAll();
          reportCount(0);
          requestRender(v);
          return;
        }

        const seen = new Set<string>();
        ships.forEach((ship, mmsi) => {
          if (!optsRef.current.matchLive(ship)) return;
          const id = `${LIVE_SHIP_ID_PREFIX}${mmsi}`;
          seen.add(id);
          Cartesian3.fromDegrees(ship.lon, ship.lat, SHIP_HEIGHT_M, undefined, SCRATCH_C3);
          upsert(id, optsRef.current.labelLive(ship));
        });

        prune(seen);
        applyPulse();
        reportCount(seen.size);
        requestRender(v);
      };

      syncLive();

      // Narrow the subscription to the slices syncLive reads.
      let prev = useShipsStore.getState();
      const unsubscribe = useShipsStore.subscribe((state) => {
        if (state.ships !== prev.ships || state.shipsEnabled !== prev.shipsEnabled) {
          prev = state;
          syncLive();
        }
      });

      // Only keep the per-frame loop alive when a pulse animation is requested;
      // otherwise the overlay is fully static between AIS refreshes.
      let onTick: (() => void) | null = null;
      if (optsRef.current.pulse) {
        onTick = () => {
          if (haloCollection.isDestroyed() || haloMap.size === 0) return;
          applyPulse();
          requestRender(v);
        };
        v.clock.onTick.addEventListener(onTick);
      }

      return () => {
        unsubscribe();
        if (onTick && !v.isDestroyed()) v.clock.onTick.removeEventListener(onTick);
        if (!v.isDestroyed()) {
          v.scene.primitives.remove(labelCollection);
          v.scene.primitives.remove(haloCollection);
        }
        if (!labelCollection.isDestroyed()) labelCollection.destroy();
        if (!haloCollection.isDestroyed()) haloCollection.destroy();
        haloMap.clear();
        labelMap.clear();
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

      const { shipsEnabled } = useShipsStore.getState();
      if (!shipsEnabled) {
        if (haloMap.size > 0 || labelMap.size > 0) {
          clearAll();
          requestRender(v);
        }
        reportCount(0);
        return;
      }

      const { currentTime, playbackShipTracks } = usePlaybackStore.getState();
      const positions = buildShipPositionsAt(playbackShipTracks, currentTime);

      const seen = new Set<string>();
      for (const pos of positions) {
        if (!optsRef.current.matchPlayback(pos)) continue;
        const id = `${PLAYBACK_SHIP_ID_PREFIX}${pos.id}`;
        seen.add(id);
        Cartesian3.fromDegrees(pos.lon, pos.lat, SHIP_HEIGHT_M, undefined, SCRATCH_C3);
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
      optsRef.current.onCountChange(0);
      requestRender(v);
    };
  }, [viewer, enabled, mode, syncSignal]);
}
