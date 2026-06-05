import { useEffect, useRef, useState } from 'react';
import { useShipsStore } from '@/store/useShipsStore';

/** Base URL for Omniscope's ships API (proxy/server.mjs). */
const SHIPS_API_BASE = '/api/ships';

/** Refresh cadence for the selected vessel's history while the inspector is open. */
const HISTORY_POLL_MS = 10_000;

/** Per-request timeout for a history fetch. */
const HISTORY_FETCH_TIMEOUT_MS = 8_000;

/** A single position sample from the ships history endpoint. */
export interface ShipHistoryPoint {
  /** Snapshot time, Unix milliseconds. */
  ts: number;
  lat: number;
  lon: number;
  sog: number | null;
  cog: number | null;
  heading: number | null;
}

/** The selected vessel's resolved history track. */
export interface SelectedShipTrail {
  /** The MMSI this track belongs to. */
  mmsi: string;
  /** Position samples, oldest→newest. */
  points: ShipHistoryPoint[];
}

/**
 * Build the `/api/ships/history` request URL for a single vessel.
 *
 * @param mmsi - MMSI of the vessel
 * @param minutes - Lookback window in minutes
 */
export function buildShipHistoryUrl(mmsi: string, minutes: number): string {
  return `${SHIPS_API_BASE}/history?mmsi=${encodeURIComponent(mmsi)}&minutes=${minutes}`;
}

/** Raw history response shape from the proxy. */
interface ShipHistoryResponse {
  mmsi: string;
  points: Array<{
    ts: number;
    lat: number;
    lon: number;
    sog: number | null;
    cog: number | null;
    heading: number | null;
  }>;
  total: number;
}

/**
 * Fetch one vessel's position history from `/api/ships/history`.
 *
 * @returns `{ mmsi, points: oldest→newest }`
 * @throws {Error} On a non-2xx HTTP status or malformed JSON
 */
export async function fetchShipHistory(
  mmsi: string,
  minutes: number,
  signal?: AbortSignal,
): Promise<SelectedShipTrail> {
  const url = buildShipHistoryUrl(mmsi, minutes);
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`ship history API error: ${response.status} ${response.statusText}`);
  }
  const json = (await response.json()) as ShipHistoryResponse;
  return {
    mmsi: json.mmsi,
    points: (json.points ?? []).map((p) => ({
      ts: p.ts,
      lat: p.lat,
      lon: p.lon,
      sog: p.sog ?? null,
      cog: p.cog ?? null,
      heading: p.heading ?? null,
    })),
  };
}

/**
 * Fetches the selected vessel's full position history from
 * `/api/ships/history` and keeps it refreshed while a vessel is selected and
 * the "Show trail" inspector toggle is on.
 *
 * Mirrors {@link import('@/components/flights/useSelectedTrail').useSelectedTrail}.
 *
 * - **Idle** when nothing is selected or the toggle is off — returns `null`.
 * - **Re-fetches immediately** when the selection or chosen length changes.
 * - **Refreshes** every {@link HISTORY_POLL_MS} while selected.
 * - **Overlap guard:** skips a tick if a request is still in flight.
 * - **Resilient:** failed fetches keep the last good track and retry next tick.
 * - **Backgrounded tabs:** skips fetching while `document` is hidden.
 *
 * @returns The selected vessel's history track (oldest→newest), or `null`.
 */
export function useSelectedShipTrail(): SelectedShipTrail | null {
  const selectedMmsi = useShipsStore((s) => s.selectedMmsi);
  const enabled = useShipsStore((s) => s.selectedShipTrailEnabled);
  const minutes = useShipsStore((s) => s.selectedShipTrailMinutes);

  const [trail, setTrail] = useState<SelectedShipTrail | null>(null);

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
    const clearTimer = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    const abortInFlight = () => {
      if (abortRef.current) {
        abortRef.current.abort('cleanup');
        abortRef.current = null;
      }
      inFlightRef.current = false;
    };

    if (!selectedMmsi || !enabled) {
      clearTimer();
      abortInFlight();
      setTrail(null);
      return;
    }

    // New selection/length: drop the previous vessel's track so it never lingers.
    setTrail((prev) => (prev && prev.mmsi === selectedMmsi ? prev : null));

    let active = true;
    const mmsi = selectedMmsi;

    const schedule = () => {
      clearTimer();
      if (!active || !mountedRef.current) return;
      timerRef.current = setTimeout(poll, HISTORY_POLL_MS);
    };

    async function poll() {
      if (!active || !mountedRef.current) return;
      if (inFlightRef.current) {
        schedule();
        return;
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        schedule();
        return;
      }

      inFlightRef.current = true;
      const controller = new AbortController();
      abortRef.current = controller;
      const timeoutId = setTimeout(() => controller.abort('timeout'), HISTORY_FETCH_TIMEOUT_MS);

      try {
        const result = await fetchShipHistory(mmsi, minutes, controller.signal);
        if (!active || !mountedRef.current) return;
        setTrail(result);
      } catch {
        // Transient error — keep last good track and retry on next tick.
      } finally {
        clearTimeout(timeoutId);
        inFlightRef.current = false;
        if (active && mountedRef.current) schedule();
      }
    }

    poll(); // immediate fetch on selection / length change

    return () => {
      active = false;
      clearTimer();
      abortInFlight();
    };
  }, [selectedMmsi, enabled, minutes]);

  return trail;
}
