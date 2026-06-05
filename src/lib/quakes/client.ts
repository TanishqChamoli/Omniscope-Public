import { type Earthquake, usgsResponseSchema, normalizeFeature } from './types';

const USGS_BASE = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary';
const USGS_QUERY_BASE = 'https://earthquake.usgs.gov/fdsnws/event/1/query';

const WINDOW_ENDPOINTS = {
  hour: `${USGS_BASE}/all_hour.geojson`,
  day: `${USGS_BASE}/all_day.geojson`,
} as const satisfies Record<'hour' | 'day', string>;

/**
 * Fetch earthquake data from the USGS Earthquake Hazards Program API.
 *
 * @param window - Time window: 'hour' (last 60 min) or 'day' (last 24h)
 * @param signal - Optional AbortSignal for cancellation
 * @returns Validated and normalized list of earthquakes
 * @throws On network error or invalid response shape
 */
export async function fetchQuakes(
  window: 'hour' | 'day' = 'day',
  signal?: AbortSignal,
): Promise<Earthquake[]> {
  const url = WINDOW_ENDPOINTS[window];
  const response = await fetch(url, { signal });

  if (!response.ok) {
    throw new Error(`USGS API error: ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  const parsed = usgsResponseSchema.parse(json);

  return parsed.features.map(normalizeFeature);
}

/**
 * Fetch earthquake data from USGS for an arbitrary time window.
 *
 * Uses the USGS FDSN Event Web Service (CORS-open, no proxy needed) to query
 * earthquakes between `startMs` and `endMs`.  Intended for playback mode
 * where a specific historical day is needed instead of the rolling live feed.
 *
 * @param startMs - Start of the window (epoch ms, inclusive)
 * @param endMs   - End of the window (epoch ms, exclusive)
 * @param signal  - Optional AbortSignal for cancellation
 * @returns Validated and normalized list of earthquakes in the window
 * @throws On network error or invalid response shape
 */
export async function fetchQuakesForWindow(
  startMs: number,
  endMs: number,
  signal?: AbortSignal,
): Promise<Earthquake[]> {
  const params = new URLSearchParams({
    format: 'geojson',
    starttime: new Date(startMs).toISOString(),
    endtime: new Date(endMs).toISOString(),
  });
  const url = `${USGS_QUERY_BASE}?${params.toString()}`;
  const response = await fetch(url, { signal });

  if (!response.ok) {
    throw new Error(`USGS API error: ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  const parsed = usgsResponseSchema.parse(json);

  return parsed.features.map(normalizeFeature);
}
