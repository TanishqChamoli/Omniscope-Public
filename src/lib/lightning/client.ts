import { type LightningResponse, parseLightningResponse } from './types';

/**
 * Base path for Omniscope's lightning API (served by proxy/server.mjs as a pure
 * read of the in-memory ring buffer the Blitzortung relay keeps warm from one
 * shared upstream WebSocket). Relative path routes through the Vite dev proxy
 * (dev) or nginx (prod) to the Node backend — the frontend never connects to
 * Blitzortung directly (one shared server-side relay fans out to all clients).
 */
const LIGHTNING_API_URL = '/api/lightning/recent';

/**
 * Fetch recent lightning strikes from Omniscope's lightning API.
 *
 * Pass `since` (the previous response's max strike `ts`) to receive only strikes
 * strictly newer than it; pass `null` (the first poll) to receive the whole
 * retention window. The endpoint is a pure ring-buffer read — cheap and safe to
 * poll frequently — and is fail-safe upstream (returns an empty `strikes` array
 * before the first strike or while the relay reconnects).
 *
 * @param since - Epoch ms lower bound (exclusive), or null for the whole window.
 * @param signal - Optional AbortSignal for cancellation.
 * @returns The server clock (`now`) plus the validated, normalized strikes.
 * @throws On network error or structurally invalid response shape.
 */
export async function fetchRecentStrikes(
  since: number | null,
  signal?: AbortSignal,
): Promise<LightningResponse> {
  const url =
    since != null && Number.isFinite(since)
      ? `${LIGHTNING_API_URL}?since=${encodeURIComponent(String(since))}`
      : LIGHTNING_API_URL;

  const response = await fetch(url, signal ? { signal } : undefined);

  if (!response.ok) {
    throw new Error(`/api/lightning/recent HTTP ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  return parseLightningResponse(json);
}
