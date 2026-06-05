import { z } from 'zod';
import { cellToBoundary, isValidCell } from 'h3-js';

/**
 * A single H3 hexagon from GPSJam indicating GPS interference level.
 */
export interface GpsJamHex {
  /** H3 hex index string */
  h3Index: string;
  /** Percentage of aircraft reporting bad GPS in this hex (0-100) */
  badPct: number;
  /** Polygon boundary coordinates [lng, lat][] */
  boundary: [number, number][];
}

/**
 * Severity level for a GPS jam hex based on bad_pct threshold.
 */
export type JamSeverity = 'low' | 'medium' | 'high';

/**
 * Raw row shape from a GPSJam H3 CSV file.
 *
 * GPSJam serves daily interference data as gzipped CSV at
 * `https://gpsjam.org/data/{YYYY-MM-DD}-h3_{resolution}.csv`, with columns
 * `hex,count_good_aircraft,count_bad_aircraft`. There is no pre-computed
 * percentage — `badPct` is derived from the good/bad aircraft counts.
 */
const gpsJamCsvRowSchema = z.object({
  hex: z.string().min(1),
  count_good_aircraft: z.coerce.number(),
  count_bad_aircraft: z.coerce.number(),
});

export type GpsJamCsvRow = z.infer<typeof gpsJamCsvRowSchema>;

/**
 * Compute the percentage of aircraft reporting bad GPS in a hex (0-100).
 * Returns 0 when no aircraft were observed (avoids divide-by-zero).
 */
export function computeBadPct(goodCount: number, badCount: number): number {
  const total = goodCount + badCount;
  if (total <= 0) return 0;
  return (badCount / total) * 100;
}

/**
 * Parse raw GPSJam CSV text into validated rows.
 *
 * Tolerates blank lines, leading/trailing whitespace, and a header row in any
 * column order. Rows whose column count doesn't match the header, or that fail
 * schema validation, are skipped rather than throwing.
 *
 * @param csvText - Decompressed CSV body from GPSJam
 * @returns Array of validated rows (invalid rows skipped)
 */
export function parseGpsJamCsv(csvText: string): GpsJamCsvRow[] {
  const lines = csvText.trim().split('\n');
  if (lines.length < 2) return [];

  const headerLine = lines[0];
  if (!headerLine) return [];
  const headers = headerLine.split(',').map((h) => h.trim().toLowerCase());

  const rows: GpsJamCsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.trim() === '') continue;

    const values = line.split(',');
    if (values.length !== headers.length) continue;

    const rowObj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j];
      if (key) rowObj[key] = values[j]?.trim() ?? '';
    }

    const parsed = gpsJamCsvRowSchema.safeParse(rowObj);
    if (parsed.success) rows.push(parsed.data);
  }
  return rows;
}

/**
 * Convert a GPSJam CSV row into our flat {@link GpsJamHex}.
 *
 * Derives the hexagon's polygon boundary from its H3 index via `h3-js`
 * (`cellToBoundary` in `[lng, lat]` GeoJSON order, matching the
 * {@link GpsJamHex.boundary} contract) and computes `badPct` from the counts.
 *
 * @param row - A validated CSV row
 * @returns A {@link GpsJamHex}, or `null` if the H3 index is invalid
 */
export function csvRowToHex(row: GpsJamCsvRow): GpsJamHex | null {
  if (!isValidCell(row.hex)) return null;

  const boundary = cellToBoundary(row.hex, true) as [number, number][];

  return {
    h3Index: row.hex,
    badPct: computeBadPct(row.count_good_aircraft, row.count_bad_aircraft),
    boundary,
  };
}

/** Minimum bad_pct to render (below this = clean sky, skip for perf) */
export const MIN_BAD_PCT_THRESHOLD = 2;

/**
 * Classify a hex by severity based on bad_pct.
 */
export function classifySeverity(badPct: number): JamSeverity {
  if (badPct >= 15) return 'high';
  if (badPct >= 5) return 'medium';
  return 'low';
}

/**
 * Finer-grained severity used by the GPS jamming inspector panel.
 * Splits the layer's "high" bucket into HIGH (15-30%) and SEVERE (30%+).
 */
export type InspectorSeverity = 'low' | 'moderate' | 'high' | 'severe';

/**
 * Classify a hex into the 4-level inspector severity scale based on bad_pct.
 *
 * - `low`      → 2-5%
 * - `moderate` → 5-15%
 * - `high`     → 15-30%
 * - `severe`   → 30%+
 */
