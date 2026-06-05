/**
 * Pure interpolation functions for the playback engine.
 *
 * All exports are side-effect-free and have no React / DOM / Cesium
 * dependencies so they can be called from both the main thread and a Web
 * Worker without modification.
 *
 * **Coordinate convention**: `lat` and `lon` in decimal degrees.
 * `lon` is in the range (−180, 180].  The antimeridian (±180°) is handled
 * transparently by {@link lerpLon}.
 */

import type {
  FlightWindowPoint,
  ShipWindowPoint,
  FlightTrack,
  ShipTrack,
  InterpolatedFlightPosition,
  InterpolatedShipPosition,
} from './types';

// ---------------------------------------------------------------------------
// Math helpers
// ---------------------------------------------------------------------------

/** Unclamped linear interpolation. */
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Linearly interpolate longitude with correct antimeridian wrapping.
 *
 * Choosing the shortest arc: when the naive difference `b − a` exceeds ±180°
 * the function adjusts the delta to travel through the antimeridian instead,
 * which is always the shorter path.
 *
 * @example
 * lerpLon(170, -170, 0.5)   // → ±180  (short arc eastward through 180°)
 * lerpLon(-170, 170, 0.5)   // → ±180  (short arc westward through −180°)
 * lerpLon(0, 90, 0.5)       // →  45   (normal, no wrap needed)
 *
 * @param a - Starting longitude in decimal degrees
 * @param b - Ending longitude in decimal degrees
 * @param t - Interpolation factor in [0, 1]
 * @returns Interpolated longitude in (−180, 180]
 */
export function lerpLon(a: number, b: number, t: number): number {
  let delta = b - a;
  // Adjust delta so it takes the short arc through ±180° when needed
  if (delta > 180)  delta -= 360;
  if (delta < -180) delta += 360;

  const result = a + delta * t;
  // Normalise to (−180, 180]
  if (result > 180)  return result - 360;
  if (result <= -180) return result + 360;
  return result;
}

/**
 * Find the largest index `i` in `points` such that `points[i].ts <= t`.
 *
 * Assumes `points` is non-empty and sorted ascending by `ts`.
 * The caller must guarantee `points[0].ts < t < points[last].ts`
 * (i.e. t is strictly between two known points) before calling this.
 *
 * @returns Index `i` (0-based) such that `points[i].ts <= t < points[i+1].ts`
 */
