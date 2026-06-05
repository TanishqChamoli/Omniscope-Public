import { type Wildfire, parseFirmsCsv } from './types';
import { cleanEnv, hasEnv } from '@/lib/env';

const FIRMS_BASE = 'https://firms.modaps.eosdis.nasa.gov/api/area/csv';
const MAX_FIRES = 5000;

/**
 * Build the FIRMS API URL for worldwide MODIS NRT data (last 2 days).
 *
 * DAY_RANGE=2 (today+yesterday) avoids empty responses during the FIRMS NRT
 * ~24h publishing lag, when today-only (DAY_RANGE=1) data isn't published yet.
 */
function buildFirmsUrl(apiKey: string): string {
  return `${FIRMS_BASE}/${apiKey}/MODIS_NRT/world/2`;
}

/**
 * Build the FIRMS API URL for a specific UTC calendar date (dayRange=1 = exactly that date).
 */
function buildFirmsUrlForDate(apiKey: string, dateStr: string): string {
  return `${FIRMS_BASE}/${apiKey}/MODIS_NRT/world/1/${dateStr}`;
}

/**
 * Check if the FIRMS API key is configured.
 *
 * Evaluated at call time (not module load) so it always reflects the current
 * bundle's view of env vars. The raw value is trimmed and stripped of
 * surrounding quotes before the presence check.
 */
export function hasFirmsApiKey(): boolean {
  return hasEnv(import.meta.env.VITE_FIRMS_API_KEY);
}

/**
 * Fetch active wildfire hotspot data from NASA FIRMS.
 *
 * @param signal - Optional AbortSignal for request cancellation
 * @returns Validated array of Wildfire records (top 5000 by FRP)
 * @throws If no API key is set, network error, or API returns error status
 */
export async function fetchWildfires(signal?: AbortSignal): Promise<Wildfire[]> {
  const apiKey = cleanEnv(import.meta.env.VITE_FIRMS_API_KEY);

  if (!apiKey) {
    throw new Error(
      'VITE_FIRMS_API_KEY not set. Get a free key at https://firms.modaps.eosdis.nasa.gov/api/map_key/',
    );
  }

  const url = buildFirmsUrl(apiKey);
  const response = await fetch(url, { signal });

  if (!response.ok) {
    throw new Error(`FIRMS API error: ${response.status} ${response.statusText}`);
  }

  const csvText = await response.text();
  return parseFirmsCsv(csvText, MAX_FIRES);
}

/**
 * Fetch wildfire hotspot data from NASA FIRMS for a specific UTC calendar day.
 *
 * Uses dayRange=1 to query exactly the given date rather than a rolling window.
 * Goes direct to FIRMS (same transport as {@link fetchWildfires} — no proxy needed).
 * Intended for playback mode where a historical day is needed.
 *
 * @param dateStr - UTC calendar date in YYYY-MM-DD format (e.g. "2026-05-29")
 * @param signal  - Optional AbortSignal for request cancellation
 * @returns Validated array of Wildfire records (top 5000 by FRP)
 * @throws If no API key is set, network error, or API returns error status
 */
export async function fetchWildfiresForDate(dateStr: string, signal?: AbortSignal): Promise<Wildfire[]> {
  const apiKey = cleanEnv(import.meta.env.VITE_FIRMS_API_KEY);

  if (!apiKey) {
    throw new Error(
      'VITE_FIRMS_API_KEY not set. Get a free key at https://firms.modaps.eosdis.nasa.gov/api/map_key/',
    );
  }

  const url = buildFirmsUrlForDate(apiKey, dateStr);
  const response = await fetch(url, { signal });

  if (!response.ok) {
    throw new Error(`FIRMS API error: ${response.status} ${response.statusText}`);
  }

  const csvText = await response.text();
  return parseFirmsCsv(csvText, MAX_FIRES);
}
