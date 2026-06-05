/**
 * Pure, dependency-free viewport geometry helpers.
 *
 * These power viewport-bounded loading + rendering for the high-count live
 * layers. Nothing here imports Cesium, so the logic is unit-testable in
 * isolation. The Cesium-aware glue (reading the camera view rectangle) lives in
 * {@link ./cameraViewport}.
 *
 * Longitude convention: all values are degrees in `[-180, 180]`. A bounding box
 * whose `minLon > maxLon` is understood to **cross the antimeridian** — its
 * visible longitude band is `[minLon, 180] ∪ [-180, maxLon]`. Latitudes are
 * always `minLat <= maxLat` in `[-90, 90]`.
 */

import {
  VIEWPORT_MARGIN_FRAC,
  WHOLE_GLOBE_LON_SPAN_DEG,
  WHOLE_GLOBE_RADIUS_NM,
} from './constants';

/** Axis-aligned geographic bounding box in degrees. */
export interface Bbox {
  minLat: number;
  maxLat: number;
  /** West edge. May be greater than {@link maxLon} when crossing the antimeridian. */
  minLon: number;
  /** East edge. */
  maxLon: number;
}

/** Derived view geometry: a center point + a covering radius + zoom classification. */
export interface ViewportGeometry {
  /** Unexpanded visible rectangle — used for the render cull. */
  bbox: Bbox;
  /** Margin-expanded rectangle — used for fetch bounds. */
  fetchBbox: Bbox;
  center: { lat: number; lon: number };
  /** Radius (nautical miles) covering the expanded rectangle, before any cap. */
  radiusNm: number;
  /** True when the view effectively spans the whole globe. */
  wholeGlobe: boolean;
}

const EARTH_RADIUS_M = 6_371_000;
const M_PER_NM = 1852;
const DEG2RAD = Math.PI / 180;

/** Wrap a longitude into the `[-180, 180]` range. */
export function normalizeLon(lon: number): number {
  let v = ((lon + 180) % 360 + 360) % 360 - 180;
  // `((-180 + 180) % 360)` → 0 → -180, which is correct; guard +180 → -180 drift.
  if (v === -180) v = 180;
  return v;
}

/**
 * Great-circle distance between two lat/lon points, in nautical miles.
 * Pure haversine; matches the proxy's `haversineMeters` to within rounding.
 */
export function haversineNm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG2RAD;
  const dLon = (lon2 - lon1) * DEG2RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
  const meters = 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
  return meters / M_PER_NM;
}

/**
 * Longitudinal span (degrees) of a bbox, accounting for antimeridian crossing.
 * Always returns a value in `[0, 360]`.
 */
export function lonSpanDeg(bbox: Bbox): number {
  const raw = bbox.maxLon - bbox.minLon;
  return raw >= 0 ? raw : raw + 360;
}

/**
 * Test whether a point falls inside the bbox. Handles antimeridian-crossing
 * boxes (where `minLon > maxLon`).
 *
 * @param bbox - Bounding box in degrees
 * @param lat - Point latitude (degrees)
 * @param lon - Point longitude (degrees, any range — normalized internally)
 * @returns `true` when the point is within (inclusive of) the box edges
 */
export function bboxContains(bbox: Bbox, lat: number, lon: number): boolean {
  if (lat < bbox.minLat || lat > bbox.maxLat) return false;
  const nlon = normalizeLon(lon);
  if (bbox.minLon <= bbox.maxLon) {
    return nlon >= bbox.minLon && nlon <= bbox.maxLon;
  }
  // Antimeridian crossing: band is [minLon, 180] ∪ [-180, maxLon].
  return nlon >= bbox.minLon || nlon <= bbox.maxLon;
}

/**
 * Expand a bbox outward by `frac` of its width/height on every side. Latitudes
 * are clamped to `[-90, 90]`. Longitudes wrap; if the expanded width reaches a
 * full revolution the box collapses to the full `[-180, 180]` span.
 *
 * @param bbox - Source box (degrees)
 * @param frac - Fractional margin per side (e.g. 0.2 = +20%). Defaults to {@link VIEWPORT_MARGIN_FRAC}.
 * @returns A new, expanded box (never mutates the input)
 */
