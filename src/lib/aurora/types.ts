import { z } from 'zod';

/**
 * Minimum aurora probability (%) a grid cell must have to be rendered. The
 * Ovation grid is ~62k cells but the vast majority sit at 0% — filtering at
 * parse time keeps only the visible auroral oval (a few thousand points),
 * bounding store size and render cost.
 */
export const MIN_AURORA_PROBABILITY = 5;

/** A single normalized aurora grid cell. */
export interface AuroraPoint {
  /** Longitude in [-180, 180] (NOAA serves 0–360; normalized on parse). */
  lon: number;
  /** Latitude in [-90, 90]. */
  lat: number;
  /** Aurora probability, integer 0–100. */
  probability: number;
}

/** Normalized OVATION aurora nowcast. */
export interface AuroraResponse {
  /** ISO instant the observation was made. */
  observationTime: string;
  /** ISO instant the nowcast is valid for. */
  forecastTime: string;
  /** Filtered, normalized grid cells (probability ≥ {@link MIN_AURORA_PROBABILITY}). */
  points: AuroraPoint[];
}

// ─── Raw schema ───────────────────────────────────────────────────────────────
// NOAA SWPC `ovation_aurora_latest.json`:
//   { "Observation Time": ISO, "Forecast Time": ISO,
//     "Data Format": "[Longitude, Latitude, Aurora]",
//     "coordinates": [[lon, lat, prob], …] }

// Tuple elements accept NaN (and pass Infinity through z.number) so structurally
// valid-but-numerically-bad cells reach the finite-check filter below and are
// dropped gracefully, rather than throwing on the whole envelope.
const coordinateValue = z.number().or(z.nan());
const coordinateTuple = z.tuple([coordinateValue, coordinateValue, coordinateValue]);

export const auroraResponseSchema = z.object({
  'Observation Time': z.string(),
  'Forecast Time': z.string(),
  coordinates: z.array(coordinateTuple),
});

export type AuroraRawResponse = z.infer<typeof auroraResponseSchema>;

/** Normalize a NOAA longitude (0–360) into Cesium's [-180, 180] range. */
export function normalizeLongitude(lon: number): number {
  let l = lon % 360;
  if (l > 180) l -= 360;
  if (l < -180) l += 360;
  return l;
}

/**
 * Parse and normalize the OVATION aurora nowcast.
 *
 * Validates the envelope, normalizes longitudes to [-180, 180], drops cells
 * below {@link MIN_AURORA_PROBABILITY} and any with non-finite coordinates, and
 * clamps probability to 0–100.
 *
 * @param json - Unknown JSON body from the SWPC endpoint
 * @returns Normalized {@link AuroraResponse}
 * @throws {z.ZodError} If the envelope is structurally invalid
 */
export function parseAuroraResponse(json: unknown): AuroraResponse {
  const raw = auroraResponseSchema.parse(json);

  const points: AuroraPoint[] = [];
  for (const [lon, lat, prob] of raw.coordinates) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(prob)) continue;
    if (prob < MIN_AURORA_PROBABILITY) continue;
    if (lat < -90 || lat > 90) continue;
    points.push({
      lon: normalizeLongitude(lon),
      lat,
      probability: Math.max(0, Math.min(100, Math.round(prob))),
    });
  }

  return {
    observationTime: raw['Observation Time'],
    forecastTime: raw['Forecast Time'],
    points,
  };
}

/**
 * Map an aurora probability (0–100) to an RGB triple (0–1 floats) along a
 * green → amber → red ramp. Used by the renderer to color each point.
 *
 * @param probability - Aurora probability 0–100
 * @returns `{ red, green, blue }` components in 0–1
 */
export function auroraRgb(probability: number): { red: number; green: number; blue: number } {
  const p = Math.max(0, Math.min(100, probability)) / 100;
  // 0.0 → green (#22e07d), 0.5 → amber (#ffbf33), 1.0 → magenta-red (#ff2e6e)
  if (p < 0.5) {
    const t = p / 0.5;
    return {
      red: lerp(0.13, 1.0, t),
      green: lerp(0.88, 0.75, t),
      blue: lerp(0.49, 0.2, t),
    };
  }
  const t = (p - 0.5) / 0.5;
  return {
    red: 1.0,
    green: lerp(0.75, 0.18, t),
    blue: lerp(0.2, 0.43, t),
  };
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
