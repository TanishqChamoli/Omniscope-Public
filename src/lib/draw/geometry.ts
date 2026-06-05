/**
 * Pure geodesic + planar geometry for the globe drawing tools (MEASURE + TRIPWIRE).
 *
 * Nothing here imports Cesium or touches the DOM, so the logic is fully
 * unit-testable in the Node test environment. The Cesium-aware glue (picking
 * positions, rendering polylines) lives in the draw components; the React state
 * lives in the draw/measure/tripwire stores.
 *
 * Two families of helpers:
 *
 *  1. **Great-circle measurement** — `haversineKm`, `bearingDeg`, `pathDistanceKm`,
 *     and the per-segment breakdown used by the MEASURE panel. Distances use the
 *     spherical-Earth haversine (≈0.5 % vs WGS-84) for numerical stability.
 *
 *  2. **Segment crossing** — `segmentsIntersect` + `classifyCrossingSide`, used by
 *     the TRIPWIRE detector to decide whether an entity's previous→current move
 *     crossed the wire and, if so, in which direction. Treated as planar in
 *     (lon, lat) space with longitude unwrapping so a short segment near the
 *     ±180° antimeridian is handled correctly for typical use.
 */

const R_EARTH_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** 1 nautical mile in kilometres (exact international definition). */
const KM_PER_NM = 1.852;

/** A geographic point in decimal degrees. The shared currency of the draw tools. */
export interface LatLon {
  /** Latitude in decimal degrees (−90…90). */
  lat: number;
  /** Longitude in decimal degrees (−180…180). */
  lon: number;
}

// ─── Distance ──────────────────────────────────────────────────────────────

/**
 * Great-circle surface distance in km between two (lat, lon) points.
 *
 * Uses the haversine formula for numerical stability at all separations.
 *
 * @param lat1Deg Latitude of point 1 in decimal degrees.
 * @param lon1Deg Longitude of point 1 in decimal degrees.
 * @param lat2Deg Latitude of point 2 in decimal degrees.
 * @param lon2Deg Longitude of point 2 in decimal degrees.
 * @returns Surface distance in km (always ≥ 0).
 */
export function haversineKm(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
): number {
  const lat1 = lat1Deg * DEG_TO_RAD;
  const lat2 = lat2Deg * DEG_TO_RAD;
  const dLat = (lat2Deg - lat1Deg) * DEG_TO_RAD;
  const dLon = (lon2Deg - lon1Deg) * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.sqrt(Math.min(1, a)));
}

/** Convenience overload of {@link haversineKm} taking two {@link LatLon} points. */
export function distanceKm(a: LatLon, b: LatLon): number {
  return haversineKm(a.lat, a.lon, b.lat, b.lon);
}

/** Convert kilometres to nautical miles. */
export function kmToNm(km: number): number {
  return km / KM_PER_NM;
}

// ─── Bearing ─────────────────────────────────────────────────────────────────

/**
 * Initial great-circle bearing (forward azimuth) from point 1 to point 2.
 *
 * @returns Compass bearing in degrees, normalised to `[0, 360)`. 0° = due north,
 *          90° = due east, 180° = south, 270° = west.
 */
export function bearingDeg(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
): number {
  const φ1 = lat1Deg * DEG_TO_RAD;
  const φ2 = lat2Deg * DEG_TO_RAD;
  const Δλ = (lon2Deg - lon1Deg) * DEG_TO_RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  const θ = Math.atan2(y, x);
  return (θ * RAD_TO_DEG + 360) % 360;
}

/** Convenience overload of {@link bearingDeg} taking two {@link LatLon} points. */
export function bearingBetween(a: LatLon, b: LatLon): number {
  return bearingDeg(a.lat, a.lon, b.lat, b.lon);
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/**
 * Map a compass bearing to its nearest 8-wind cardinal label (N, NE, E, …).
 *
 * @param bearing Bearing in degrees (any real value; wrapped into `[0, 360)`).
 */
export function cardinal8(bearing: number): string {
  const idx = Math.round((((bearing % 360) + 360) % 360) / 45) % 8;
  return COMPASS_8[idx]!;
}

// ─── Path aggregation (MEASURE) ───────────────────────────────────────────────

/** One leg of a drawn path: its endpoints, great-circle length, and bearing. */
export interface PathSegment {
  from: LatLon;
  to: LatLon;
  /** Great-circle length of this leg in km. */
  km: number;
  /** Initial bearing along this leg in degrees `[0, 360)`. */
  bearing: number;
}

/**
 * Total great-circle length of a multi-vertex path (sum of its legs), in km.
 *
 * @param points Ordered vertices. Returns 0 for fewer than two points.
 */
export function pathDistanceKm(points: readonly LatLon[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += distanceKm(points[i - 1]!, points[i]!);
  }
  return total;
}

/**
 * Break a path into its constituent legs with per-leg length and bearing.
 *
 * @param points Ordered vertices. Returns `[]` for fewer than two points.
 */
export function pathSegments(points: readonly LatLon[]): PathSegment[] {
  const segs: PathSegment[] = [];
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]!;
    const to = points[i]!;
    segs.push({ from, to, km: distanceKm(from, to), bearing: bearingBetween(from, to) });
  }
  return segs;
}

