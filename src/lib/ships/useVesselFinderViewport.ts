/**
 * useVesselFinderViewport — on-demand VesselFinder DENSIFICATION for the
 * current zoomed-in viewport.
 *
 * When the camera is ZOOMED IN (not whole-globe), this hook fetches denser
 * vessels for the current view from `/api/ships/vesselfinder/viewport` shortly
 * after the camera settles, and merges any vessels NOT already present into the
 * unified ships map (add-only / AIS-preferred — see `mergeViewportShips`). When
 * the view is whole-globe / unresolved, it does NOT fetch — the always-on global
 * feed (which already includes server-merged VesselFinder data, source-tagged)
 * is sufficient.
 *
 * Politeness (the upstream is an unofficial API; the proxy also caches +
 * rate-limits, but we are polite client-side too):
 *  - DEBOUNCE: collapses a burst of camera `moveEnd` events into one fetch
 *    {@link VIEWPORT_REFETCH_DEBOUNCE_MS} after the camera finally settles.
 *  - THROTTLE: enforces a minimum interval between fetches; a settle inside the
 *    cooldown schedules a single trailing fetch so the FINAL view still densifies.
 *
 * Fail-safe: any fetch error is swallowed — no crash, the global feed still shows.
 * Pauses in playback mode; aborts the in-flight request and clears timers on
 * unmount; never writes state after unmount.
 *
 * Mount inside ShipLayer.tsx (alongside useAisStream) so it is active whenever
 * the globe is rendered.
 */

import { useEffect, useRef } from 'react';
import { useShipsStore } from '@/store/useShipsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useViewportStore } from '@/store/useViewportStore';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { VIEWPORT_REFETCH_DEBOUNCE_MS } from '@/lib/viewport/constants';
import {
  fetchVesselFinderViewport,
  shouldFetchViewport,
  deriveViewportZoom,
} from './vesselFinderClient';

/**
 * Minimum interval (ms) between on-demand viewport densification fetches.
 * On top of the camera-settle debounce, this keeps quick successive pans/zooms
 * from spamming the unofficial upstream even when the proxy would cache them.
 */
const VF_VIEWPORT_MIN_INTERVAL_MS = 15_000;

/**
 * Activates on-demand VesselFinder viewport densification while the ships layer
 * is enabled and the camera is zoomed in. No-ops in playback mode.
 */
export function useVesselFinderViewport(): void {
  const shipsEnabled = useShipsStore((s) => s.shipsEnabled);
  // Pause densification in playback mode — live VF data is irrelevant there.
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');
  // Bumped on every camera settle; drives the debounced viewport fetch below.
  const viewportRevision = useViewportStore((s) => s.revision);
  const debouncedRevision = useDebouncedValue(viewportRevision, VIEWPORT_REFETCH_DEBOUNCE_MS);

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!shipsEnabled || isPlayback) {
      clearThrottle();
      abortInFlight();
      return;
    }

    maybeFetch();

    return () => {
      clearThrottle();
      abortInFlight();
    };

    /** Fire now if past the cooldown, else schedule one trailing fetch. */
    function maybeFetch() {
      const vp = useViewportStore.getState();
      if (!shouldFetchViewport(vp.wholeGlobe, vp.fetchBbox)) return;

      const elapsed = Date.now() - lastFetchAtRef.current;
      if (elapsed >= VF_VIEWPORT_MIN_INTERVAL_MS) {
        void doFetch();
      } else {
        clearThrottle();
        throttleTimerRef.current = setTimeout(maybeFetch, VF_VIEWPORT_MIN_INTERVAL_MS - elapsed);
      }
    }

    async function doFetch() {
      if (!mountedRef.current || inFlightRef.current) return;
      const vp = useViewportStore.getState();
      // Re-check the gate at fire time — the camera may have zoomed back out
      // during the debounce/throttle window.
      if (!shouldFetchViewport(vp.wholeGlobe, vp.fetchBbox)) return;

      const bbox = vp.fetchBbox;
      inFlightRef.current = true;
      lastFetchAtRef.current = Date.now();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const ships = await fetchVesselFinderViewport(
          bbox,
          deriveViewportZoom(bbox),
          controller.signal,
        );
        if (!mountedRef.current) return;
        // Fail-safe: only merge when we actually got extra vessels.
        if (ships.length > 0) useShipsStore.getState().mergeViewportShips(ships);
      } catch {
        // Network / abort / upstream errors are non-fatal — the global feed
        // still shows; we simply add no extra vessels this cycle.
      } finally {
        inFlightRef.current = false;
        abortRef.current = null;
      }
    }

    function clearThrottle() {
      if (throttleTimerRef.current !== null) {
        clearTimeout(throttleTimerRef.current);
        throttleTimerRef.current = null;
      }
    }

    function abortInFlight() {
      if (abortRef.current) {
        abortRef.current.abort('cleanup');
        abortRef.current = null;
      }
      inFlightRef.current = false;
    }
  }, [shipsEnabled, isPlayback, debouncedRevision]);
}
