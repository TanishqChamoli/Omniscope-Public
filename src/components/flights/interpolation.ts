/**
 * Dead-reckoning interpolation for aircraft position prediction.
 *
 * Aircraft positions arrive every ~5 seconds as snapshots.
 * Between snapshots, we predict the current position using the last known
 * velocity and heading to avoid visible teleportation.
 */

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Maximum interpolation duration (seconds) before we stop predicting */
const MAX_EXTRAPOLATION_S = 30;

export interface PositionSnapshot {
  latitude: number;
  longitude: number;
  altitude: number | null;
  velocity: number | null;
  heading: number | null;
  verticalRate: number | null;
  timestamp: number;
}

export interface InterpolatedPosition {
  latitude: number;
  longitude: number;
  altitude: number;
}

/**
 * Predict an aircraft's current position using dead-reckoning.
 *
 * Uses great-circle math to project the position forward from
 * (lat, lon) along the given heading at the given velocity for
 * `elapsedSeconds` since the snapshot.
 *
 * @param snapshot - Last known state of the aircraft
 * @param currentTimeMs - Current time in milliseconds (Date.now())
 * @returns Predicted (lat, lon, alt) or the original position if extrapolation is impossible
 */
export function predictPosition(
  snapshot: PositionSnapshot,
  currentTimeMs: number,
): InterpolatedPosition {
  const elapsedS = (currentTimeMs - snapshot.timestamp) / 1000;

  const baseAlt = snapshot.altitude ?? 0;

  if (
    elapsedS <= 0 ||
    elapsedS > MAX_EXTRAPOLATION_S ||
    snapshot.velocity === null ||
    snapshot.velocity <= 0 ||
    snapshot.heading === null
  ) {
    return {
      latitude: snapshot.latitude,
      longitude: snapshot.longitude,
      altitude: baseAlt,
    };
  }

  const distanceM = snapshot.velocity * elapsedS;
  const angularDistance = distanceM / EARTH_RADIUS_M;

  const lat1 = snapshot.latitude * DEG_TO_RAD;
  const lon1 = snapshot.longitude * DEG_TO_RAD;
  const bearing = snapshot.heading * DEG_TO_RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAngDist = Math.sin(angularDistance);
  const cosAngDist = Math.cos(angularDistance);

  const lat2 = Math.asin(
    sinLat1 * cosAngDist + cosLat1 * sinAngDist * Math.cos(bearing),
  );

  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * sinAngDist * cosLat1,
      cosAngDist - sinLat1 * Math.sin(lat2),
    );

  let altitude = baseAlt;
  if (snapshot.verticalRate !== null) {
    altitude += snapshot.verticalRate * elapsedS;
    if (altitude < 0) altitude = 0;
  }

  return {
    latitude: lat2 * RAD_TO_DEG,
    longitude: lon2 * RAD_TO_DEG,
    altitude,
  };
}
