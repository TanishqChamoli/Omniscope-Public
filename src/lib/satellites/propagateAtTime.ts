/**
 * Synchronous SGP4 propagation for a batch of TLE records at a specific epoch.
 *
 * Designed for use in the main thread when the filtered set is small, or as a
 * testable reference implementation.  For large catalogs (>1 k records) prefer
 * dispatching a `PropagateRequest` to the dedicated propagator worker instead.
 *
 * @module propagateAtTime
 */

import { json2satrec, propagate, gstime, eciToGeodetic, radiansToDegrees } from 'satellite.js';
import type { TLEJsonRecord } from './types';
import { classifySatellite, type SatelliteType } from './category';
import { isWithinEpochValidity } from './epochValidity';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A computed satellite position at a specific epoch. */
export interface SatellitePositionAtTime {
  noradId: number;
  /** OBJECT_NAME from the TLE record. */
  name:    string;
  /** Classified satellite type (determines display color). */
  type:    SatelliteType;
  /** Geodetic longitude in degrees, range (−180, 180]. */
  lon:     number;
  /** Geodetic latitude in degrees, range [−90, 90]. */
  lat:     number;
  /** Altitude above the WGS-84 ellipsoid in kilometres. */
  altKm:   number;
}

// ---------------------------------------------------------------------------
// Implementation
// ---------------------------------------------------------------------------

/**
 * Propagate a filtered set of TLE records to a specific epoch using SGP4.
 *
 * Records whose category is disabled in `categoryFilters` are skipped entirely
 * (no SGP4 computation).  Records that fail propagation (decayed, bad TLE) are
 * silently omitted from the output.
 *
 * @param records         - Array of CelesTrak OMM/TLE JSON records.
 * @param targetMs        - Target epoch in Unix milliseconds.
 * @param categoryFilters - Per-type enabled flags; records in a disabled type
 *                          produce no output and incur no propagation cost.
 * @param maxEpochAgeDays - Optional. When provided, records whose TLE epoch is
 *                          more than this many days from `targetMs` (in either
 *                          direction) are skipped — SGP4 output that far from
 *                          epoch is unreliable. Used in playback when the user
 *                          scrubs to a time far from a satellite's element set.
 *                          Omit (or `undefined`) for no epoch limit — the
 *                          live propagation path always targets "now", where
 *                          freshly-fetched TLEs are well within validity.
 * @returns Array of computed positions, one per successfully-propagated record.
 *
 * @example
 * const positions = propagateAtTime(tleRecords, Date.now(), {
 *   starlink: true, iss: true, gps: true, military: false, other: true
 * });
 *
 * @example
 * // Playback: drop satellites whose TLE is >14 days from the scrubbed time
 * const positions = propagateAtTime(tleRecords, playbackTimeMs, filters, 14);
 */
export function propagateAtTime(
  records:         TLEJsonRecord[],
  targetMs:        number,
  categoryFilters: Record<SatelliteType, boolean>,
  maxEpochAgeDays?: number,
): SatellitePositionAtTime[] {
  const date   = new Date(targetMs);
  const gmst   = gstime(date);
  const result: SatellitePositionAtTime[] = [];

  for (const raw of records) {
    // Skip disabled categories before any heavy computation
    const cat = classifySatellite(raw.OBJECT_NAME, raw.NORAD_CAT_ID);
    if (!categoryFilters[cat]) continue;

    // Skip records whose epoch is too far from the target to trust SGP4
    if (maxEpochAgeDays != null && !isWithinEpochValidity(raw.EPOCH, targetMs, maxEpochAgeDays)) continue;

    let satrec;
    try {
      satrec = json2satrec(raw as never);
      if (!satrec || satrec.error !== 0) continue;
    } catch {
      continue;
    }

    let res;
    try {
      res = propagate(satrec, date);
    } catch {
      continue;
    }

    if (!res?.position) continue;

    const posEci = res.position;
    if (typeof posEci.x !== 'number' || isNaN(posEci.x)) continue;

    const geo   = eciToGeodetic(posEci, gmst);
    const lon   = radiansToDegrees(geo.longitude);
    const lat   = radiansToDegrees(geo.latitude);
    const altKm = geo.height;

    if (isNaN(lon) || isNaN(lat) || isNaN(altKm)) continue;
    // Reject clearly-decayed or implausibly-high orbits
    if (altKm < -100 || altKm > 100_000) continue;

    result.push({
      noradId: raw.NORAD_CAT_ID,
      name:    raw.OBJECT_NAME,
      type:    cat,
      lon,
      lat,
      altKm,
    });
  }

  return result;
}
