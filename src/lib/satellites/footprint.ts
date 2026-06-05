/**
 * Satellite footprint geometry.
 *
 * The footprint radius is the ground distance from the sub-satellite point
 * to the edge of the coverage circle, measured along the Earth's surface.
 *
 * The minimum elevation angle (ε) determines what counts as "coverage":
 *   - ε = 0°  geometric horizon (theoretical max line-of-sight)
 *   - ε = 10° useful coverage — the operational standard used by AMSAT,
 *             SatNOGS, and ITU (signal is reliably usable above the horizon haze)
 *   - ε = 30° high-quality-only coverage
 */

const R_EARTH_KM = 6371;

/** Operational standard minimum elevation angle (degrees). */
export const DEFAULT_ELEVATION_DEG = 10;

/**
 * Compute the footprint radius (km) for a satellite at a given altitude.
 *
 * Uses the spherical-Earth central-angle formula:
 *   r_km = R_earth * (acos((R_earth / (R_earth + altitude_km)) * cos(ε)) - ε)
 * where ε is the minimum elevation angle in radians.
 *
 * @param altitudeKm Satellite altitude above Earth's surface in km. Non-finite or values <= 0 return 0.
 * @param elevationDeg Minimum elevation angle from the ground horizon in degrees.
 *   0 = geometric horizon, 10 = useful coverage (default), 30 = high-quality only.
 * @returns Footprint radius in kilometres (ground-distance from sub-satellite point).
 *
 * @example
 * footprintRadiusKm(408);   // ISS @ 408km → ~1362 km (useful coverage)
 * footprintRadiusKm(408, 0); // ISS @ 408km → ~2222 km (geometric horizon)
 */
export function footprintRadiusKm(altitudeKm: number, elevationDeg = DEFAULT_ELEVATION_DEG): number {
  if (!Number.isFinite(altitudeKm) || altitudeKm <= 0) return 0;
  const epsilonRad = (elevationDeg * Math.PI) / 180;
  const ratio = R_EARTH_KM / (R_EARTH_KM + altitudeKm);
  const inside = ratio * Math.cos(epsilonRad);
  // Belt-and-suspenders: for altitude > 0 and ε ∈ [0°, 90°] this is always in
  // [0, 1), but clamp anyway in case a caller passes ε outside that range.
  const clamped = Math.max(-1, Math.min(1, inside));
  return R_EARTH_KM * (Math.acos(clamped) - epsilonRad);
}
