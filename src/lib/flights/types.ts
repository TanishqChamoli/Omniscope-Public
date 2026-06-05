import { z } from 'zod';

/**
 * Normalized aircraft state used throughout Omniscope.
 * Values are stored in metric (SI) units internally:
 * - Altitude in meters
 * - Velocity in m/s
 * - Vertical rate in m/s
 *
 * The inspector display layer converts back to ft/knots for pilots.
 */
export interface Aircraft {
  icao24: string;
  callsign: string | null;
  registration: string | null;
  aircraftType: string | null;
  category: string | null;
  longitude: number;
  latitude: number;
  altitudeM: number | null;
  velocityMS: number | null;
  heading: number | null;
  verticalRateMS: number | null;
  squawk: string | null;
  onGround: boolean;
  isMilitary: boolean;
  isInteresting: boolean;
  lastContact: number;
  originCountry: string | null;
  /**
   * Track-coasting flag (store-managed, NOT from the feed).
   *
   * `true` when this aircraft was absent from the latest upstream snapshot but
   * is still being shown at its last-known kinematic state during the coasting
   * grace window (see `coalesceAircraftSnapshot`). Renderers dim coasting
   * aircraft so the operator can tell a track is extrapolated, not live.
   * Absent/`false` ⇒ the aircraft was present in the latest snapshot (live).
   */
  stale?: boolean;
}

/** Raw aircraft object from the airplanes.live /v2/* endpoints */
const rawAircraftSchema = z.object({
  hex: z.string(),
  flight: z.string().optional().nullable(),
  r: z.string().optional().nullable(),
  t: z.string().optional().nullable(),
  alt_baro: z.union([z.number(), z.literal('ground'), z.string()]).optional().nullable(),
  alt_geom: z.number().optional().nullable(),
  gs: z.number().optional().nullable(),
  track: z.number().optional().nullable(),
  baro_rate: z.number().optional().nullable(),
  lat: z.number().optional().nullable(),
  lon: z.number().optional().nullable(),
  squawk: z.string().optional().nullable(),
  category: z.string().optional().nullable(),
  dbFlags: z.number().optional().nullable(),
  seen: z.number().optional().nullable(),
  type: z.string().optional().nullable(),
}).passthrough();

export type RawAircraft = z.infer<typeof rawAircraftSchema>;

/** Zod schema for the full airplanes.live response */
export const airplanesLiveResponseSchema = z.object({
  ac: z.array(rawAircraftSchema).default([]),
  ctime: z.number().optional(),
  now: z.number().optional(),
  total: z.number().optional(),
}).passthrough();

export type AirplanesLiveResponse = z.infer<typeof airplanesLiveResponseSchema>;

const FT_TO_M = 0.3048;
const KNOTS_TO_MS = 0.514444;
const FPM_TO_MS = 0.00508;

/**
 * Convert a raw airplanes.live aircraft JSON object to our normalized Aircraft type.
 * Returns null if latitude or longitude is missing.
 */
export function normalizeAircraft(raw: RawAircraft, responseTimeS: number): Aircraft | null {
  const lat = raw.lat;
  const lon = raw.lon;

  if (lat == null || lon == null) return null;

  const altBaro = raw.alt_baro;
  const isOnGround = altBaro === 'ground';
  let altitudeM: number | null = null;

  if (typeof altBaro === 'number') {
    altitudeM = altBaro * FT_TO_M;
  } else if (raw.alt_geom != null) {
    altitudeM = raw.alt_geom * FT_TO_M;
  }

  if (!isOnGround && altitudeM !== null && altitudeM < 30) {
    // Very low altitude likely means on ground
  }

  const gs = raw.gs;
  const velocityMS = gs != null ? gs * KNOTS_TO_MS : null;

  const baroRate = raw.baro_rate;
  const verticalRateMS = baroRate != null ? baroRate * FPM_TO_MS : null;

  const dbFlags = raw.dbFlags ?? 0;

  const seen = raw.seen ?? 0;
  const lastContact = Math.floor(responseTimeS - seen);

  return {
    icao24: raw.hex.toLowerCase(),
    callsign: raw.flight?.trim() || null,
    registration: raw.r?.trim() || null,
    aircraftType: raw.t?.trim() || null,
    category: raw.category ?? null,
    longitude: lon,
    latitude: lat,
    altitudeM,
    velocityMS,
    heading: raw.track ?? null,
    verticalRateMS,
    squawk: raw.squawk ?? null,
    onGround: isOnGround,
    isMilitary: (dbFlags & 1) !== 0,
    isInteresting: (dbFlags & 2) !== 0,
    lastContact,
    originCountry: null,
  };
}

