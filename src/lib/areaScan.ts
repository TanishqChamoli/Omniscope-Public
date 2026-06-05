/**
 * Great-circle surface-distance helper for the Area Scan feature.
 *
 * Uses the haversine formula for numerical stability at all distances.
 * Accuracy: ~0.5% vs WGS-84 oblate spheroid (sufficient for UI filtering).
 */

const R_EARTH_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;

/**
 * Great-circle surface distance in km between two (lat, lon) points.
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
