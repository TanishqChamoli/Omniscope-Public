import { type EonetEvent, parseEonetResponse } from './types';

const EONET_URL = 'https://eonet.gsfc.nasa.gov/api/v3/events';

// `status=open` alone accumulates thousands of never-formally-closed historical
// events. Constrain to the last 30 days so the active set stays relevant
// (~100 events) and performant, while still capturing full storm tracks
// (storms last well under 30 days) and recent wildfire/volcano activity.
const EONET_DAYS = 30;

/**
 * Fetch active natural-event data from the NASA EONET v3 API.
 *
 * EONET is CORS-open and requires no authentication, so this runs
 * browser-direct (no proxy). We request `status=open` constrained to the last
 * {@link EONET_DAYS} days to retrieve only recent, ongoing events.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Validated and normalized list of natural events
 * @throws On network error or invalid response shape
 */
export async function fetchEonetEvents(signal?: AbortSignal): Promise<EonetEvent[]> {
  const url = `${EONET_URL}?status=open&days=${EONET_DAYS}`;
  const response = await fetch(url, { signal });

  if (!response.ok) {
    throw new Error(`EONET API error: ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  return parseEonetResponse(json);
}
