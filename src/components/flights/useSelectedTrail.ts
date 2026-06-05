import { useEffect, useRef, useState } from 'react';
import { useFlightsStore } from '@/store/useFlightsStore';
import { parseHistoryResponse, type HistoryPoint } from '@/lib/flights/types';

/**
 * Base URL for Omniscope's flight API (served by proxy/server.mjs from Postgres).
 * Mirrors {@link import('@/lib/flights/client')} so history requests route
 * through the same Vite dev proxy / nginx hop as the rest of `/api/flights/*`.
 */
const FLIGHTS_API_BASE = import.meta.env.VITE_FLIGHTS_API_BASE ?? '/api/flights';

/** Refresh cadence for the selected plane's history while the inspector is open. */
const HISTORY_POLL_MS = 10_000;

/** Per-request timeout for a history fetch. */
const HISTORY_FETCH_TIMEOUT_MS = 8_000;

/** The selected aircraft's resolved history track. */
export interface SelectedTrail {
  /** Lowercase ICAO24 hex this track belongs to. */
  hex: string;
  /** Position samples, oldest→newest. */
  points: HistoryPoint[];
}

/**
 * Build the `/api/flights/history` request URL for a single aircraft.
 *
 * @param base - API base (e.g. `/api/flights`)
 * @param hex - ICAO24 hex (case-insensitive; the backend lowercases)
 * @param minutes - Lookback window in minutes
 */
export function buildHistoryUrl(base: string, hex: string, minutes: number): string {
  return `${base}/history?hex=${encodeURIComponent(hex)}&minutes=${minutes}`;
}

export interface FetchHistoryOptions {
  /** ICAO24 hex of the aircraft to fetch history for. */
  hex: string;
  /** Lookback window in minutes. */
  minutes: number;
  /** Abort signal for cancellation. */
  signal?: AbortSignal;
  /** Override the API base (tests point this at a live backend). */
  base?: string;
}

/**
 * Fetch and reshape one aircraft's position history from the flight API.
 *
 * @returns `{ hex: lowercased, points: oldest→newest }`
 * @throws {Error} On a non-2xx HTTP status
 * @throws {import('zod').ZodError} When the response shape is invalid
 */
export async function fetchHistory(opts: FetchHistoryOptions): Promise<SelectedTrail> {
  const url = buildHistoryUrl(opts.base ?? FLIGHTS_API_BASE, opts.hex, opts.minutes);
  const response = await fetch(url, { signal: opts.signal });
  if (!response.ok) {
    throw new Error(`history API error: ${response.status} ${response.statusText}`);
  }
  const json: unknown = await response.json();
  return parseHistoryResponse(json);
}

/**
 * Fetches the selected aircraft's full position history from
 * `/api/flights/history` and keeps it refreshed while a plane is selected and
 * the "Show trail" inspector toggle is on.
 *
 * Behaviour:
 * - **Idle** when nothing is selected or the toggle is off — returns `null` and
 *   fires no requests.
 * - **Re-fetches immediately** when the selection or chosen length changes (the
 *   effect re-runs on those store values), clearing the previous plane's track
 *   first so a stale trail never renders for the new selection.
 * - **Refreshes** every {@link HISTORY_POLL_MS} while selected.
 * - **Overlap guard:** a tick that fires while a request is still in flight is
 *   skipped (no parallel requests).
 * - **Timeout:** every request is aborted after {@link HISTORY_FETCH_TIMEOUT_MS}.
 * - **Resilient:** a failed/timed-out fetch keeps the last good track and retries
 *   on the next tick rather than clearing the overlay.
 * - **Backgrounded tabs:** skips fetching while `document` is hidden.
 *
 * @returns The selected aircraft's history track (oldest→newest), or `null`.
 */
export function useSelectedTrail(): SelectedTrail | null {
  const selectedIcao24 = useFlightsStore((s) => s.selectedIcao24);
  const enabled = useFlightsStore((s) => s.selectedTrailEnabled);
  const minutes = useFlightsStore((s) => s.selectedTrailMinutes);

  const [trail, setTrail] = useState<SelectedTrail | null>(null);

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

    if (!selectedIcao24 || !enabled) {
      clearTimer();
      abortInFlight();
      setTrail(null);
      return;
    }

    // New selection/length: drop the previous plane's track so it never lingers.
    setTrail((prev) => (prev && prev.hex === selectedIcao24 ? prev : null));

    let active = true;
    const hex = selectedIcao24;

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
        const result = await fetchHistory({ hex, minutes, signal: controller.signal });
        if (!active || !mountedRef.current) return;
        setTrail(result);
      } catch {
        // Transient (timeout / network / 5xx) — keep the last good track and
        // try again on the next tick.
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
  }, [selectedIcao24, enabled, minutes]);

  return trail;
}
