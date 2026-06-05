import { type NwsAlert, parseNwsResponse } from './types';

const NWS_URL = 'https://api.weather.gov/alerts/active';

/**
 * Fetch active US severe-weather alerts from the NOAA / National Weather
 * Service API.
 *
 * The NWS API is CORS-open and requires no authentication. It expects an
 * `Accept: application/geo+json` header; the browser sets `User-Agent`
 * automatically. The `limit` query param is NOT supported (returns HTTP 400),
 * so we fetch the full active set.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Validated and normalized list of active alerts
 * @throws On network error or invalid response shape
 */
export async function fetchNwsAlerts(signal?: AbortSignal): Promise<NwsAlert[]> {
  const response = await fetch(NWS_URL, {
    signal,
    headers: { Accept: 'application/geo+json' },
  });

  if (!response.ok) {
    throw new Error(`NWS API error: ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  return parseNwsResponse(json);
}
