// @vitest-environment node
/**
 * Unit tests for the draw-tool geometry (src/lib/draw/geometry.ts).
 *
 * Pure functions, no Cesium / DOM — runs in the Node environment. Covers the
 * MEASURE math (haversine distance, bearing, path aggregation) and the TRIPWIRE
 * math (segment intersection true/false cases + crossing-direction classification).
 */
import { describe, it, expect } from 'vitest';
import {
  haversineKm,
  distanceKm,
  kmToNm,
  bearingDeg,
  cardinal8,
  pathDistanceKm,
  pathSegments,
  greatCircleKm,
  unwrapLon,
  segmentsIntersect,
  classifyCrossingSide,
  crossingHeadingDeg,
  pointInPolygon,
  pointInRing,
  ringCentroid,
  type LatLon,
} from '../geometry';

const ll = (lat: number, lon: number): LatLon => ({ lat, lon });

// ─── Distance ────────────────────────────────────────────────────────────────

describe('haversineKm', () => {
  it('is zero for identical points', () => {
    expect(haversineKm(40, -74, 40, -74)).toBe(0);
  });

  it('measures ~111.19 km for 1° of latitude at the equator', () => {
    expect(haversineKm(0, 0, 1, 0)).toBeCloseTo(111.19, 1);
  });

  it('measures ~111.19 km for 1° of longitude at the equator', () => {
    expect(haversineKm(0, 0, 0, 1)).toBeCloseTo(111.19, 1);
  });

  it('shrinks a degree of longitude with latitude (cos 60° ≈ 0.5)', () => {
    expect(haversineKm(60, 0, 60, 1)).toBeCloseTo(111.19 * 0.5, 0);
  });

  it('is symmetric', () => {
    expect(haversineKm(10, 20, -30, 45)).toBeCloseTo(haversineKm(-30, 45, 10, 20), 9);
  });

  it('distanceKm overload matches the scalar form', () => {
    expect(distanceKm(ll(0, 0), ll(1, 1))).toBeCloseTo(haversineKm(0, 0, 1, 1), 9);
  });
});

describe('kmToNm', () => {
  it('converts via the exact 1.852 km/nm factor', () => {
    expect(kmToNm(1.852)).toBeCloseTo(1, 9);
  });

  it('makes 1° of latitude ≈ 60 nm', () => {
    expect(kmToNm(haversineKm(0, 0, 1, 0))).toBeCloseTo(60, 0);
  });
});

// ─── Bearing ─────────────────────────────────────────────────────────────────

describe('bearingDeg', () => {
  it('is 0° due north', () => {
    expect(bearingDeg(0, 0, 1, 0)).toBeCloseTo(0, 6);
  });

  it('is 90° due east', () => {
    expect(bearingDeg(0, 0, 0, 1)).toBeCloseTo(90, 6);
  });

  it('is 180° due south', () => {
    expect(bearingDeg(0, 0, -1, 0)).toBeCloseTo(180, 6);
  });

  it('is 270° due west', () => {
    expect(bearingDeg(0, 0, 0, -1)).toBeCloseTo(270, 6);
  });

  it('always returns a value in [0, 360)', () => {
    const b = bearingDeg(51.5, -0.12, 40.7, -74.0); // London → New York (NW-ish)
    expect(b).toBeGreaterThanOrEqual(0);
    expect(b).toBeLessThan(360);
    expect(b).toBeGreaterThan(270); // heads west-northwest
  });
});

describe('cardinal8', () => {
  it('maps the principal winds', () => {
    expect(cardinal8(0)).toBe('N');
    expect(cardinal8(90)).toBe('E');
    expect(cardinal8(180)).toBe('S');
    expect(cardinal8(270)).toBe('W');
    expect(cardinal8(45)).toBe('NE');
    expect(cardinal8(315)).toBe('NW');
  });

  it('wraps 360° back to N and rounds to the nearest wind', () => {
    expect(cardinal8(360)).toBe('N');
    expect(cardinal8(359)).toBe('N');
    expect(cardinal8(44)).toBe('NE');
  });

  it('normalises negative bearings', () => {
    expect(cardinal8(-90)).toBe('W');
  });
});

