import {
  type AcledEvent,
  type GdacsEvent,
  type GdeltEvent,
  parseAcledResponse,
  parseGdacsResponse,
  parseGdeltResponse,
} from './types';

/**
 * Fetch ACLED conflict events from the omniscope proxy.
 *
 * @param options.days - How many days back to request (default: 30)
 * @param options.limit - Maximum events to return (default: 2000)
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of validated AcledEvent records
 * @throws On network error or non-OK HTTP status
 */
export async function fetchAcledEvents(
  { days = 30, limit = 2000 }: { days?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<AcledEvent[]> {
  const params = new URLSearchParams({
    days: String(days),
    limit: String(limit),
  });

  const response = await fetch(`/api/events/acled?${params.toString()}`, { signal });
  if (!response.ok) {
    throw new Error(`/api/events/acled HTTP ${response.status}`);
  }

  const json: unknown = await response.json();
  const [events, error] = parseAcledResponse(json);

  if (error && events.length === 0) {
    throw new Error(`ACLED upstream error: ${error}`);
  }

  return events;
}

/**
 * Fetch GDACS disaster events from the omniscope proxy.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of validated GdacsEvent records
 * @throws On network error or non-OK HTTP status
 */
export async function fetchGdacsEvents(signal?: AbortSignal): Promise<GdacsEvent[]> {
  const response = await fetch('/api/events/gdacs', { signal });
  if (!response.ok) {
    throw new Error(`/api/events/gdacs HTTP ${response.status}`);
  }

  const json: unknown = await response.json();
  const [events, error] = parseGdacsResponse(json);

  if (error && events.length === 0) {
    throw new Error(`GDACS upstream error: ${error}`);
  }

  return events;
}

/**
 * Fetch GDELT geocoded news/conflict events from the omniscope proxy.
 *
 * Reads from our own Postgres store (the gdelt-events collector populates it on
 * a 7-minute timer); the browser never hits GDELT directly.
 *
 * @param options.days - How many days back to request (default/max: 7)
 * @param options.limit - Maximum events to return (default/max: 5000)
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of validated GdeltEvent records
 * @throws On network error or non-OK HTTP status
 */
export async function fetchGdeltEvents(
  { days = 7, limit = 5000 }: { days?: number; limit?: number } = {},
  signal?: AbortSignal,
): Promise<GdeltEvent[]> {
  const params = new URLSearchParams({
    days: String(days),
    limit: String(limit),
  });

  const response = await fetch(`/api/events/gdelt?${params.toString()}`, { signal });
  if (!response.ok) {
    throw new Error(`/api/events/gdelt HTTP ${response.status}`);
  }

  const json: unknown = await response.json();
  const [events, error] = parseGdeltResponse(json);

  if (error && events.length === 0) {
    throw new Error(`GDELT upstream error: ${error}`);
  }

  return events;
}
