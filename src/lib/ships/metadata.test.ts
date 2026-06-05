import { describe, it, expect } from 'vitest';
import {
  navStatusLabel,
  midCountry,
  flagEmoji,
  cardinalDirection,
  shipTypeDisplay,
  activityFromSpeed,
  haversineKm,
  trackDistanceKm,
  trackDistanceKmSane,
  MAX_SHIP_SPEED_KN,
  knotsToKmh,
} from './metadata';
import type { TrackPoint } from '@/store/useShipsStore';

describe('navStatusLabel', () => {
  it('maps known codes', () => {
    expect(navStatusLabel(0)).toBe('Under way using engine');
    expect(navStatusLabel(1)).toBe('At anchor');
    expect(navStatusLabel(5)).toBe('Moored');
    expect(navStatusLabel(8)).toBe('Under way sailing');
  });
  it('falls back for unknown codes', () => {
    expect(navStatusLabel(99)).toBe('Unknown (99)');
  });
});

describe('midCountry', () => {
  it('resolves US MIDs (366-369)', () => {
    expect(midCountry('366123456')?.code).toBe('US');
    expect(midCountry('369999999')?.code).toBe('US');
  });
  it('resolves the LOCAR LH XVIII MMSI (710 = Brazil)', () => {
    expect(midCountry('710011810')).toEqual({ code: 'BR', name: 'Brazil' });
  });
  it('resolves UK and China', () => {
    expect(midCountry('232000000')?.code).toBe('GB');
    expect(midCountry('412000000')?.code).toBe('CN');
  });
  it('returns null for an unknown MID', () => {
    expect(midCountry('999000000')).toBeNull();
  });
  it('returns null for a too-short MMSI', () => {
    expect(midCountry('12')).toBeNull();
  });
});

describe('flagEmoji', () => {
  it('builds a flag from an ISO2 code', () => {
    expect(flagEmoji('US')).toBe('🇺🇸');
    expect(flagEmoji('BR')).toBe('🇧🇷');
    expect(flagEmoji('GB')).toBe('🇬🇧');
  });
  it('returns a neutral flag for invalid input', () => {
    expect(flagEmoji('XYZ')).toBe('🏳️');
  });
});

describe('cardinalDirection', () => {
  it('maps the 8 principal bearings', () => {
    expect(cardinalDirection(0)).toBe('N');
    expect(cardinalDirection(45)).toBe('NE');
    expect(cardinalDirection(90)).toBe('E');
    expect(cardinalDirection(135)).toBe('SE');
    expect(cardinalDirection(180)).toBe('S');
    expect(cardinalDirection(225)).toBe('SW');
    expect(cardinalDirection(270)).toBe('W');
    expect(cardinalDirection(315)).toBe('NW');
  });
  it('wraps 360 back to N and normalizes negatives', () => {
    expect(cardinalDirection(360)).toBe('N');
    expect(cardinalDirection(-45)).toBe('NW');
  });
});

describe('shipTypeDisplay', () => {
  it('labels classified types', () => {
    expect(shipTypeDisplay('cargo').label).toBe('Cargo');
    expect(shipTypeDisplay('fishing').label).toBe('Fishing');
  });
  it('collapses "other" to Unknown', () => {
    expect(shipTypeDisplay('other').label).toBe('Unknown');
  });
});

describe('activityFromSpeed', () => {
  it('classifies speed buckets', () => {
    expect(activityFromSpeed(0).label).toBe('Anchored');
    expect(activityFromSpeed(0.4).label).toBe('Anchored');
    expect(activityFromSpeed(1).label).toBe('Maneuvering');
    expect(activityFromSpeed(8).label).toBe('Cruising');
    expect(activityFromSpeed(20).label).toBe('Fast transit');
  });
});

