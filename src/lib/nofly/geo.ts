/**
 * Geographic utilities for no-fly zone polygon calculations.
 */

const EARTH_RADIUS_KM = 6371;

/**
 * Compute the centroid (average) of a polygon's vertices.
 * Good enough for display/camera-centering purposes.
 *
 * @param polygon - Array of [longitude, latitude] pairs
 * @returns [latitude, longitude] of the centroid
 */
export function polygonCentroid(polygon: [number, number][]): [number, number] {
  if (polygon.length === 0) return [0, 0];
  let latSum = 0;
  let lonSum = 0;
  for (const [lon, lat] of polygon) {
    latSum += lat;
    lonSum += lon;
  }
  return [latSum / polygon.length, lonSum / polygon.length];
}

/**
 * Compute the bounding box of a polygon.
 *
 * @param polygon - Array of [longitude, latitude] pairs
 * @returns { minLon, maxLon, minLat, maxLat }
 */
export function polygonBoundingBox(polygon: [number, number][]): {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
} {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of polygon) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { minLon, maxLon, minLat, maxLat };
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Compute the approximate area of a polygon on a sphere using the
 * spherical excess method (Girard's theorem applied to polygon vertices).
 *
 * Uses the shoelface formula on a unit sphere and scales by R².
 *
 * @param polygon - Array of [longitude, latitude] pairs in degrees
 * @returns Area in km²
 */
export function polygonAreaKm2(polygon: [number, number][]): number {
  if (polygon.length < 3) return 0;

  const n = polygon.length;
  let total = 0;

  for (let i = 0; i < n; i++) {
    const [lon1, lat1] = polygon[i]!;
    const [lon2, lat2] = polygon[(i + 1) % n]!;

    const phi1 = toRadians(lat1);
    const phi2 = toRadians(lat2);
    const dLambda = toRadians(lon2 - lon1);

    total += dLambda * (2 + Math.sin(phi1) + Math.sin(phi2));
  }

  const areaRad = Math.abs(total / 2);
  return areaRad * EARTH_RADIUS_KM * EARTH_RADIUS_KM;
}

/**
 * Compute an appropriate camera altitude for viewing a polygon,
 * based on the bounding box diagonal in degrees.
 */
export function flyToAltitudeForPolygon(polygon: [number, number][]): number {
  const bbox = polygonBoundingBox(polygon);
  const latSpan = bbox.maxLat - bbox.minLat;
  const lonSpan = bbox.maxLon - bbox.minLon;
  const diagonal = Math.sqrt(latSpan * latSpan + lonSpan * lonSpan);
  // Rough heuristic: 1 degree ≈ 111km, want to see from ~3x the extent
  return Math.max(diagonal * 111_000 * 3, 50_000);
}
