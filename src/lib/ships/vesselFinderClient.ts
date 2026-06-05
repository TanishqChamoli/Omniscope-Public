/**
 * HTTP client for the on-demand VesselFinder VIEWPORT densification endpoint.
 *
 * Hits `GET /api/ships/vesselfinder/viewport?bbox=minLon,minLat,maxLon,maxLat&zoom=<n>`
 * — a server-side per-region-cached + rate-limited proxy that fetches
 * VesselFinder's unofficial binary map APIs at a higher zoom than the always-on
 * global snapshot, decodes them, merges (MP2 primary + SFL gap-fill), and
 * returns ships in the SAME wire shape as `/api/ships/global` (each tagged
 * `source: 'vesselfinder'`).
 *
 * Used to DENSIFY the in-view ship set when the camera is zoomed in: vessels not
 * present in the coarse global feed are merged into the unified ships map. When
 * zoomed out / whole-globe, this endpoint is NOT called — the global feed
 * (which already includes server-merged VesselFinder data) is sufficient.
 *
 * ⚠  UNOFFICIAL / EXPERIMENTAL upstream source — the endpoint never throws
 *    server-side (serves last-good region / empty on error); this client treats
 *    any failure as "add no extra vessels" so the global feed always still shows.
 */

import type { Ship } from './types';
import { parseShipsGlobalResponse } from './aisStream';
import { lonSpanDeg, isDegenerateBbox, type Bbox } from '@/lib/viewport/bbox';

/** AIS MMSI are 9-digit numeric strings; anything else is a VF SFL gap-fill. */
const REAL_MMSI_RE = /^\d{9}$/;

/**
 * Stable ~111 m position hash used to key VesselFinder SFL gap-fills (which
 * carry no real MMSI). MUST match the server-side `sflPositionKey` in
 * `proxy/db/vesselfinderCollector.mjs` exactly so a viewport SFL blip dedupes
 * against the SAME blip already present in the global feed instead of
 * double-rendering. The viewport endpoint emits SFL ships under counter-based
 * `vf_sfl_<n>` keys (which differ every fetch), so re-keying by position is the
 * only way to make them stable and de-duplicable.
 *
 * @param lat - Latitude in decimal degrees
 * @param lon - Longitude in decimal degrees
 * @returns Key of the form `vfsfl:<round(lat*1000)>:<round(lon*1000)>`
 */
export function sflPositionKey(lat: number, lon: number): string {
  return `vfsfl:${Math.round(lat * 1000)}:${Math.round(lon * 1000)}`;
}

/**
 * Re-key a viewport vessel for merge into the unified ships map.
 *
 * Real 9-digit MMSI vessels keep their MMSI (so they dedupe against the AIS /
 * global feed by MMSI). Everything else is an SFL position-only blip and is
 * re-keyed by {@link sflPositionKey} so it dedupes against the global feed's SFL
 * entries. Always carries the `source: 'vesselfinder'` tag.
 *
 * @param ship - A parsed viewport ship (global-feed wire shape)
 * @returns The same ship when it has a real MMSI, otherwise a position-keyed clone
 */
export function rekeyViewportShip(ship: Ship): Ship {
  const tagged: Ship = ship.source ? ship : { ...ship, source: 'vesselfinder' };
  if (REAL_MMSI_RE.test(tagged.mmsi)) return tagged;
  return { ...tagged, mmsi: sflPositionKey(tagged.lat, tagged.lon), source: 'vesselfinder' };
}

/**
 * Parse the `/api/ships/vesselfinder/viewport` response into a `Ship[]`.
 *
 * The viewport endpoint emits the exact same vessel wire shape as
 * `/api/ships/global`, so this reuses {@link parseShipsGlobalResponse} for the
 * field-by-field validation and then re-keys SFL blips by position so they
 * dedupe against the global feed. Returns `[]` on any shape mismatch — non-fatal.
 *
 * @param data - Raw parsed JSON from the viewport endpoint (unknown shape)
 * @returns Normalized, re-keyed ships ready for `useShipsStore.mergeViewportShips`
 */