// ─── Path aggregation (MEASURE) ──────────────────────────────────────────────

describe('pathDistanceKm', () => {
  it('is 0 for fewer than two points', () => {
    expect(pathDistanceKm([])).toBe(0);
    expect(pathDistanceKm([ll(0, 0)])).toBe(0);
  });

  it('sums the legs of a path', () => {
    const path = [ll(0, 0), ll(0, 1), ll(1, 1)];
    const expected = haversineKm(0, 0, 0, 1) + haversineKm(0, 1, 1, 1);
    expect(pathDistanceKm(path)).toBeCloseTo(expected, 9);
  });
});

describe('pathSegments', () => {
  it('is empty for fewer than two points', () => {
    expect(pathSegments([ll(5, 5)])).toEqual([]);
  });

  it('produces one leg per consecutive pair with length + bearing', () => {
    const segs = pathSegments([ll(0, 0), ll(1, 0), ll(1, 1)]);
    expect(segs).toHaveLength(2);
    expect(segs[0]!.bearing).toBeCloseTo(0, 4); // north
    expect(segs[0]!.km).toBeCloseTo(111.19, 1);
    expect(segs[1]!.bearing).toBeCloseTo(90, 1); // east-ish
  });
});

describe('greatCircleKm', () => {
  it('is the direct first→last chord, not the summed path', () => {
    // Detour via (0,1) then back down to (0,0.5): summed path > direct chord.
    const path = [ll(0, 0), ll(0, 1), ll(0, 0.5)];
    const direct = greatCircleKm(path);
    expect(direct).toBeCloseTo(haversineKm(0, 0, 0, 0.5), 9);
    expect(pathDistanceKm(path)).toBeGreaterThan(direct);
  });
});

// ─── Longitude unwrapping ────────────────────────────────────────────────────

describe('unwrapLon', () => {
  it('leaves nearby longitudes unchanged', () => {
    expect(unwrapLon(10, 12)).toBe(12);
  });

  it('unwraps across the antimeridian to stay within 180° of the reference', () => {
    // Reference just west of +180; a point just east of −180 is "next door".
    expect(unwrapLon(179, -179)).toBeCloseTo(181, 9);
    expect(unwrapLon(-179, 179)).toBeCloseTo(-181, 9);
  });
});

// ─── Segment intersection (TRIPWIRE) ─────────────────────────────────────────

describe('segmentsIntersect', () => {
  // Horizontal wire along the equator from lon −1 to lon +1.
  const wireA = ll(0, -1);
  const wireB = ll(0, 1);

  it('detects a clean perpendicular crossing', () => {
    expect(segmentsIntersect(ll(-1, 0), ll(1, 0), wireA, wireB)).toBe(true);
  });

  it('returns false when the mover stays north of the wire', () => {
    expect(segmentsIntersect(ll(1, 0), ll(2, 0), wireA, wireB)).toBe(false);
  });

  it('returns false for parallel (non-touching) segments', () => {
    expect(segmentsIntersect(ll(1, -1), ll(1, 1), wireA, wireB)).toBe(false);
  });

  it('returns false when segments are disjoint and offset', () => {
    expect(segmentsIntersect(ll(5, 5), ll(6, 6), wireA, wireB)).toBe(false);
  });

  it('detects an endpoint touching the wire (T-junction)', () => {
    expect(segmentsIntersect(ll(0, 0), ll(2, 0), wireA, wireB)).toBe(true);
  });

  it('is order-independent (swap the two segments)', () => {
    expect(segmentsIntersect(wireA, wireB, ll(-1, 0), ll(1, 0))).toBe(true);
  });

  it('handles a crossing near the ±180° antimeridian', () => {
    // Wire spanning the seam from lon 179 to lon −179 (i.e. across 180°),
    // mover heading north through lon 180.
    const seamA = ll(0, 179);
    const seamB = ll(0, -179);
    expect(segmentsIntersect(ll(-1, 180), ll(1, 180), seamA, seamB)).toBe(true);
    // A mover well away from the seam does not cross.
    expect(segmentsIntersect(ll(-1, 100), ll(1, 100), seamA, seamB)).toBe(false);
  });
});

