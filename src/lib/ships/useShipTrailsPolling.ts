/**
 * useShipTrailsPolling — fetches backend-downsampled global ship trails on a
 * slow interval (every {@link SHIP_TRAIL_POLL_INTERVAL_MS}) and writes the
 * result into the ships store's `shipTrailBuffer` via `_setGlobalShipTrails`.
 *
 * Design intent mirrors {@link import('@/lib/flights/useTrailsPolling').useTrailsPolling}:
 *  - Active only when both `shipsEnabled` AND `globalShipTrailsEnabled` are true.
 *  - Fetches immediately on mount/enable, then re-polls every 30 s — ship
 *    positions update slowly, so more frequent polling is wasteful.
 *  - Re-fetches whenever window/bucket config changes so the trail length
 *    updates within one poll cycle.
 *  - Network errors are silently swallowed (non-fatal; trails remain at the
 *    last successful fetch until the next successful cycle).
 *  - Cleans up the AbortController on unmount/disable so no stale requests
 *    write into the store after the component is gone.
 *
 * Mount this hook inside ShipTrails.tsx, which is already inside
 * <ResiumViewer> in Globe.tsx — no additional mount point needed.
 */

import { useEffect, useRef } from 'react';
import { useShipsStore } from '@/store/useShipsStore';
import type { ShipTrailPoint } from '@/store/useShipsStore';

/** Base URL for the ship API. */
const SHIPS_API_BASE =
  (import.meta as { env?: Record<string, string> }).env?.VITE_SHIPS_API_BASE ?? '/api/ships';

/** How often (ms) to re-poll the downsampled ship trails endpoint. */
const SHIP_TRAIL_POLL_INTERVAL_MS = 30_000;

/**
 * Parse a `/api/ships/trails` response into the per-vessel Map the store
 * consumes.  The endpoint returns:
 *
 * ```json
 * { "trails": [{ "mmsi": "...", "points": [{ "ts": ..., "lat": ..., "lon": ... }] }] }
 * ```
 *
 * Returns an empty Map on any shape mismatch (non-fatal; stale buffer is kept).
 */
function parseShipTrailsResponse(json: unknown): Map<string, ShipTrailPoint[]> {
  const map = new Map<string, ShipTrailPoint[]>();
  if (
    typeof json !== 'object' ||
    json === null ||
    !Array.isArray((json as Record<string, unknown>).trails)
  ) {
    return map;
  }
  const trails = (json as { trails: unknown[] }).trails;
  for (const t of trails) {
    if (
      typeof t !== 'object' ||
      t === null ||
      typeof (t as Record<string, unknown>).mmsi !== 'string' ||
      !Array.isArray((t as Record<string, unknown>).points)
    ) {
      continue;
    }
    const { mmsi, points } = t as { mmsi: string; points: unknown[] };
    const parsed: ShipTrailPoint[] = [];
    for (const p of points) {
      if (
        typeof p === 'object' &&
        p !== null &&
        typeof (p as Record<string, unknown>).ts === 'number' &&
        typeof (p as Record<string, unknown>).lat === 'number' &&
        typeof (p as Record<string, unknown>).lon === 'number'
      ) {
        const { ts, lat, lon } = p as { ts: number; lat: number; lon: number };
        parsed.push({ ts, lat, lon });
      }
    }
    if (parsed.length > 0) map.set(mmsi, parsed);
  }
  return map;
}

/**
 * Activates backend-downsampled ship trail polling when global ship trails are
 * enabled.
 *
 * Fetches `/api/ships/trails?bucketSec=…&windowMin=…` every
 * {@link SHIP_TRAIL_POLL_INTERVAL_MS} and stores the result via
 * `_setGlobalShipTrails`. Stops automatically when disabled.
 *
 * Mount once inside ShipTrails.tsx (which is mounted at most once in Globe.tsx).
 */
export function useShipTrailsPolling(): void {
  const shipsEnabled = useShipsStore((s) => s.shipsEnabled);
  const globalShipTrailsEnabled = useShipsStore((s) => s.globalShipTrailsEnabled);
  const shipTrailWindowMin = useShipsStore((s) => s.shipTrailWindowMin);
  const shipTrailBucketSec = useShipsStore((s) => s.shipTrailBucketSec);

  const setGlobalShipTrailsRef = useRef(
    useShipsStore.getState()._setGlobalShipTrails,
  );
  useEffect(() => {
    setGlobalShipTrailsRef.current = useShipsStore.getState()._setGlobalShipTrails;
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
    if (!shipsEnabled || !globalShipTrailsEnabled) {
      clearTimer();
      abortInFlight();
      return;
    }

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
          `${SHIPS_API_BASE}/trails` +
          `?bucketSec=${shipTrailBucketSec}` +
          `&windowMin=${shipTrailWindowMin}`;

        const res = await fetch(url, { signal: controller.signal });
        if (!mountedRef.current) return;

        if (res.ok) {
          const json: unknown = await res.json();
          if (!mountedRef.current) return;
          setGlobalShipTrailsRef.current(parseShipTrailsResponse(json));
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
      const s = useShipsStore.getState();
      if (!s.shipsEnabled || !s.globalShipTrailsEnabled) return;
      timerRef.current = setTimeout(fetchTrails, SHIP_TRAIL_POLL_INTERVAL_MS);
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
  }, [shipsEnabled, globalShipTrailsEnabled, shipTrailWindowMin, shipTrailBucketSec]);
}
