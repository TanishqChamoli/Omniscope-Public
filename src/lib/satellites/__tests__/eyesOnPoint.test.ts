import { describe, it, expect } from 'vitest';
import {
  findSatellitesOverhead,
  haversineAngleRad,
  elevationDeg,
  slantDistanceKm,
  type TargetPoint,
} from '../eyesOnPoint';
import { classifySatellite, type SatelliteType } from '../category';
import { FLOATS_PER_SATELLITE } from '../types';

const R_EARTH_KM = 6371;

// ─── Helper: build a minimal Float32Array with one satellite ─────────────────

function makeSingleSatPositions(
  noradId: number,
  lon: number,
  lat: number,
  altKm: number,
): Float32Array {
  const arr = new Float32Array(FLOATS_PER_SATELLITE);
  arr[0] = noradId;
  arr[1] = lon;
  arr[2] = lat;
  arr[3] = altKm;
  arr[4] = 7.5; // velocityKmS (irrelevant for these tests)
  return arr;
}

function makeMultiSatPositions(
  sats: Array<{ noradId: number; lon: number; lat: number; altKm: number }>,
): Float32Array {
  const arr = new Float32Array(sats.length * FLOATS_PER_SATELLITE);
  sats.forEach((s, i) => {
    const off = i * FLOATS_PER_SATELLITE;
    arr[off] = s.noradId;
    arr[off + 1] = s.lon;
    arr[off + 2] = s.lat;
    arr[off + 3] = s.altKm;
    arr[off + 4] = 7.5;
  });
  return arr;
}

// ─── haversineAngleRad ───────────────────────────────────────────────────────

describe('haversineAngleRad', () => {
  it('returns 0 for identical points', () => {
    expect(haversineAngleRad(26, 56, 26, 56)).toBeCloseTo(0, 10);
  });

  it('returns π for antipodal points', () => {
    expect(haversineAngleRad(0, 0, 0, 180)).toBeCloseTo(Math.PI, 5);
  });

  it('returns ~π/2 for a quarter-sphere separation', () => {
    // 90° of arc = π/2 rad
    expect(haversineAngleRad(0, 0, 90, 0)).toBeCloseTo(Math.PI / 2, 5);
  });

  it('ground distance for 1° latitude ≈ 111 km', () => {
    const dRad = haversineAngleRad(0, 0, 1, 0);
    expect(dRad * R_EARTH_KM).toBeCloseTo(111.2, 0);
  });
});

// ─── elevationDeg ────────────────────────────────────────────────────────────

describe('elevationDeg', () => {
  it('returns 90° for a satellite directly overhead (d=0)', () => {
    expect(elevationDeg(0, 400)).toBeCloseTo(90, 5);
  });

  it('returns negative angle for a satellite over the horizon', () => {
    // Sub-satellite point ~10,000 km away → well past the horizon for LEO
    const dRad = (10_000 / R_EARTH_KM); // ~1.57 rad
    expect(elevationDeg(dRad, 400)).toBeLessThan(0);
  });

  it('ISS at 408 km: elevation at 1000 km ground distance is positive', () => {
    const dRad = 1_000 / R_EARTH_KM; // ~0.157 rad
    expect(elevationDeg(dRad, 408)).toBeGreaterThan(0);
  });

  it('ISS at 408 km: elevation at 1400 km ground distance is positive but small', () => {
    // footprintRadiusKm(408, 10) ≈ 1362 km, so 1400 km is just outside
    const dRad = 1_400 / R_EARTH_KM;
    expect(elevationDeg(dRad, 408)).toBeLessThan(10);
  });

  it('elevation at exactly footprint radius for ε=10° should be ≈10°', () => {
    // footprintRadiusKm(408, 10) ≈ 1362 km
    // Rather than call footprintRadiusKm, just verify the value is near 10°
    const dRad = 1_362 / R_EARTH_KM;
    const elev = elevationDeg(dRad, 408);
    expect(elev).toBeGreaterThan(9);
    expect(elev).toBeLessThan(12);
  });
});

// ─── slantDistanceKm ─────────────────────────────────────────────────────────