/**
 * Direct ("as the crow flies") great-circle distance between the first and last
 * vertices of a path, in km. This is the straight geodesic chord, in contrast to
 * {@link pathDistanceKm} which sums every leg.
 *
 * @param points Ordered vertices. Returns 0 for fewer than two points.
 */
export function greatCircleKm(points: readonly LatLon[]): number {
  if (points.length < 2) return 0;
  return distanceKm(points[0]!, points[points.length - 1]!);
}

// ─── Segment intersection + crossing direction (TRIPWIRE) ─────────────────────

/**
 * Shift `lon` by whole multiples of 360° so it lies within (−180°, 180°] of
 * `refLon`. Lets us treat a cluster of nearby longitudes as a continuous planar
 * axis even when they straddle the ±180° antimeridian.
 */
export function unwrapLon(refLon: number, lon: number): number {
  let out = lon;
  while (out - refLon > 180) out -= 360;
  while (out - refLon < -180) out += 360;
  return out;
}

/**
 * Signed area ×2 of triangle (O, A, B) — i.e. the 2-D cross product of OA × OB.
 *
 * Positive ⇒ B lies to the LEFT of the directed ray O→A; negative ⇒ to the right;
 * zero ⇒ collinear. `x` is longitude, `y` is latitude.
 */
function cross(ox: number, oy: number, ax: number, ay: number, bx: number, by: number): number {
  return (ax - ox) * (by - oy) - (ay - oy) * (bx - ox);
}

/** Is collinear point (px,py) within the bounding box of segment (a,b)? */
function onSegment(ax: number, ay: number, bx: number, by: number, px: number, py: number): boolean {
  return (
    px >= Math.min(ax, bx) - 1e-12 &&
    px <= Math.max(ax, bx) + 1e-12 &&
    py >= Math.min(ay, by) - 1e-12 &&
    py <= Math.max(ay, by) + 1e-12
  );
}

/**
 * Do the two geodesic-ish segments P(`p1`→`p2`) and Q(`q1`→`q2`) intersect?
 *
 * Treated as straight lines in (lon, lat) space after unwrapping all longitudes
 * relative to `p1` — correct for the short segments typical of an entity's
 * per-poll movement and a hand-drawn tripwire, including across the ±180°
 * antimeridian. Handles the proper-crossing case plus collinear/endpoint touches.
 */
export function segmentsIntersect(p1: LatLon, p2: LatLon, q1: LatLon, q2: LatLon): boolean {
  const ref = p1.lon;
  const ax = p1.lon, ay = p1.lat;
  const bx = unwrapLon(ref, p2.lon), by = p2.lat;
  const cx = unwrapLon(ref, q1.lon), cy = q1.lat;
  const dx = unwrapLon(ref, q2.lon), dy = q2.lat;

  const d1 = cross(cx, cy, dx, dy, ax, ay);
  const d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy);
  const d4 = cross(ax, ay, bx, by, dx, dy);

  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }

  if (d1 === 0 && onSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (d2 === 0 && onSegment(cx, cy, dx, dy, bx, by)) return true;
  if (d3 === 0 && onSegment(ax, ay, bx, by, cx, cy)) return true;
  if (d4 === 0 && onSegment(ax, ay, bx, by, dx, dy)) return true;

  return false;
}

/**
 * Which way did a moving point cross a directed tripwire?
 *
 * Side is taken relative to the directed wire `wireA`→`wireB`:
 *  - `'LR'` — the point moved from the LEFT side to the RIGHT side.
 *  - `'RL'` — the point moved from the RIGHT side to the LEFT side.
 *
 * "Left" is the half-plane to the left of the wire's direction of travel (the
 * standard math convention: a positive 2-D cross product).
 */
export type CrossingSide = 'LR' | 'RL';

/**
 * Classify the side-to-side direction of a `prev`→`cur` movement across the
 * directed wire `wireA`→`wireB`.
 *
 * @returns `'LR'`, `'RL'`, or `null` when the two samples are on the same side
 *          (or exactly on the line) — i.e. no clean crossing direction.
 */