// ---------------------------------------------------------------------------
// Live flight trails (Phase 3)
// ---------------------------------------------------------------------------

/** A single position sample on an aircraft's recent trail. */
export interface TrailPoint {
  /** Snapshot time, Unix milliseconds. */
  ts: number;
  latitude: number;
  longitude: number;
}

/** One aircraft's recent trail: ICAO24 hex + category flags + oldest→newest points. */
export interface Trail {
  hex: string;
  /**
   * Aircraft flag bitfield from the flights dimension table.
   * Bit 0 (1) = military, bit 1 (2) = interesting, bit 2 (4) = PIA, bit 3 (8) = LADD.
   * Defaults to 0 when not supplied by the backend.
   */
  dbFlags: number;
  points: TrailPoint[];
}

const trailPointSchema = z.object({
  ts: z.number(),
  lat: z.number(),
  lon: z.number(),
});

const trailSchema = z.object({
  hex: z.string(),
  dbFlags: z.number().default(0),
  points: z.array(trailPointSchema).default([]),
});

/** Zod schema for the `/api/flights/trails` response. */
export const trailsResponseSchema = z.object({
  trails: z.array(trailSchema).default([]),
  total: z.number().optional(),
  queriedAt: z.number().optional(),
}).passthrough();

export type TrailsResponse = z.infer<typeof trailsResponseSchema>;

/**
 * Parse and reshape a `/api/flights/trails` response into the per-aircraft map
 * the store/renderer consume. Hex keys are lowercased to match {@link Aircraft.icao24}
 * (the backend already lowercases, this is defensive). Backend `{lat, lon}` are
 * widened to `{latitude, longitude}` for consistency with {@link Aircraft}.
 *
 * Points are returned in **ascending ts order (oldest→newest)** — the backend
 * emits one downsampled point per 30-minute bucket over a rolling window, sorted
 * oldest→newest so the frontend can draw a continuous polyline in time order.
 *
 * Each trail includes `dbFlags` from the flights dimension table so renderers
 * can classify an aircraft (military/interesting/normal) even when it is not
 * currently present in the live aircraft map.
 *
 * @param json - Raw JSON from the trails endpoint
 * @returns Map of lowercase hex → Trail (dbFlags + oldest→newest trail points)
 * @throws {z.ZodError} When the payload does not match {@link trailsResponseSchema}
 */
export function parseTrailsResponse(json: unknown): Map<string, Trail> {
  const parsed = trailsResponseSchema.parse(json);
  const map = new Map<string, Trail>();
  for (const trail of parsed.trails) {
    const hex = trail.hex.toLowerCase();
    const points = trail.points.map((p) => ({ ts: p.ts, latitude: p.lat, longitude: p.lon }));
    map.set(hex, { hex, dbFlags: trail.dbFlags, points });
  }
  return map;
}

// ---------------------------------------------------------------------------
// Per-aircraft selected trail (full history for one plane)
// ---------------------------------------------------------------------------

/**
 * A single position sample on a selected aircraft's history track.
 * Sourced from `/api/flights/history`, which returns points oldest→newest.
 */
export interface HistoryPoint {
  /** Snapshot time, Unix milliseconds. */
  ts: number;
  latitude: number;
  longitude: number;
}

// Only ts/lat/lon are needed for rendering; `.passthrough()` tolerates the
// backend's extra `alt`/`gs`/`track` fields without coupling to their types.
const historyPointSchema = z.object({
  ts: z.number(),
  lat: z.number(),
  lon: z.number(),
}).passthrough();

/** Zod schema for the `/api/flights/history` response. */
export const historyResponseSchema = z.object({
  hex: z.string(),
  points: z.array(historyPointSchema).default([]),
}).passthrough();

export type HistoryResponse = z.infer<typeof historyResponseSchema>;

/**
 * Parse and reshape a `/api/flights/history` response. Backend `{lat, lon}` are
 * widened to `{latitude, longitude}` (matching {@link Aircraft}); oldest→newest
 * ordering is preserved exactly as the backend emits it.
 *
 * @param json - Raw JSON from the history endpoint
 * @returns `{ hex: lowercased, points: oldest→newest }`
 * @throws {z.ZodError} When the payload does not match {@link historyResponseSchema}
 */
export function parseHistoryResponse(json: unknown): { hex: string; points: HistoryPoint[] } {
  const parsed = historyResponseSchema.parse(json);
  return {
    hex: parsed.hex.toLowerCase(),
    points: parsed.points.map((p) => ({ ts: p.ts, latitude: p.lat, longitude: p.lon })),
  };
}
