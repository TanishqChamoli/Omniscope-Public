import {
  type Aircraft,
  type AirplanesLiveResponse,
  normalizeAircraft,
  airplanesLiveResponseSchema,
} from './types';

/**
 * Base URL for Omniscope's own flight API (served by proxy/server.mjs from
 * Postgres). Defaults to the relative `/api/flights` path, which routes through
 * the Vite dev proxy (dev) or nginx (prod) to the Node backend. The backend now
 * owns all flight data — the frontend never calls adsb.lol/airplanes.live directly.
 */
const FLIGHTS_API_BASE = import.meta.env.VITE_FLIGHTS_API_BASE ?? '/api/flights';

/**
 * Thrown when the flight API returns a non-2xx response.
 */
export class AirplanesFetchError extends Error {
  override readonly name = 'AirplanesFetchError';
  readonly status: number;

  constructor(status: number, statusText: string) {
    super(`flights API error: ${status} ${statusText}`);
    this.status = status;
  }
}

export interface FetchAircraftOptions {
  /**
   * Endpoint variant to request. Defaults to 'point'.
   * - 'point': aircraft within radius of center (viewport query)
   * - 'mil': military aircraft worldwide
   */
  endpoint?: 'point' | 'mil';

  /**
   * Center point for 'point' queries. Defaults to 0,0.
   * Used to fetch aircraft within the current globe viewport.
   */
  center?: { lat: number; lon: number };

  /**
   * Radius in nautical miles for 'point' queries.
   */
  radiusNm?: number;

  /**
   * AbortSignal for cancelling in-flight requests.
   */
  signal?: AbortSignal;
}

export interface FetchAircraftResult {
  time: number;
  aircraft: Aircraft[];
}

/**
 * Fetch current aircraft positions from Omniscope's flight API.
 *
 * Routes to `/api/flights/military` for military-only data or
 * `/api/flights/viewport?lat=&lon=&radius_nm=` for viewport queries. Both
 * return the airplanes.live `/v2` response shape, so {@link parseAircraftResponse}
 * handles them identically.
 *
 * @param opts.endpoint - API endpoint variant (default: 'point')
 * @param opts.center - Center coordinates for point queries
 * @param opts.radiusNm - Radius in nautical miles
 * @param opts.signal - AbortSignal for cancellation
 * @returns Normalized aircraft list (entries with null positions are filtered out)
 * @throws {AirplanesFetchError} On HTTP errors
 */
export async function fetchAircraftStates(
  opts?: FetchAircraftOptions
): Promise<FetchAircraftResult> {
  const endpoint = opts?.endpoint ?? 'point';

  let url: string;
  if (endpoint === 'mil') {
    url = `${FLIGHTS_API_BASE}/military`;
  } else {
    const lat = opts?.center?.lat ?? 0;
    const lon = opts?.center?.lon ?? 0;
    const radius = opts?.radiusNm ?? 250;
    url = `${FLIGHTS_API_BASE}/viewport?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&radius_nm=${radius}`;
  }

  const response = await fetch(url, { signal: opts?.signal });

  if (!response.ok) {
    throw new AirplanesFetchError(response.status, response.statusText);
  }

  const json: unknown = await response.json();
  return parseAircraftResponse(json);
}

/**
 * Fetch every aircraft worldwide in a single request from Omniscope's flight API.
 *
 * Powers Omniscope's GLOBAL flight mode. Hits `/api/flights/global`, which the
 * Node backend serves from Postgres (the latest snapshot per aircraft within the
 * last 60s). The collector continuously ingests adsb.lol (~7-8k aircraft), so the
 * response shares airplanes.live's schema and the same {@link normalizeAircraft}
 * applies.
 *
 * @param opts.signal - AbortSignal for cancellation
 * @returns Normalized aircraft list (entries with null positions are filtered out)
 * @throws {AirplanesFetchError} On HTTP errors
 */
export async function fetchGlobalFlights(
  opts: { signal?: AbortSignal } = {}
): Promise<FetchAircraftResult> {
  const url = `${FLIGHTS_API_BASE}/global`;

  const response = await fetch(url, { signal: opts.signal });

  if (!response.ok) {
    throw new AirplanesFetchError(response.status, response.statusText);
  }

  const json: unknown = await response.json();
  return parseAircraftResponse(json);
}

/**
 * Parse and normalize an airplanes.live-schema response. Shared by all flight
 * API endpoints, which emit the same `/v2` shape regardless of the underlying
 * data source.
 */
function parseAircraftResponse(json: unknown): FetchAircraftResult {
  const parsed: AirplanesLiveResponse = airplanesLiveResponseSchema.parse(json);

  const responseTimeS = parsed.now
    ? parsed.now / 1000
    : parsed.ctime
      ? parsed.ctime / 1000
      : Date.now() / 1000;

  const aircraft: Aircraft[] = [];
  for (const raw of parsed.ac) {
    const normalized = normalizeAircraft(raw, responseTimeS);
    if (normalized) {
      aircraft.push(normalized);
    }
  }

  return { time: Math.floor(responseTimeS), aircraft };
}