export function parseViewportShips(data: unknown): Ship[] {
  const ships = parseShipsGlobalResponse(data);
  for (let i = 0; i < ships.length; i++) {
    ships[i] = rekeyViewportShip(ships[i]!);
  }
  return ships;
}

/**
 * Derive a slippy-map-style zoom hint from a bbox's angular span, mirroring the
 * server's `deriveZoomFromBbox` (`z ≈ log2(360 / lonSpan)`, the smaller per-axis
 * value wins so the whole box fits). The server clamps this to its polite
 * viewport range, so the client only needs a sensible non-negative integer.
 * Longitude spans wrap correctly across the antimeridian via {@link lonSpanDeg}.
 *
 * @param bbox - Viewport bounding box (degrees)
 * @returns A non-negative integer zoom hint
 */
export function deriveViewportZoom(bbox: Bbox): number {
  const lonSpan = Math.max(lonSpanDeg(bbox), 1e-6);
  const latSpan = Math.max(bbox.maxLat - bbox.minLat, 1e-6);
  const zoomLon = Math.log2(360 / lonSpan);
  const zoomLat = Math.log2(180 / latSpan);
  const z = Math.floor(Math.min(zoomLon, zoomLat));
  return Number.isFinite(z) ? Math.max(0, z) : 0;
}

/**
 * Gate predicate: should the on-demand viewport densification fire for this
 * viewport? Only when the camera is ZOOMED IN (not whole-globe) AND a genuine,
 * usable in-view bbox is known. When whole-globe / unresolved / degenerate, the
 * global feed alone is used and this endpoint is NOT called.
 *
 * @param wholeGlobe - `useViewportStore` whole-globe flag
 * @param fetchBbox  - Margin-expanded in-view bbox (or `null` when unresolved)
 * @returns `true` when a viewport densification fetch is warranted
 */
export function shouldFetchViewport(
  wholeGlobe: boolean,
  fetchBbox: Bbox | null | undefined,
): fetchBbox is Bbox {
  return !wholeGlobe && !isDegenerateBbox(fetchBbox);
}

/**
 * Build the `bbox` query value in the endpoint's required order:
 * `minLon,minLat,maxLon,maxLat` (note: NOT the {@link Bbox} field order).
 *
 * @param bbox - Viewport bounding box (degrees)
 * @returns Comma-joined bbox string for the `bbox` query param
 */
export function bboxToViewportParam(bbox: Bbox): string {
  return `${bbox.minLon},${bbox.minLat},${bbox.maxLon},${bbox.maxLat}`;
}

/**
 * Fetch denser VesselFinder vessels for `bbox` from the on-demand viewport
 * endpoint.
 *
 * The proxy caches per-region + rate-limits upstream and never throws
 * server-side; this client rejects only on a network failure or non-OK HTTP
 * status so the caller can treat it as "add no extra vessels".
 *
 * @param bbox - Viewport bounding box (degrees) to densify
 * @param zoom - Zoom hint (server clamps to its polite range)
 * @param signal - Optional AbortSignal to cancel the in-flight request
 * @returns Promise resolving to re-keyed, source-tagged ships
 * @throws {Error} On network failure or non-OK HTTP status
 */
export async function fetchVesselFinderViewport(
  bbox: Bbox,
  zoom: number,
  signal?: AbortSignal,
): Promise<Ship[]> {
  const params = new URLSearchParams();
  params.set('bbox', bboxToViewportParam(bbox));
  if (Number.isFinite(zoom)) params.set('zoom', String(Math.trunc(zoom)));
  const url = `/api/ships/vesselfinder/viewport?${params.toString()}`;
  const resp = await fetch(url, signal ? { signal } : undefined);
  if (!resp.ok) throw new Error(`/api/ships/vesselfinder/viewport HTTP ${resp.status}`);
  const data: unknown = await resp.json();
  return parseViewportShips(data);
}