// ─── Crossing direction (TRIPWIRE) ───────────────────────────────────────────

describe('classifyCrossingSide', () => {
  // Eastward wire along the equator: left = north, right = south.
  const wireA = ll(0, -1);
  const wireB = ll(0, 1);

  it('classifies south→north as right→left (RL)', () => {
    expect(classifyCrossingSide(wireA, wireB, ll(-1, 0), ll(1, 0))).toBe('RL');
  });

  it('classifies north→south as left→right (LR)', () => {
    expect(classifyCrossingSide(wireA, wireB, ll(1, 0), ll(-1, 0))).toBe('LR');
  });

  it('returns null when both samples are on the same side', () => {
    expect(classifyCrossingSide(wireA, wireB, ll(1, 0), ll(2, 0))).toBeNull();
  });

  it('flips when the wire direction is reversed', () => {
    // Westward wire: left = south, right = north → south→north becomes LR.
    expect(classifyCrossingSide(wireB, wireA, ll(-1, 0), ll(1, 0))).toBe('LR');
  });
});

describe('crossingHeadingDeg', () => {
  // Eastward wire (bearing ≈ 90°): right normal = south (180°), left normal = north (0°).
  const wireA = ll(0, -1);
  const wireB = ll(0, 1);

  it('points an LR crosser toward the right normal (southbound)', () => {
    expect(cardinal8(crossingHeadingDeg(wireA, wireB, 'LR'))).toBe('S');
  });

  it('points an RL crosser toward the left normal (northbound)', () => {
    expect(cardinal8(crossingHeadingDeg(wireA, wireB, 'RL'))).toBe('N');
  });
});

// ─── Point-in-polygon (GEOFENCE) ─────────────────────────────────────────────

describe('pointInPolygon', () => {
  // Unit square spanning lat/lon 0…10.
  const square: LatLon[] = [ll(0, 0), ll(0, 10), ll(10, 10), ll(10, 0)];

  it('returns true for a point clearly inside', () => {
    expect(pointInPolygon(5, 5, square)).toBe(true);
  });

  it('returns false for a point clearly outside', () => {
    expect(pointInPolygon(20, 20, square)).toBe(false);
    expect(pointInPolygon(5, -5, square)).toBe(false);
    expect(pointInPolygon(-1, 5, square)).toBe(false);
  });

  it('returns false for a degenerate ring (< 3 vertices)', () => {
    expect(pointInPolygon(5, 5, [ll(0, 0), ll(0, 10)])).toBe(false);
    expect(pointInPolygon(5, 5, [])).toBe(false);
  });

  it('resolves points just inside vs just outside an edge', () => {
    // The left edge is lon = 0; nudging across it flips membership.
    expect(pointInPolygon(5, 0.001, square)).toBe(true);
    expect(pointInPolygon(5, -0.001, square)).toBe(false);
    // The right edge is lon = 10.
    expect(pointInPolygon(5, 9.999, square)).toBe(true);
    expect(pointInPolygon(5, 10.001, square)).toBe(false);
  });

  it('handles a concave (arrow-shaped) polygon', () => {
    // Left-pointing arrowhead in (lon=x, lat=y): tip at x=0, notch on the right
    // between (4,2)→(2,0)→(4,-2). Points are given as ll(lat, lon).
    const arrow: LatLon[] = [ll(0, 0), ll(2, 4), ll(0, 2), ll(-2, 4)];
    expect(pointInPolygon(0, 1, arrow)).toBe(true); // body of the arrow → inside
    expect(pointInPolygon(0, 3, arrow)).toBe(false); // inside the right notch → outside
  });

  it('handles a zone straddling the ±180° antimeridian', () => {
    // 4° box from lon 178 to −178 (i.e. across the seam), lat −2…2.
    const seamBox: LatLon[] = [ll(-2, 178), ll(2, 178), ll(2, -178), ll(-2, -178)];
    expect(pointInPolygon(0, 180, seamBox)).toBe(true); // right on the seam → inside
    expect(pointInPolygon(0, 179, seamBox)).toBe(true);
    expect(pointInPolygon(0, -179, seamBox)).toBe(true);
    expect(pointInPolygon(0, 0, seamBox)).toBe(false); // far side of the planet → outside
  });

  it('pointInRing overload matches the scalar form', () => {
    expect(pointInRing(ll(5, 5), square)).toBe(pointInPolygon(5, 5, square));
    expect(pointInRing(ll(50, 50), square)).toBe(pointInPolygon(50, 50, square));
  });
});

