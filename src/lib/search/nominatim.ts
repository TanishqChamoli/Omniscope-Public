/**
 * OpenStreetMap Nominatim geocoder client for the "Places" search group.
 *
 * Free, no API key required. We keep usage polite (per the Nominatim usage
 * policy) by: caller-side debouncing, a minimum query length
 * ({@link MIN_PLACE_QUERY_LENGTH}), a small result `limit`, and a descriptive
 * `User-Agent`. The {@link normalizeNominatim} response mapper is pure so it can
 * be unit-tested against a fixture without any network access; {@link searchPlaces}
 * is fail-safe and resolves to `[]` on any HTTP / parse / abort error so a
 * geocoder hiccup never breaks the (instant, local) entity search.
 */
import type { PlaceResult } from './types';

const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search';

/**
 * Descriptive User-Agent identifying this app, per Nominatim's usage policy.
 * Browsers treat `User-Agent` as a forbidden header and silently drop it (the
 * automatic `Referer` then identifies the app instead); in Node / test
 * environments it is sent, so setting it is correct and harmless everywhere.
 */
const USER_AGENT = 'Omniscope/0.1 (globe situational-awareness app)';

/** Minimum query length before a Nominatim request is issued. */
export const MIN_PLACE_QUERY_LENGTH = 3;

/** Default maximum number of place results requested. */
export const DEFAULT_PLACE_LIMIT = 5;

/**
 * The subset of a raw Nominatim search-result object that we consume.
 * Everything is optional because the endpoint is external and untrusted —
 * {@link normalizeNominatim} validates each field before use.
 */
export interface NominatimRawResult {
  place_id?: number | string;
  display_name?: string;
  name?: string;
  lat?: string | number;
  lon?: string | number;
  /** `[south, north, west, east]` as strings, per Nominatim. */
  boundingbox?: [string, string, string, string] | string[];
}

/** Parse a value to a finite number, or `null` if it isn't one. */
function finiteNum(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * Normalize a raw Nominatim JSON response into clean {@link PlaceResult}s.
 *
 * Pure and defensive: accepts `unknown`, ignores non-array input, and skips any
 * row missing a valid in-range lat/lon or a display label. The bounding box is
 * carried through only when all four edges parse to finite numbers.
 *
 * @param raw The parsed JSON body returned by the Nominatim search endpoint.
 * @returns Valid place results in input order (invalid rows dropped).
 */
export function normalizeNominatim(raw: unknown): PlaceResult[] {
  if (!Array.isArray(raw)) return [];

  const out: PlaceResult[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as NominatimRawResult;

    const lat = finiteNum(r.lat);
    const lon = finiteNum(r.lon);
    if (lat === null || lon === null) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;

    const label = (r.display_name ?? r.name ?? '').trim();
    if (!label) continue;

    let bbox: [number, number, number, number] | undefined;
    const bb = r.boundingbox;
    if (Array.isArray(bb) && bb.length === 4) {
      const south = finiteNum(bb[0]);
      const north = finiteNum(bb[1]);
      const west = finiteNum(bb[2]);
      const east = finiteNum(bb[3]);
      if (south !== null && north !== null && west !== null && east !== null) {
        bbox = [south, north, west, east];
      }
    }

    out.push({
      kind: 'place',
      id: String(r.place_id ?? `${lat},${lon}`),
      label,
      lat,
      lon,
      bbox,
    });
  }
  return out;
}

/**
 * Geocode a free-text query into place results via Nominatim.
 *
 * Fail-safe by design: returns `[]` for queries shorter than
 * {@link MIN_PLACE_QUERY_LENGTH} and for any network / non-OK / parse / abort
 * error, so the caller can treat "no places" uniformly. Callers MUST debounce
 * and pass an `AbortSignal` to stay within the usage policy and cancel
 * superseded requests.
 *
 * @param query  Free-text place query.
 * @param signal Optional abort signal (cancels superseded debounced requests).
 * @param limit  Maximum results to request (default {@link DEFAULT_PLACE_LIMIT}).
 * @returns Normalized place results, or `[]` on short query / any error.
 */
export async function searchPlaces(
  query: string,
  signal?: AbortSignal,
  limit: number = DEFAULT_PLACE_LIMIT,
): Promise<PlaceResult[]> {
  const q = query.trim();
  if (q.length < MIN_PLACE_QUERY_LENGTH) return [];

  try {
    const url =
      `${NOMINATIM_URL}?format=json&addressdetails=0` +
      `&limit=${encodeURIComponent(String(limit))}&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, {
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
      },
    });
    if (!res.ok) return [];
    const data: unknown = await res.json();
    return normalizeNominatim(data);
  } catch {
    // Network failure, abort, or malformed JSON — places are best-effort.
    return [];
  }
}