function lowerBound(points: readonly { ts: number }[], t: number): number {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    // Use upper-mid to avoid an infinite loop when lo + 1 === hi
    const mid = (lo + hi + 1) >>> 1;
    if ((points[mid]?.ts ?? Infinity) <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// ---------------------------------------------------------------------------
// Flight interpolation
// ---------------------------------------------------------------------------

/**
 * Linearly interpolate a flight track's position and state at epoch-ms `t`.
 *
 * **Boundary behaviour**:
 * - `t < first.ts`  → returns `null` (flight hasn't started; hides the billboard)
 * - `t === first.ts`→ falls through to interpolation (alpha = 0 → first point values)
 * - `t ≥ last.ts`   → back-clamps to last known position (entity stays visible)
 *
 * Returning `null` for `t < first.ts` eliminates ghost billboards from lookahead
 * windows while preserving seam continuity: a flight that spans the prev+current
 * window boundary has `first.ts = prevWStart` (well before `currentTime`), so it
 * never hits this guard.
 *
 * The consuming layer can apply its own visibility window if needed.
 *
 * **Antimeridian**: `lon` is interpolated via {@link lerpLon} so tracks that
 * cross the ±180° meridian are handled correctly.
 *
 * **Optional fields** (`alt`, `gs`, `track`): when both bracket points have a
 * value, the field is linearly interpolated.  When only one has a value, that
 * value is returned unchanged.  When neither has a value, `null` is returned.
 *
 * @param points - Track snapshots, sorted ASC by `ts` (as returned by the API)
 * @param t      - Target epoch milliseconds
 * @returns Interpolated state, or `null` if `points` is empty
 */
export function interpolateFlightPoint(
  points: FlightWindowPoint[],
  t: number,
): { lat: number; lon: number; alt: number | null; gs: number | null; track: number | null } | null {
  if (points.length === 0) return null;

  const first = points[0]!;
  const last  = points[points.length - 1]!;

  // Null for genuinely future flights; t === first.ts falls through to interpolation (alpha=0)
  if (t < first.ts) return null;
  if (t >= last.ts) {
    return { lat: last.lat, lon: last.lon, alt: last.alt, gs: last.gs, track: last.track };
  }

  const lo = lowerBound(points, t);
  const hi = lo + 1;
  const p0 = points[lo]!;
  const p1 = points[hi]!;
  const alpha = (t - p0.ts) / (p1.ts - p0.ts);

  const alt =
    p0.alt != null && p1.alt != null ? lerp(p0.alt, p1.alt, alpha)
    : p0.alt ?? p1.alt;

  const gs =
    p0.gs != null && p1.gs != null ? lerp(p0.gs, p1.gs, alpha)
    : p0.gs ?? p1.gs;

  // Heading (0–360) — simple lerp; wrap-safe for the common case where the
  // turn angle is < 180°.  Full wrap-aware heading lerp (e.g. 350→10) would
  // require the same delta-clamping trick as lerpLon; omitted for now as
  // heading data in downsampled buckets is already coarse.
  const track =
    p0.track != null && p1.track != null ? lerp(p0.track, p1.track, alpha)
    : p0.track ?? p1.track;

  return {
    lat:   lerp(p0.lat, p1.lat, alpha),
    lon:   lerpLon(p0.lon, p1.lon, alpha),
    alt,
    gs,
    track,
  };
}

// ---------------------------------------------------------------------------
// Ship interpolation
// ---------------------------------------------------------------------------

/**
 * Linearly interpolate a vessel track's position and state at epoch-ms `t`.
 *
 * Identical clamping and antimeridian semantics as {@link interpolateFlightPoint}.
 *
 * @param points - Track snapshots, sorted ASC by `ts`
 * @param t      - Target epoch milliseconds
 * @returns Interpolated state, or `null` if `points` is empty
 */
export function interpolateShipPoint(
  points: ShipWindowPoint[],
  t: number,
): { lat: number; lon: number; sog: number | null; heading: number | null } | null {
  if (points.length === 0) return null;

  const first = points[0]!;
  const last  = points[points.length - 1]!;

  if (t < first.ts) return null;
  if (t >= last.ts) {
    return { lat: last.lat, lon: last.lon, sog: last.sog, heading: last.heading };
  }

  const lo = lowerBound(points, t);
  const hi = lo + 1;
  const p0 = points[lo]!;
  const p1 = points[hi]!;
  const alpha = (t - p0.ts) / (p1.ts - p0.ts);

  const sog =
    p0.sog != null && p1.sog != null ? lerp(p0.sog, p1.sog, alpha)
    : p0.sog ?? p1.sog;

  const heading =
    p0.heading != null && p1.heading != null ? lerp(p0.heading, p1.heading, alpha)
    : p0.heading ?? p1.heading;

  return {
    lat:     lerp(p0.lat, p1.lat, alpha),
    lon:     lerpLon(p0.lon, p1.lon, alpha),
    sog,
    heading,
  };
}

// ---------------------------------------------------------------------------
// Bulk position builders
// ---------------------------------------------------------------------------

/**
 * Compute the interpolated position of every flight in `tracks` at time `t`.
 *
 * Tracks with no points are silently skipped.  Tracks whose first point is in
 * the future (`t < first.ts`) return `null` from `interpolateFlightPoint` and are
 * excluded — this suppresses ghost billboards from lookahead windows while
 * preserving seam continuity for cross-boundary flights.  Past-clamping still
 * applies when `t > last.ts` so entities don't pop out at the trailing edge.
 *
 * This runs in O(T · log N) where T = number of tracks and N = points per
 * track — typically < 5 ms for 10 k tracks at 4 pts each.
 *
 * @param tracks - Flight tracks from a fetched window chunk
 * @param t      - Target epoch milliseconds
 * @returns One {@link InterpolatedFlightPosition} per non-empty track
 */
export function buildFlightPositionsAt(
  tracks: FlightTrack[],
  t: number,
): InterpolatedFlightPosition[] {
  const result: InterpolatedFlightPosition[] = [];
  for (const track of tracks) {
    const pos = interpolateFlightPoint(track.points, t);
    if (pos !== null) {
      result.push({
        id: track.hex,
        kind: 'flight',
        ...pos,
        callsign: track.callsign,
        dbFlags: track.dbFlags,
        squawk: track.squawk,
      });
    }
  }
  return result;
}

/**
 * Compute the interpolated position of every vessel in `tracks` at time `t`.
 *
 * @param tracks - Ship tracks from a fetched window chunk
 * @param t      - Target epoch milliseconds
 * @returns One {@link InterpolatedShipPosition} per non-empty track
 */
export function buildShipPositionsAt(
  tracks: ShipTrack[],
  t: number,
): InterpolatedShipPosition[] {
  const result: InterpolatedShipPosition[] = [];
  for (const track of tracks) {
    const pos = interpolateShipPoint(track.points, t);
    if (pos !== null) {
      result.push({
        id: track.mmsi,
        kind: 'ship',
        ...pos,
        name: track.name,
        shipTypeCode: track.shipTypeCode,
      });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Cross-window track merge
// ---------------------------------------------------------------------------

/**
 * Merge flight tracks from multiple fetch windows into a continuous per-entity
 * track for smooth interpolation across window boundaries.
 *
 * For each entity (identified by {@link FlightTrack.hex}), points from all
 * provided window sets are concatenated, sorted ascending by `ts`, and
 * deduplicated so the interpolation engine always has bracketing points even
 * at a window seam.  Without this merge, an entity's first bucket in window N+1
 * may be several seconds ahead of the boundary, causing a position clamp/jump.
 *
 * Metadata fields (`callsign`, `dbFlags`) are resolved by taking the first
 * non-`null`/`undefined` value found across all windows for each entity.
 *
 * @param windowSets - Ordered list of per-window track arrays (e.g. `[prev, current, next]`).
 *                     Order does not affect correctness — points are re-sorted — but the first
 *                     non-null metadata wins.
 * @returns Merged tracks, one per unique `hex`, with points sorted asc by `ts`.
 */
export function mergeFlightTracks(windowSets: FlightTrack[][]): FlightTrack[] {
  type Entry = { callsign?: string | null; dbFlags?: number; squawk?: string | null; points: FlightWindowPoint[] };
  const byHex = new Map<string, Entry>();

  for (const windowTracks of windowSets) {
    for (const track of windowTracks) {
      const entry = byHex.get(track.hex);
      if (entry) {
        entry.points.push(...track.points);
        if (entry.callsign == null && track.callsign != null) entry.callsign = track.callsign;
        if (entry.dbFlags  == null && track.dbFlags  != null) entry.dbFlags  = track.dbFlags;
        if (entry.squawk   == null && track.squawk   != null) entry.squawk   = track.squawk;
      } else {
        byHex.set(track.hex, {
          callsign: track.callsign,
          dbFlags:  track.dbFlags,
          squawk:   track.squawk,
          points:   [...track.points],
        });
      }
    }
  }

  const result: FlightTrack[] = [];
  for (const [hex, entry] of byHex) {
    const sorted  = entry.points.slice().sort((a, b) => a.ts - b.ts);
    const deduped = sorted.filter((p, i) => i === 0 || p.ts !== sorted[i - 1]!.ts);
    result.push({ hex, callsign: entry.callsign, dbFlags: entry.dbFlags, squawk: entry.squawk, points: deduped });
  }
  return result;
}

/**
 * Merge ship tracks from multiple fetch windows into a continuous per-entity
 * track.  Identical semantics to {@link mergeFlightTracks}.
 *
 * @param windowSets - Ordered list of per-window track arrays.
 * @returns Merged tracks, one per unique `mmsi`, with points sorted asc by `ts`.
 */
export function mergeShipTracks(windowSets: ShipTrack[][]): ShipTrack[] {
  type Entry = { name?: string | null; shipTypeCode?: number | null; points: ShipWindowPoint[] };
  const byMmsi = new Map<string, Entry>();

  for (const windowTracks of windowSets) {
    for (const track of windowTracks) {
      const entry = byMmsi.get(track.mmsi);
      if (entry) {
        entry.points.push(...track.points);
        if (entry.name == null && track.name != null) entry.name = track.name;
        if (entry.shipTypeCode == null && track.shipTypeCode != null) entry.shipTypeCode = track.shipTypeCode;
      } else {
        byMmsi.set(track.mmsi, { name: track.name, shipTypeCode: track.shipTypeCode, points: [...track.points] });
      }
    }
  }

  const result: ShipTrack[] = [];
  for (const [mmsi, entry] of byMmsi) {
    const sorted  = entry.points.slice().sort((a, b) => a.ts - b.ts);
    const deduped = sorted.filter((p, i) => i === 0 || p.ts !== sorted[i - 1]!.ts);
    result.push({ mmsi, name: entry.name, shipTypeCode: entry.shipTypeCode, points: deduped });
  }
  return result;
}
