/**
 * "Eyes on this point" — pure math for finding satellites currently overhead
 * a chosen target location on the Earth's surface.
 *
 * A satellite is "overhead" (visible from the target) when its elevation angle
 * above the target's local horizon is ≥ some minimum threshold (default 10°,
 * the operational standard used throughout the footprint module).
 *
 * All arithmetic uses the spherical-Earth model for consistency with
 * footprint.ts. The formulas are exact for a sphere and accurate to ~0.5%
 * versus WGS-84 oblate spheroid at satellite altitudes.
 */

import { FLOATS_PER_SATELLITE } from './types';

const R_EARTH_KM = 6371;
const DEG_TO_RAD = Math.PI / 180;

// ─── Public types ────────────────────────────────────────────────────────────

/** A target point on the Earth's surface. */
export interface TargetPoint {
  lat: number;
  lon: number;
}

/**
 * One satellite that is currently overhead the target point.
 * Elevation and slant distance are computed from spherical geometry.
 */
export interface EyesOnPointMatch {
  /** NORAD catalog ID. */
  noradId: number;
  /**
   * Elevation angle above the target's horizon in degrees.
   * 90° = directly overhead, values < minElevationDeg are excluded.
   */
  elevationDeg: number;
  /** Straight-line slant distance from target to satellite (km). */
  slantKm: number;
  /** Satellite altitude above the Earth's surface (km). */
  altKm: number;
}

// ─── Internal helpers ────────────────────────────────────────────────────────

/**
 * Great-circle geocentric angle (radians) between two lat/lon points.
 * Uses the haversine formula for numerical stability at small angles.
 */
export function haversineAngleRad(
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
  // clamp to avoid NaN from floating-point noise slightly above 1
  return 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}

/**
 * Elevation angle (degrees) of a satellite above the target's horizon.
 *
 * Uses the atan2 form of the spherical-earth elevation formula:
 *   ε = atan2((R+h)·cos(d) − R, (R+h)·sin(d))
 * where d is the geocentric angle from target to sub-satellite point.
 *
 * Corner cases:
 * - d ≈ 0: satellite is directly overhead → 90°
 * - d = π (antipodal): satellite is below the nadir → deeply negative
 *
 * @param dRad Geocentric angle in radians between target and sub-satellite point.
 * @param altKm Satellite altitude above surface in km.
 * @returns Elevation angle in degrees (may be negative for below-horizon).
 */
export function elevationDeg(dRad: number, altKm: number): number {
  const RplusH = R_EARTH_KM + altKm;
  // atan2 handles dRad=0 correctly: atan2(h, 0) = 90°
  return Math.atan2(RplusH * Math.cos(dRad) - R_EARTH_KM, RplusH * Math.sin(dRad)) / DEG_TO_RAD;
}

/**
 * Straight-line slant distance (km) from the surface target to the satellite.
 * Derived from the spherical law of cosines.
 */
export function slantDistanceKm(dRad: number, altKm: number): number {
  const RplusH = R_EARTH_KM + altKm;
  return Math.sqrt(R_EARTH_KM ** 2 + RplusH ** 2 - 2 * R_EARTH_KM * RplusH * Math.cos(dRad));
}

// ─── Main API ────────────────────────────────────────────────────────────────

/**
 * Scan all satellite positions and return those currently overhead the target.
 *
 * A satellite is "overhead" when its elevation angle above the target's local
 * horizon is ≥ `minElevationDeg`. Results are sorted by elevation descending
 * (highest = most directly overhead = best view).
 *
 * @param target Target location on the Earth's surface.
 * @param positions Packed Float32Array from useSatellitesStore:
 *   [noradId, lon, lat, altKm, velocityKmS, ...] per satellite.
 * @param positionCount Number of valid satellites in the array.
 * @param minElevationDeg Minimum elevation to consider "visible" (default 10°).
 * @param isEnabled Optional predicate — return `false` to exclude a satellite
 *   from results regardless of its geometry. Use this to apply the global
 *   category filter so disabled satellite types are excluded from the overhead
 *   list (single source of truth: what's hidden on the globe is also hidden
 *   here). Called with the satellite's NORAD catalog ID.
 * @returns Array of matches, sorted by elevationDeg descending.
 */
export function findSatellitesOverhead(
  target: TargetPoint,
  positions: Float32Array,
  positionCount: number,
  minElevationDeg = 10,
  isEnabled?: (noradId: number) => boolean,
): EyesOnPointMatch[] {
  const validCount = Math.min(positionCount, Math.floor(positions.length / FLOATS_PER_SATELLITE));
  const matches: EyesOnPointMatch[] = [];

  for (let i = 0; i < validCount; i++) {
    const offset = i * FLOATS_PER_SATELLITE;
    const noradId = positions[offset]!;
    const lon = positions[offset + 1]!;
    const lat = positions[offset + 2]!;
    const altKm = positions[offset + 3]!;

    if (altKm <= 0 || !Number.isFinite(altKm)) continue;

    // Skip satellites whose category is disabled in the global type filter
    if (isEnabled && !isEnabled(noradId)) continue;

    const dRad = haversineAngleRad(target.lat, target.lon, lat, lon);
    const elev = elevationDeg(dRad, altKm);

    if (elev < minElevationDeg) continue;

    matches.push({
      noradId,
      elevationDeg: elev,
      slantKm: slantDistanceKm(dRad, altKm),
      altKm,
    });
  }

  // Highest elevation first (most overhead = best line-of-sight quality)
  matches.sort((a, b) => b.elevationDeg - a.elevationDeg);
  return matches;
}