export function classifyCrossingSide(
  wireA: LatLon,
  wireB: LatLon,
  prev: LatLon,
  cur: LatLon,
): CrossingSide | null {
  const ref = wireA.lon;
  const ax = wireA.lon, ay = wireA.lat;
  const bx = unwrapLon(ref, wireB.lon), by = wireB.lat;
  const px = unwrapLon(ref, prev.lon), py = prev.lat;
  const cx = unwrapLon(ref, cur.lon), cy = cur.lat;

  const sPrev = cross(ax, ay, bx, by, px, py);
  const sCur = cross(ax, ay, bx, by, cx, cy);

  if (sPrev > 0 && sCur < 0) return 'LR';
  if (sPrev < 0 && sCur > 0) return 'RL';
  return null;
}

/**
 * Approximate compass heading (degrees) of travel for a given crossing side of a
 * directed wire — i.e. the direction normal to the wire that an `'LR'`/`'RL'`
 * crosser is moving toward.
 *
 * `'LR'` (left→right) travels toward the wire's right normal (wireBearing + 90°);
 * `'RL'` toward the left normal (wireBearing − 90°). Used to give the per-wire
 * direction buckets an intuitive cardinal label (e.g. "Eastbound").
 */
export function crossingHeadingDeg(wireA: LatLon, wireB: LatLon, side: CrossingSide): number {
  const wireBearing = bearingBetween(wireA, wireB);
  const delta = side === 'LR' ? 90 : -90;
  return ((wireBearing + delta) % 360 + 360) % 360;
}

// ─── Point-in-polygon (GEOFENCE) ──────────────────────────────────────────────

/**
 * Is the point (`lat`, `lon`) inside the polygon described by `ring`?
 *
 * Standard even-odd **ray-casting** test, treated as planar in (lon, lat) space.
 * Every ring vertex's longitude AND the test point are unwrapped against a single
 * fixed reference (the first ring vertex) via {@link unwrapLon} before the cast,
 * so a zone that straddles the ±180° antimeridian stays a coherent, continuous
 * polygon for the typical case where it spans well under 180° of longitude (true
 * of every realistic geofence / choke-point).
 *
 * The ring is treated as implicitly closed — the last vertex connects back to
 * the first, so callers pass the distinct vertices only (no need to repeat the
 * first point at the end). Winding order is irrelevant.
 *
 * Boundary behaviour follows the conventional half-open ray rule
 * (`(yi > y) !== (yj > y)`): a point exactly on a horizontal-spanning edge may
 * read as inside or outside depending on which edge it lies on, which is the
 * accepted ambiguity of even-odd testing and harmless for live entity counting.
 *
 * Cost is O(v) per call (v = vertex count); with a handful of entities × a few
 * vertices per zone this stays comfortably cheap to run every poll.
 *
 * @param lat  Test-point latitude in decimal degrees.
 * @param lon  Test-point longitude in decimal degrees.
 * @param ring Polygon vertices (decimal degrees), implicitly closed. A ring with
 *             fewer than 3 vertices has no interior and always returns `false`.
 * @returns `true` when the point lies inside the polygon.
 */
export function pointInPolygon(lat: number, lon: number, ring: readonly LatLon[]): boolean {
  const n = ring.length;
  if (n < 3) return false;

  // Unwrap the ring AND the test point against a single fixed reference (the
  // first vertex) so a seam-spanning ring stays a coherent, continuous polygon
  // and the test point is measured in the same unwrapped frame.
  const ref = ring[0]!.lon;
  const x = unwrapLon(ref, lon);
  const y = lat;
  let inside = false;

  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = unwrapLon(ref, ring[i]!.lon);
    const yi = ring[i]!.lat;
    const xj = unwrapLon(ref, ring[j]!.lon);
    const yj = ring[j]!.lat;

    const straddles = (yi > y) !== (yj > y);
    if (straddles && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
}

/** Convenience overload of {@link pointInPolygon} taking a {@link LatLon} point. */
export function pointInRing(p: LatLon, ring: readonly LatLon[]): boolean {
  return pointInPolygon(p.lat, p.lon, ring);
}

/**
 * Area-weighted-free centroid (simple vertex mean) of a ring, in decimal degrees.
 *
 * Used only to place a zone's name label on the globe, so the cheap arithmetic
 * mean of the vertices is more than accurate enough; it is **not** a true
 * polygon centroid and is not antimeridian-aware (realistic zones are local).
 *
 * @param ring Polygon vertices. Returns `{ lat: 0, lon: 0 }` for an empty ring.
 */
export function ringCentroid(ring: readonly LatLon[]): LatLon {
  const n = ring.length;
  if (n === 0) return { lat: 0, lon: 0 };
  let lat = 0;
  let lon = 0;
  for (const p of ring) {
    lat += p.lat;
    lon += p.lon;
  }
  return { lat: lat / n, lon: lon / n };
}
