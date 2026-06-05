import { type Storm, parseCyclonesResponse } from './types';

/**
 * Base path for Omniscope's cyclones API (served by proxy/server.mjs from an
 * in-memory cache it refreshes from NOAA NHC's `CurrentStorms.json` every
 * ~15 min, with best-effort forecast cone + track enrichment). Relative path
 * routes through the Vite dev proxy (dev) or nginx (prod) to the Node backend —
 * the frontend never calls NHC directly (one shared server-side cache fans out
 * to all clients and parses the heavy KMZ GIS files once).
 */
const CYCLONES_API_URL = '/api/cyclones';

/**
 * Fetch active tropical cyclones from Omniscope's cyclones API.
 *
 * The endpoint is a pure read of the server-side cache, so this is cheap and
 * safe to poll. Returns the normalized {@link Storm} list; an empty list is the
 * normal off-season / no-active-storm state (and before the backend's first
 * successful upstream fetch), not an error.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Validated, normalized list of storms (possibly empty)
 * @throws On network error or structurally invalid response shape
 */
export async function fetchCyclones(signal?: AbortSignal): Promise<Storm[]> {
  const response = await fetch(CYCLONES_API_URL, signal ? { signal } : undefined);

  if (!response.ok) {
    throw new Error(`/api/cyclones HTTP ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  return parseCyclonesResponse(json);
}