export function classifyInspectorSeverity(badPct: number): InspectorSeverity {
  if (badPct >= 30) return 'severe';
  if (badPct >= 15) return 'high';
  if (badPct >= 5) return 'moderate';
  return 'low';
}

/**
 * Compute the centroid of a hex boundary ring. Returns `[lat, lng]`.
 *
 * Handles two GeoJSON quirks:
 * - Closed rings (last vertex === first) are de-duplicated so the shared
 *   vertex isn't double-weighted.
 * - Longitudes are unwrapped relative to the first vertex so hexes that
 *   straddle the ±180° antimeridian produce a correct center.
 *
 * Returns `[0, 0]` for an empty boundary.
 */
export function hexCenter(boundary: [number, number][]): [number, number] {
  const first = boundary[0];
  if (!first) return [0, 0];

  const last = boundary[boundary.length - 1];
  const closed =
    boundary.length > 1 &&
    last !== undefined &&
    first[0] === last[0] &&
    first[1] === last[1];
  const count = closed ? boundary.length - 1 : boundary.length;
  if (count === 0) return [first[1], first[0]];

  const refLng = first[0];
  let sumLat = 0;
  let sumDLng = 0;
  for (let i = 0; i < count; i++) {
    const vertex = boundary[i];
    if (!vertex) continue;
    const [lng, lat] = vertex;
    sumLat += lat;
    let dLng = lng - refLng;
    if (dLng > 180) dLng -= 360;
    else if (dLng < -180) dLng += 360;
    sumDLng += dLng;
  }

  let centerLng = refLng + sumDLng / count;
  if (centerLng > 180) centerLng -= 360;
  else if (centerLng < -180) centerLng += 360;

  return [sumLat / count, centerLng];
}

/**
 * Approximate hexagon size (edge-to-edge width) in km for a given H3 resolution.
 * Used for the inspector's "HEX SIZE" readout (resolution 4 ≈ 60km).
 */
export function h3ApproxRadiusKm(resolution: number): number {
  const WIDTHS: Record<number, number> = {
    0: 2150,
    1: 815,
    2: 310,
    3: 118,
    4: 60,
    5: 17,
    6: 6.4,
  };
  return WIDTHS[resolution] ?? 60;
}

/** H3 resolution used for the GPS jamming layer (matches client fetch). */
export const GPSJAM_H3_RESOLUTION = 4;

// ─── Live GPS-jamming detection (self-computed from flight NIC/NACp) ──────────
//
// A second, additive data source alongside GPSJam.org's daily tiles: the proxy
// aggregates aircraft navigation-integrity fields (nic / nac_p) by H3 hex over a
// rolling ~15-minute window and serves the result from /api/gpsjam/live. The
// pure classification + aggregation primitives below are the *canonical spec*
// (unit-tested here); proxy/db/jammingCollector.mjs mirrors them because that
// separate, Docker-built package cannot import from src/.

/**
 * Which GPS-jamming data source the layer renders.
 *
 * - `external` — GPSJam.org's daily aggregated H3 tiles (~24h lagged).
 * - `local` — our own live detection from aircraft NIC/NACp, aggregated
 *   server-side over a rolling window (~minutes fresh).
 */
export type GpsJamSource = 'external' | 'local';

/** Minimum aircraft in a hex before its bad fraction is trustworthy. */
export const LIVE_MIN_AIRCRAFT = 5;

/** Minimum bad fraction [0,1] for a hex to count as jammed (>30%). */
export const LIVE_BAD_PCT_THRESHOLD = 0.3;

/**
 * Classify one aircraft's GPS health from its broadcast navigation-integrity
 * fields — the core live-detection rule.
 *
 * Returns `'bad'` when navigation integrity is lost (`nic === 0`) or position
 * accuracy is degraded (`nacP <= 4`) — both classic GPS jamming/spoofing
 * signatures — and `'good'` otherwise. Returns `null` when neither field is
 * present (the aircraft carries no usable signal and should be skipped).
 *
 * @param nic - Navigation Integrity Category (0-11), or null/undefined
 * @param nacP - Navigation Accuracy Category - Position (0-11), or null/undefined
 */