// ─── Entity-convention containment (GEOFENCE detection guard) ─────────────────

describe('pointInPolygon with real entity coordinate conventions', () => {
  // A monitored box: lat 25…27, lon 55…57 (≈ the lower Persian Gulf).
  const zone: LatLon[] = [ll(25, 55), ll(25, 57), ll(27, 57), ll(27, 55)];

  // Aircraft carry `latitude` / `longitude` (OpenSky convention); the watcher
  // passes a.latitude as `lat` and a.longitude as `lon`.
  const aircraftInside = { icao24: 'abc123', callsign: 'UAL1', latitude: 26, longitude: 56 };
  const aircraftOutside = { icao24: 'def456', callsign: 'BAW2', latitude: 26, longitude: 50 };

  // Ships carry `lat` / `lon` (AIS convention); the watcher passes s.lat / s.lon.
  const shipInside = { mmsi: '111', name: 'Boaty', lat: 25.5, lon: 56.5 };
  const shipOutside = { mmsi: '222', name: 'Floaty', lat: 30, lon: 56 };

  it('contains an aircraft inside via its latitude/longitude fields', () => {
    expect(pointInPolygon(aircraftInside.latitude, aircraftInside.longitude, zone)).toBe(true);
  });

  it('excludes an aircraft outside via its latitude/longitude fields', () => {
    expect(pointInPolygon(aircraftOutside.latitude, aircraftOutside.longitude, zone)).toBe(false);
  });

  it('contains a ship inside via its lat/lon fields', () => {
    expect(pointInPolygon(shipInside.lat, shipInside.lon, zone)).toBe(true);
  });

  it('excludes a ship outside via its lat/lon fields', () => {
    expect(pointInPolygon(shipOutside.lat, shipOutside.lon, zone)).toBe(false);
  });

  it('depends on (lat, lon) argument order — swapping the ship fields misses the zone', () => {
    // Guards the classic detection bug: passing lon where lat is expected.
    // Correct order is inside; the swapped order (lat=56.5, lon=25.5) is outside.
    expect(pointInPolygon(shipInside.lat, shipInside.lon, zone)).toBe(true);
    expect(pointInPolygon(shipInside.lon, shipInside.lat, zone)).toBe(false);
  });
});

describe('ringCentroid', () => {
  it('is the vertex mean of a square', () => {
    const square: LatLon[] = [ll(0, 0), ll(0, 10), ll(10, 10), ll(10, 0)];
    expect(ringCentroid(square)).toEqual({ lat: 5, lon: 5 });
  });

  it('returns origin for an empty ring', () => {
    expect(ringCentroid([])).toEqual({ lat: 0, lon: 0 });
  });

  it('lands inside a convex ring', () => {
    const tri: LatLon[] = [ll(0, 0), ll(0, 6), ll(6, 3)];
    const c = ringCentroid(tri);
    expect(pointInRing(c, tri)).toBe(true);
  });
});