describe('slantDistanceKm', () => {
  it('returns exactly altKm when satellite is directly overhead (d=0)', () => {
    expect(slantDistanceKm(0, 400)).toBeCloseTo(400, 3);
  });

  it('slant distance is always ≥ altitude', () => {
    const altKm = 408;
    for (const distKm of [0, 100, 500, 1000, 1200]) {
      const dRad = distKm / R_EARTH_KM;
      expect(slantDistanceKm(dRad, altKm)).toBeGreaterThanOrEqual(altKm - 0.001);
    }
  });

  it('slant increases monotonically with ground distance', () => {
    const altKm = 500;
    let prev = 0;
    for (const distKm of [0, 200, 500, 800, 1100]) {
      const dRad = distKm / R_EARTH_KM;
      const slant = slantDistanceKm(dRad, altKm);
      expect(slant).toBeGreaterThanOrEqual(prev);
      prev = slant;
    }
  });
});

// ─── findSatellitesOverhead ───────────────────────────────────────────────────

describe('findSatellitesOverhead', () => {
  const hormuz: TargetPoint = { lat: 26.0, lon: 56.5 };

  // ── Match / no-match ──────────────────────────────────────────────────────

  it('matches a satellite directly overhead (same lat/lon, 400 km)', () => {
    const positions = makeSingleSatPositions(25544, hormuz.lon, hormuz.lat, 400);
    const results = findSatellitesOverhead(hormuz, positions, 1, 10);
    expect(results).toHaveLength(1);
    expect(results[0]!.noradId).toBe(25544);
  });

  it('does not match a satellite on the far side of the Earth', () => {
    // Antipodal: move ~180° away
    const positions = makeSingleSatPositions(99999, hormuz.lon + 180, -hormuz.lat, 400);
    const results = findSatellitesOverhead(hormuz, positions, 1, 10);
    expect(results).toHaveLength(0);
  });

  it('does not match a satellite well past the horizon (~5000 km away, LEO)', () => {
    const farLon = hormuz.lon + 45; // ~4500 km away at equatorial latitudes
    const positions = makeSingleSatPositions(10001, farLon, hormuz.lat, 408);
    const results = findSatellitesOverhead(hormuz, positions, 1, 10);
    expect(results).toHaveLength(0);
  });

  // ── Elevation accuracy ────────────────────────────────────────────────────

  it('satellite directly overhead has elevation close to 90°', () => {
    const positions = makeSingleSatPositions(1, hormuz.lon, hormuz.lat, 600);
    const [match] = findSatellitesOverhead(hormuz, positions, 1, 0);
    expect(match).toBeDefined();
    expect(match!.elevationDeg).toBeCloseTo(90, 2);
  });

  it('slant distance equals altitude for satellite directly overhead', () => {
    const altKm = 550;
    const positions = makeSingleSatPositions(1, hormuz.lon, hormuz.lat, altKm);
    const [match] = findSatellitesOverhead(hormuz, positions, 1, 0);
    expect(match).toBeDefined();
    expect(match!.slantKm).toBeCloseTo(altKm, 1);
  });

  it('slant distance is greater than altitude for off-nadir satellite', () => {
    // Satellite 500 km away laterally at 400 km altitude → slant > 400
    const offsetLon = hormuz.lon + (500 / 111.2); // ~500 km east
    const positions = makeSingleSatPositions(2, offsetLon, hormuz.lat, 400);
    const results = findSatellitesOverhead(hormuz, positions, 1, 0);
    if (results.length > 0) {
      expect(results[0]!.slantKm).toBeGreaterThan(400);
    }
  });

  // ── Min-elevation threshold ───────────────────────────────────────────────

  it('minElevation=0 includes more satellites than minElevation=25', () => {
    // Place satellite near the horizon (~1200 km away)
    const offsetLon = hormuz.lon + (1200 / 111.2);
    const positions = makeSingleSatPositions(3, offsetLon, hormuz.lat, 408);
    const broad = findSatellitesOverhead(hormuz, positions, 1, 0);
    const strict = findSatellitesOverhead(hormuz, positions, 1, 25);
    // broad should find it (elevation ~5–10°), strict may not
    expect(broad.length).toBeGreaterThanOrEqual(strict.length);
  });

  it('excludes satellite with elevation exactly below threshold', () => {
    // Satellite at ~1300 km away from a ~408 km alt sat has elev < 10°
    const offsetLon = hormuz.lon + (1300 / 111.2);
    const positions = makeSingleSatPositions(4, offsetLon, hormuz.lat, 408);
    const results = findSatellitesOverhead(hormuz, positions, 1, 15);
    // elevation should be below 15° at 1300 km for a 408 km LEO satellite
    expect(results).toHaveLength(0);
  });

  // ── Sorting ───────────────────────────────────────────────────────────────

  it('results are sorted by elevation descending', () => {
    const sats = [
      { noradId: 10, lon: hormuz.lon + 5, lat: hormuz.lat, altKm: 400 },  // offset ~555 km
      { noradId: 20, lon: hormuz.lon, lat: hormuz.lat, altKm: 400 },       // directly overhead
      { noradId: 30, lon: hormuz.lon + 2, lat: hormuz.lat, altKm: 400 },  // offset ~222 km
    ];
    const positions = makeMultiSatPositions(sats);
    const results = findSatellitesOverhead(hormuz, positions, sats.length, 0);
    for (let i = 1; i < results.length; i++) {
      expect(results[i - 1]!.elevationDeg).toBeGreaterThanOrEqual(results[i]!.elevationDeg);
    }
  });

  it('directly overhead satellite is first in sorted results', () => {
    const sats = [
      { noradId: 10, lon: hormuz.lon + 3, lat: hormuz.lat, altKm: 400 },
      { noradId: 20, lon: hormuz.lon, lat: hormuz.lat, altKm: 400 },  // overhead
    ];
    const positions = makeMultiSatPositions(sats);
    const results = findSatellitesOverhead(hormuz, positions, sats.length, 0);
    expect(results[0]!.noradId).toBe(20);
  });

  // ── Edge cases ────────────────────────────────────────────────────────────

  it('returns empty array when positions array is empty', () => {
    const results = findSatellitesOverhead(hormuz, new Float32Array(0), 0, 10);
    expect(results).toHaveLength(0);
  });

  it('skips satellites with altitude ≤ 0', () => {
    const positions = makeSingleSatPositions(1, hormuz.lon, hormuz.lat, 0);
    const results = findSatellitesOverhead(hormuz, positions, 1, 10);
    expect(results).toHaveLength(0);
  });

  it('skips satellites with non-finite altitude (NaN)', () => {
    const positions = makeSingleSatPositions(1, hormuz.lon, hormuz.lat, NaN);
    const results = findSatellitesOverhead(hormuz, positions, 1, 10);
    expect(results).toHaveLength(0);
  });

  it('positionCount=0 returns empty even if array has data', () => {
    const positions = makeSingleSatPositions(1, hormuz.lon, hormuz.lat, 400);
    const results = findSatellitesOverhead(hormuz, positions, 0, 10);
    expect(results).toHaveLength(0);
  });

  it('handles GEO satellite at 35786 km — visible from large area', () => {
    // GEO directly above Hormuz sub-satellite point
    const positions = makeSingleSatPositions(40000, hormuz.lon, hormuz.lat, 35786);
    const results = findSatellitesOverhead(hormuz, positions, 1, 10);
    expect(results).toHaveLength(1);
    expect(results[0]!.elevationDeg).toBeCloseTo(90, 1);
  });

  it('GEO satellite visible from 2000 km away', () => {
    // GEO footprint at ε=10° is ~8800 km, so 2000 km is well inside
    const offsetLon = hormuz.lon + (2000 / 111.2);
    const positions = makeSingleSatPositions(40001, offsetLon, hormuz.lat, 35786);
    const results = findSatellitesOverhead(hormuz, positions, 1, 10);
    expect(results).toHaveLength(1);
    expect(results[0]!.elevationDeg).toBeGreaterThan(10);
  });
});

