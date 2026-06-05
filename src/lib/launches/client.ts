import { type Launch, parseLaunchesResponse } from './types';

/**
 * Base path for Omniscope's launches API (served by proxy/server.mjs from an
 * in-memory cache it refreshes from The Space Devs LL2 feed every ~15 min).
 * Relative path routes through the Vite dev proxy (dev) or nginx (prod) to the
 * Node backend — the frontend never calls LL2 directly (it is rate-limited to
 * ~15 req/hr, so a single shared server-side cache fans out to all clients).
 */
const LAUNCHES_API_URL = '/api/launches';

/**
 * Fetch upcoming + recent space launches from Omniscope's launches API.
 *
 * The endpoint is a pure read of the server-side cache, so this is cheap and
 * safe to poll. Returns the normalized {@link Launch} list (upcoming-first);
 * before the backend's first successful upstream fetch it returns an empty
 * list.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Validated, normalized list of launches
 * @throws On network error or structurally invalid response shape
 */
export async function fetchLaunches(signal?: AbortSignal): Promise<Launch[]> {
  const response = await fetch(LAUNCHES_API_URL, signal ? { signal } : undefined);

  if (!response.ok) {
    throw new Error(`/api/launches HTTP ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  return parseLaunchesResponse(json);
}
