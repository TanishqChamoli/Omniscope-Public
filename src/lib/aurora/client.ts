import { type AuroraResponse, parseAuroraResponse } from './types';

/**
 * NOAA SWPC OVATION aurora nowcast — browser-direct, CORS-enabled, no auth.
 * A single ~2 MB JSON grid representing current auroral oval probabilities.
 *
 * @see https://www.swpc.noaa.gov/products/aurora-30-minute-forecast
 */
const AURORA_URL = 'https://services.swpc.noaa.gov/json/ovation_aurora_latest.json';

/**
 * Fetch the latest OVATION aurora nowcast and normalize it.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Filtered, normalized {@link AuroraResponse}
 * @throws On network error or structurally invalid response shape
 */
export async function fetchAurora(signal?: AbortSignal): Promise<AuroraResponse> {
  const response = await fetch(AURORA_URL, signal ? { signal } : undefined);

  if (!response.ok) {
    throw new Error(`OVATION aurora HTTP ${response.status} ${response.statusText}`);
  }

  const json: unknown = await response.json();
  return parseAuroraResponse(json);
}