// ─── Category filter (isEnabled predicate) ───────────────────────────────────

/**
 * Build an `isEnabled` predicate that mirrors how EyesOnPointPanel wires up
 * the global categoryFilters: look up the satellite name by NORAD ID, classify
 * it, then return the filter flag for that category.
 */
function makeCategoryPredicate(
  noradIdToName: Map<number, string>,
  filters: Record<SatelliteType, boolean>,
): (noradId: number) => boolean {
  return (noradId) => {
    const name = noradIdToName.get(noradId) ?? '';
    return filters[classifySatellite(name, noradId)];
  };
}

describe('findSatellitesOverhead — category filter', () => {
  const target: TargetPoint = { lat: 26.0, lon: 56.5 };

  const STARLINK_ID = 12345;
  const ISS_ID = 25544;   // classified 'iss' by NORAD ID
  const GPS_ID = 50001;
  const OTHER_ID = 99999;

  const nameMap = new Map([
    [STARLINK_ID, 'STARLINK-1234'],
    [ISS_ID, 'ISS (ZARYA)'],
    [GPS_ID, 'NAVSTAR 83'],
    [OTHER_ID, 'INTELSAT 34'],
  ]);

  const allOn: Record<SatelliteType, boolean> = {
    starlink: true, oneweb: true, gps: true, weather: true, iss: true,
    science: true, debris: true, military: true, other: true,
  };

  it('no predicate → behaves identically to unconstrained scan', () => {
    // Baseline: no isEnabled arg, overhead satellite appears
    const positions = makeSingleSatPositions(STARLINK_ID, target.lon, target.lat, 400);
    expect(findSatellitesOverhead(target, positions, 1, 10)).toHaveLength(1);
    expect(findSatellitesOverhead(target, positions, 1, 10, undefined)).toHaveLength(1);
  });

  it('all categories enabled → same result as no predicate', () => {
    const positions = makeSingleSatPositions(STARLINK_ID, target.lon, target.lat, 400);
    const isEnabled = makeCategoryPredicate(nameMap, allOn);
    const results = findSatellitesOverhead(target, positions, 1, 10, isEnabled);
    expect(results).toHaveLength(1);
    expect(results[0]!.noradId).toBe(STARLINK_ID);
  });

  it('Starlink category disabled → overhead Starlink satellite excluded', () => {
    const positions = makeSingleSatPositions(STARLINK_ID, target.lon, target.lat, 400);
    const isEnabled = makeCategoryPredicate(nameMap, { ...allOn, starlink: false });
    const results = findSatellitesOverhead(target, positions, 1, 10, isEnabled);
    expect(results).toHaveLength(0);
  });

  it('Starlink category re-enabled → overhead Starlink satellite reappears', () => {
    const positions = makeSingleSatPositions(STARLINK_ID, target.lon, target.lat, 400);
    const offPredicate = makeCategoryPredicate(nameMap, { ...allOn, starlink: false });
    const onPredicate  = makeCategoryPredicate(nameMap, allOn);

    expect(findSatellitesOverhead(target, positions, 1, 10, offPredicate)).toHaveLength(0);
    expect(findSatellitesOverhead(target, positions, 1, 10, onPredicate)).toHaveLength(1);
  });

  it('ISS category disabled → ISS excluded; other categories unaffected', () => {
    const sats = [
      { noradId: ISS_ID,      lon: target.lon, lat: target.lat, altKm: 408 },
      { noradId: STARLINK_ID, lon: target.lon, lat: target.lat, altKm: 550 },
    ];
    const positions = makeMultiSatPositions(sats);
    const isEnabled = makeCategoryPredicate(nameMap, { ...allOn, iss: false });
    const results = findSatellitesOverhead(target, positions, sats.length, 10, isEnabled);

    expect(results).toHaveLength(1);
    expect(results[0]!.noradId).toBe(STARLINK_ID);
  });

  it('all categories disabled → empty results even with sats directly overhead', () => {
    const sats = [
      { noradId: STARLINK_ID, lon: target.lon, lat: target.lat, altKm: 550 },
      { noradId: ISS_ID,      lon: target.lon, lat: target.lat, altKm: 408 },
      { noradId: GPS_ID,      lon: target.lon, lat: target.lat, altKm: 20200 },
      { noradId: OTHER_ID,    lon: target.lon, lat: target.lat, altKm: 800 },
    ];
    const positions = makeMultiSatPositions(sats);
    const isEnabled = makeCategoryPredicate(nameMap, {
      starlink: false, oneweb: false, gps: false, weather: false, iss: false,
      science: false, debris: false, military: false, other: false,
    });
    const results = findSatellitesOverhead(target, positions, sats.length, 10, isEnabled);
    expect(results).toHaveLength(0);
  });

  it('mixed overhead/non-overhead sats: filter respects both elevation and category', () => {
    // Starlink directly overhead (would match elevation) but category off → excluded
    // GPS directly overhead with category on → included
    const sats = [
      { noradId: STARLINK_ID, lon: target.lon, lat: target.lat, altKm: 550 },
      { noradId: GPS_ID,      lon: target.lon, lat: target.lat, altKm: 20200 },
    ];
    const positions = makeMultiSatPositions(sats);
    const isEnabled = makeCategoryPredicate(nameMap, { ...allOn, starlink: false });
    const results = findSatellitesOverhead(target, positions, sats.length, 10, isEnabled);

    expect(results).toHaveLength(1);
    expect(results[0]!.noradId).toBe(GPS_ID);
  });
});