export function expandBbox(bbox: Bbox, frac: number = VIEWPORT_MARGIN_FRAC): Bbox {
  const latPad = (bbox.maxLat - bbox.minLat) * frac;
  const span = lonSpanDeg(bbox);
  const lonPad = span * frac;

  const minLat = Math.max(-90, bbox.minLat - latPad);
  const maxLat = Math.min(90, bbox.maxLat + latPad);

  // Full revolution → whole-globe longitude band.
  if (span + 2 * lonPad >= 360) {
    return { minLat, maxLat, minLon: -180, maxLon: 180 };
  }

  return {
    minLat,
    maxLat,
    minLon: normalizeLon(bbox.minLon - lonPad),
    maxLon: normalizeLon(bbox.maxLon + lonPad),
  };
}

/**
 * Center point of a bbox, antimeridian-aware.
 *
 * @returns `{ lat, lon }` in degrees, `lon` normalized to `[-180, 180]`
 */
export function bboxCenter(bbox: Bbox): { lat: number; lon: number } {
  const lat = (bbox.minLat + bbox.maxLat) / 2;
  const lon = normalizeLon(bbox.minLon + lonSpanDeg(bbox) / 2);
  return { lat, lon };
}

/**
 * Build derived view geometry (center + covering radius + whole-globe flag)
 * from an unexpanded visible rectangle.
 *
 * The covering radius is the great-circle distance from the center to the
 * farthest corner of the **expanded** box, so a point query of that radius is
 * guaranteed to cover everything the (margin-padded) viewport can show.
 *
 * @param bbox - Unexpanded visible rectangle (degrees)
 * @param marginFrac - Fetch margin (defaults to {@link VIEWPORT_MARGIN_FRAC})
 * @returns Center, covering radius (nm), expanded fetch box, and zoom classification
 */
export function deriveViewportGeometry(
  bbox: Bbox,
  marginFrac: number = VIEWPORT_MARGIN_FRAC,
): ViewportGeometry {
  const fetchBbox = expandBbox(bbox, marginFrac);
  const center = bboxCenter(fetchBbox);

  // Farthest corner of the expanded box from its center. By symmetry the four
  // corners are equidistant in lat; pick the corner that maximizes both deltas.
  const radiusNm = Math.max(
    haversineNm(center.lat, center.lon, fetchBbox.maxLat, fetchBbox.minLon),
    haversineNm(center.lat, center.lon, fetchBbox.maxLat, fetchBbox.maxLon),
    haversineNm(center.lat, center.lon, fetchBbox.minLat, fetchBbox.minLon),
    haversineNm(center.lat, center.lon, fetchBbox.minLat, fetchBbox.maxLon),
  );

  const wholeGlobe =
    lonSpanDeg(bbox) >= WHOLE_GLOBE_LON_SPAN_DEG || radiusNm >= WHOLE_GLOBE_RADIUS_NM;

  return { bbox, fetchBbox, center, radiusNm, wholeGlobe };
}

/**
 * Whether a bbox is degenerate — i.e. has no usable area and therefore must
 * NOT be used to cull or prune entities (doing so would drop everything).
 *
 * A box is degenerate when its latitude band is empty/inverted
 * (`maxLat <= minLat`) or its longitude span is non-positive. Callers treat a
 * degenerate (or `null`/whole-globe) bbox as "keep all" rather than fail-empty.
 *
 * @param bbox - Bounding box to test, or `null` when no viewport is known yet
 * @returns `true` when the box cannot safely bound an in-view set
 */
export function isDegenerateBbox(bbox: Bbox | null | undefined): boolean {
  if (!bbox) return true;
  if (!Number.isFinite(bbox.minLat) || !Number.isFinite(bbox.maxLat)) return true;
  if (!Number.isFinite(bbox.minLon) || !Number.isFinite(bbox.maxLon)) return true;
  if (!(bbox.maxLat > bbox.minLat)) return true;
  return lonSpanDeg(bbox) <= 0;
}
