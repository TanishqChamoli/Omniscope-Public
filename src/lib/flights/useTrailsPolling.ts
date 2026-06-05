/**
 * useTrailsPolling — fetches backend-downsampled global trails on a slow
 * interval (every {@link TRAIL_POLL_INTERVAL_MS}) and writes the result into
 * the flights store's `trailBuffer` via `_setGlobalTrails`.
 *
 * Design intent:
 *  - Active only when both `flightsEnabled` AND `globalTrailsEnabled` are true.
 *  - Fetches immediately on mount/enable, then re-polls every 30 s — buckets
 *    are 30 min wide so more frequent polling is wasteful.
 *  - Re-fetches whenever the window/bucket/speed config changes so the trail
 *    length in the UI updates within one poll cycle.
 *  - Network errors are silently swallowed (non-fatal; trails remain at the
 *    last successful fetch until the next successful cycle).
 *  - Cleans up the AbortController on unmount/disable so no stale requests
 *    write into the store after the component is gone.
 *
 * Mount this hook inside FlightTrails.tsx (which is already inside
 * <ResiumViewer> in Globe.tsx) — no additional mount point needed.
 */

import { useEffect, useRef } from 'react';
import { useFlightsStore } from '@/store/useFlightsStore';
import { parseTrailsResponse } from './types';

/** Base URL for the flight API, matching client.ts. */
const FLIGHTS_API_BASE = (import.meta as { env?: Record<string, string> }).env?.VITE_FLIGHTS_API_BASE ?? '/api/flights';

/** How often (ms) to re-poll the downsampled trails endpoint. */
const TRAIL_POLL_INTERVAL_MS = 30_000;

/**
 * Activates backend-downsampled trail polling when global trails are enabled.
 *
 * Fetches `/api/flights/trails?bucketMin=…&windowMin=…&minSpeedKts=…` every
 * {@link TRAIL_POLL_INTERVAL_MS} and stores the result via
 * `_setGlobalTrails`. Stops automatically when disabled.
 *
 * Mount once inside a component that already guards against double-mounting
 * (FlightTrails.tsx is suitable since it's mounted at most once in Globe.tsx).
 */
export function useTrailsPolling(): void {
  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const globalTrailsEnabled = useFlightsStore((s) => s.globalTrailsEnabled);
  const trailWindowMin = useFlightsStore((s) => s.trailWindowMin);
  const trailBucketMin = useFlightsStore((s) => s.trailBucketMin);
  const trailMinSpeedKts = useFlightsStore((s) => s.trailMinSpeedKts);

  // Use a ref so the fetch callback always sees the latest setter without
  // being stale — the setter identity is stable but this is belt-and-suspenders.
  const setGlobalTrailsRef = useRef(useFlightsStore.getState()._setGlobalTrails);
  useEffect(() => {
    setGlobalTrailsRef.current = useFlightsStore.getState()._setGlobalTrails;
  });

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!flightsEnabled || !globalTrailsEnabled) {
      clearTimer();
      abortInFlight();
      return;
    }

    // Kick off an immediate fetch, then schedule recurring polls.
    fetchTrails();

    return () => {
      clearTimer();
      abortInFlight();
    };

    async function fetchTrails() {
      if (!mountedRef.current || inFlightRef.current) return;

      inFlightRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const url =
          `${FLIGHTS_API_BASE}/trails` +
          `?bucketMin=${trailBucketMin}` +
          `&windowMin=${trailWindowMin}` +
          `&minSpeedKts=${trailMinSpeedKts}`;

        const res = await fetch(url, { signal: controller.signal });
        if (!mountedRef.current) return;

        if (res.ok) {
          const json: unknown = await res.json();
          if (!mountedRef.current) return;
          setGlobalTrailsRef.current(parseTrailsResponse(json));
        }
      } catch {
        // Network / abort errors are non-fatal — keep the last good trails.
      } finally {
        inFlightRef.current = false;
        abortRef.current = null;
        if (mountedRef.current) scheduleNext();
      }
    }

    function scheduleNext() {
      clearTimer();
      if (!mountedRef.current) return;
      const s = useFlightsStore.getState();
      if (!s.flightsEnabled || !s.globalTrailsEnabled) return;
      timerRef.current = setTimeout(fetchTrails, TRAIL_POLL_INTERVAL_MS);
    }

    function clearTimer() {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    }

    function abortInFlight() {
      if (abortRef.current) {
        abortRef.current.abort('cleanup');
        abortRef.current = null;
      }
      inFlightRef.current = false;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flightsEnabled, globalTrailsEnabled, trailWindowMin, trailBucketMin, trailMinSpeedKts]);
}
