// Geospatial helpers shared by the flight collector (dedup) and query layer
// (viewport refinement). Kept dependency-free and pure.

const EARTH_RADIUS_M = 6_371_000;

const toRad = (deg) => (deg * Math.PI) / 180;

/**
 * Great-circle distance between two lat/lon points in meters (haversine).
 *
 * @param {number} lat1 - Latitude of point 1 in degrees
 * @param {number} lon1 - Longitude of point 1 in degrees
 * @param {number} lat2 - Latitude of point 2 in degrees
 * @param {number} lon2 - Longitude of point 2 in degrees
 * @returns {number} Distance in meters
 */
export function haversineMeters(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Smallest absolute difference between two compass headings, in degrees [0, 180].
 *
 * @param {number} a - Heading A in degrees
 * @param {number} b - Heading B in degrees
 * @returns {number} Angular difference in degrees (0-180)
 */
export function headingDeltaDeg(a, b) {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

/**
 * Compute a lat/lon bounding box that fully contains a circle of `radiusNm`
 * nautical miles around (lat, lon). Used as a cheap SQL pre-filter before an
 * exact haversine refinement.
 *
 * @param {number} lat - Center latitude in degrees
 * @param {number} lon - Center longitude in degrees
 * @param {number} radiusNm - Radius in nautical miles
 * @returns {{latMin:number, latMax:number, lonMin:number, lonMax:number, dLon:number}}
 */
export function boundingBox(lat, lon, radiusNm) {
  const NM_TO_KM = 1.852;
  const KM_PER_DEG_LAT = 111.32;
  const radiusKm = radiusNm * NM_TO_KM;
  const dLat = radiusKm / KM_PER_DEG_LAT;
  const cosLat = Math.cos(toRad(lat));
  // Near the poles cosLat → 0; widen to the full longitude range to stay safe.
  const dLon =
    Math.abs(cosLat) < 1e-6 ? 360 : radiusKm / (KM_PER_DEG_LAT * Math.abs(cosLat));
  return {
    latMin: lat - dLat,
    latMax: lat + dLat,
    lonMin: lon - dLon,
    lonMax: lon + dLon,
    dLon,
  };
}