export function classifyIntegrity(
  nic: number | null | undefined,
  nacP: number | null | undefined,
): 'good' | 'bad' | null {
  const hasNic = typeof nic === 'number' && Number.isFinite(nic);
  const hasNacP = typeof nacP === 'number' && Number.isFinite(nacP);
  if (!hasNic && !hasNacP) return null;
  if (typeof nic === 'number' && nic === 0) return 'bad';
  if (typeof nacP === 'number' && nacP <= 4) return 'bad';
  return 'good';
}

/** One aircraft already binned to its H3 cell, for {@link aggregateJammingWindows}. */
export interface IntegritySample {
  hex: string;
  nic: number | null;
  nacP: number | null;
}

/** A per-hex jamming window (counts + bad fraction in [0,1]). */
export interface JammingWindowRow {
  hex: string;
  goodCount: number;
  badCount: number;
  /** Bad fraction in [0,1] (badCount / (goodCount + badCount)). */
  badPct: number;
}

/**
 * Aggregate per-aircraft integrity samples into per-hex jamming windows.
 *
 * Counts good/bad aircraft per hex (skipping unclassifiable samples) and emits
 * only hexes with at least `minAircraft` classified aircraft AND a bad fraction
 * strictly above `badPctThreshold`. This is the canonical reference for the
 * server-side aggregation in proxy/db/jammingCollector.mjs.
 *
 * @param samples - One entry per aircraft, pre-binned to an H3 cell
 * @param opts - Optional thresholds (default {@link LIVE_MIN_AIRCRAFT} / {@link LIVE_BAD_PCT_THRESHOLD})
 * @returns Jammed hexes only; `badPct` is a fraction in (threshold, 1]
 */
export function aggregateJammingWindows(
  samples: IntegritySample[],
  opts: { minAircraft?: number; badPctThreshold?: number } = {},
): JammingWindowRow[] {
  const minAircraft = opts.minAircraft ?? LIVE_MIN_AIRCRAFT;
  const threshold = opts.badPctThreshold ?? LIVE_BAD_PCT_THRESHOLD;

  const counts = new Map<string, { good: number; bad: number }>();
  for (const s of samples) {
    const cls = classifyIntegrity(s.nic, s.nacP);
    if (cls === null) continue;
    let c = counts.get(s.hex);
    if (!c) {
      c = { good: 0, bad: 0 };
      counts.set(s.hex, c);
    }
    if (cls === 'bad') c.bad += 1;
    else c.good += 1;
  }

  const out: JammingWindowRow[] = [];
  for (const [hex, c] of counts) {
    const total = c.good + c.bad;
    if (total < minAircraft) continue;
    const badPct = c.bad / total;
    if (badPct <= threshold) continue;
    out.push({ hex, goodCount: c.good, badCount: c.bad, badPct });
  }
  return out;
}

/**
 * One hex from the `/api/gpsjam/live` response. `badPct` is a percentage
 * [0,100] (the proxy converts the stored fraction), matching
 * {@link GpsJamHex.badPct}.
 */
export interface LiveJammingHexRow {
  hex: string;
  badPct: number;
  goodCount: number;
  badCount: number;
  windowStart: string;
  windowEnd: string;
}

const liveJammingHexRowSchema = z.object({
  hex: z.string().min(1),
  badPct: z.coerce.number(),
  goodCount: z.coerce.number(),
  badCount: z.coerce.number(),
  windowStart: z.string(),
  windowEnd: z.string(),
});

/** Schema for the `/api/gpsjam/live` response body. */
export const liveJammingResponseSchema = z.object({
  hexes: z.array(liveJammingHexRowSchema),
  updatedAt: z.string().nullable().optional(),
  queriedAt: z.number().optional(),
});

export type LiveJammingResponse = z.infer<typeof liveJammingResponseSchema>;

/**
 * Convert a live-jamming API row into the shared {@link GpsJamHex} so the layer
 * renders it through the exact same path as external GPSJam hexes. Derives the
 * polygon boundary from the H3 index via `cellToBoundary` (`[lng, lat]` GeoJSON
 * order, matching {@link GpsJamHex.boundary}).
 *
 * @param row - A validated live-jamming row (badPct already a percentage)
 * @returns A {@link GpsJamHex}, or `null` if the H3 index is invalid
 */
export function liveRowToHex(row: LiveJammingHexRow): GpsJamHex | null {
  if (!isValidCell(row.hex)) return null;
  const boundary = cellToBoundary(row.hex, true) as [number, number][];
  return {
    h3Index: row.hex,
    badPct: row.badPct,
    boundary,
  };
}