describe('haversineKm / trackDistanceKm', () => {
  it('measures a known distance (approx)', () => {
    // London → Paris ≈ 343 km
    const d = haversineKm(51.5074, -0.1278, 48.8566, 2.3522);
    expect(d).toBeGreaterThan(330);
    expect(d).toBeLessThan(360);
  });
  it('sums a multi-leg track', () => {
    const pts: TrackPoint[] = [
      { lat: 0, lon: 0, t: 1 },
      { lat: 0, lon: 1, t: 2 },
      { lat: 0, lon: 2, t: 3 },
    ];
    const total = trackDistanceKm(pts);
    const single = haversineKm(0, 0, 0, 1);
    expect(total).toBeCloseTo(single * 2, 1);
  });
  it('returns 0 for a single-point track', () => {
    expect(trackDistanceKm([{ lat: 1, lon: 1, t: 1 }])).toBe(0);
  });
});

describe('knotsToKmh', () => {
  it('converts knots to km/h', () => {
    expect(knotsToKmh(10)).toBeCloseTo(18.52, 2);
  });
});

describe('trackDistanceKmSane', () => {
  it('passes all segments through when speeds are reasonable', () => {
    // Two legs each ~111 km apart, 4 hours elapsed → ~27.8 km/h ≈ 15 kn — well under 60 kn.
    const pts: TrackPoint[] = [
      { lat: 0, lon: 0, t: 0 },
      { lat: 0, lon: 1, t: 2 * 3_600_000 },  // 2 h
      { lat: 0, lon: 2, t: 4 * 3_600_000 },  // 4 h
    ];
    const { distanceKm, validSegments, rejectedSegments } = trackDistanceKmSane(pts);
    const expected = trackDistanceKm(pts);
    expect(distanceKm).toBeCloseTo(expected, 2);
    expect(validSegments).toBe(2);
    expect(rejectedSegments).toBe(0);
  });

  it('rejects a segment whose implied speed exceeds maxSpeedKn', () => {
    // Haifa (~32.823°N 34.999°E) → Dead Sea region (~31.717°N 35.999°E) in 1 minute
    // ≈ 188 km in 1/60 h → ~6 000+ kn — clear spoofing artifact (mirrors CROWN IRIS case).
    const HAIFA:    TrackPoint = { lat: 32.823, lon: 34.999, t: 0 };
    const DEAD_SEA: TrackPoint = { lat: 31.717, lon: 35.999, t: 60_000 };  // +1 min
    const HAIFA2:   TrackPoint = { lat: 32.820, lon: 34.995, t: 120_000 }; // +2 min (return jump)

    const { distanceKm, validSegments, rejectedSegments } = trackDistanceKmSane([HAIFA, DEAD_SEA, HAIFA2]);
    // Both segments are impossible — distance should be 0 and both rejected.
    expect(distanceKm).toBe(0);
    expect(validSegments).toBe(0);
    expect(rejectedSegments).toBe(2);
  });

  it('rejects a segment with non-positive time delta', () => {
    const pts: TrackPoint[] = [
      { lat: 0, lon: 0, t: 1000 },
      { lat: 0, lon: 1, t: 1000 }, // same timestamp → dtH = 0
    ];
    const { validSegments, rejectedSegments } = trackDistanceKmSane(pts);
    expect(validSegments).toBe(0);
    expect(rejectedSegments).toBe(1);
  });

  it('handles a single-point track with zero distance and zero segments', () => {
    const { distanceKm, validSegments, rejectedSegments } = trackDistanceKmSane([{ lat: 1, lon: 1, t: 0 }]);
    expect(distanceKm).toBe(0);
    expect(validSegments).toBe(0);
    expect(rejectedSegments).toBe(0);
  });

  it('respects a custom maxSpeedKn override', () => {
    // A segment covering ~111 km in 2 h ≈ 30 kn.  With a 20 kn cap it should be rejected.
    const pts: TrackPoint[] = [
      { lat: 0, lon: 0, t: 0 },
      { lat: 0, lon: 1, t: 2 * 3_600_000 },
    ];
    const tight = trackDistanceKmSane(pts, 20);
    expect(tight.rejectedSegments).toBe(1);
    expect(tight.validSegments).toBe(0);

    const loose = trackDistanceKmSane(pts, 60);
    expect(loose.validSegments).toBe(1);
    expect(loose.rejectedSegments).toBe(0);
  });

  it('MAX_SHIP_SPEED_KN is exported and equals 60', () => {
    expect(MAX_SHIP_SPEED_KN).toBe(60);
  });
});
