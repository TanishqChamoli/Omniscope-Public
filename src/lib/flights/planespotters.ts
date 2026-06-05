import { z } from 'zod';

/**
 * Planespotters public, keyless photo API.
 *
 * Endpoint: `GET https://api.planespotters.net/pub/photos/hex/{icao24}`
 *
 * **Client-side use is supported.** Verified behaviour (May 2026):
 * - Responses send `Access-Control-Allow-Origin: *`, so browser `fetch` is not
 *   blocked by CORS.
 * - The API rejects "server-style" requests (generic library User-Agents) with
 *   HTTP 403, but accepts genuine browser requests — which carry `Origin`,
 *   `Referer` and `Sec-Fetch-*` headers the browser attaches automatically and
 *   a script cannot forge. We therefore send **no** custom headers (the
 *   `User-Agent` header is forbidden for `fetch` anyway) and let the browser's
 *   own headers satisfy the gate.
 * - A hex with no photo returns `200 {"photos":[]}`; unknown/blocked requests
 *   return non-2xx. Either way we degrade gracefully to "no photo".
 *
 * @see https://www.planespotters.net/photo/api
 */
const PLANESPOTTERS_PHOTOS_BASE = 'https://api.planespotters.net/pub/photos';

const photoSchema = z
  .object({
    id: z.string().optional(),
    thumbnail: z.object({ src: z.string() }).passthrough().optional(),
    thumbnail_large: z.object({ src: z.string() }).passthrough().optional(),
    link: z.string().optional(),
    photographer: z.string().optional(),
  })
  .passthrough();

const photosResponseSchema = z
  .object({
    photos: z.array(photoSchema).default([]),
  })
  .passthrough();

/** A single aircraft photo resolved for display in the inspector. */
export interface AircraftPhoto {
  /** Larger thumbnail URL (~419×280) for display. */
  thumbnailUrl: string;
  /** Canonical Planespotters page for the photo (attribution + full size). */
  link: string;
  /** Photographer credit (empty string if the API omitted it). */
  photographer: string;
}

/**
 * Fetch the latest Planespotters photo for an aircraft by ICAO24 hex.
 *
 * Fully resilient: any failure mode — CORS/network error, abort, non-2xx,
 * malformed JSON, or simply no photo on file — resolves to `null` so callers
 * can hide the photo block without special-casing errors.
 *
 * @param icao24 - ICAO24 hex (case-insensitive; lowercased before the request).
 * @param signal - Optional AbortSignal for cancellation on unmount/reselect.
 * @returns The newest usable {@link AircraftPhoto}, or `null` if none.
 */
export async function fetchAircraftPhoto(
  icao24: string,
  signal?: AbortSignal,
): Promise<AircraftPhoto | null> {
  const hex = icao24.trim().toLowerCase();
  if (!hex) return null;

  const url = `${PLANESPOTTERS_PHOTOS_BASE}/hex/${encodeURIComponent(hex)}`;

  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch {
    return null; // network / CORS / abort
  }
  if (!response.ok) return null;

  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return null;
  }

  const parsed = photosResponseSchema.safeParse(json);
  if (!parsed.success) return null;

  const photo = parsed.data.photos.find((p) => p.thumbnail_large?.src ?? p.thumbnail?.src);
  if (!photo) return null;

  const src = photo.thumbnail_large?.src ?? photo.thumbnail?.src;
  if (!src) return null;

  return {
    thumbnailUrl: src,
    link: photo.link ?? `https://www.planespotters.net/hex/${hex.toUpperCase()}`,
    photographer: photo.photographer ?? '',
  };
}
