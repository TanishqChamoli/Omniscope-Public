// @vitest-environment node
/**
 * Unit tests for the pure fly-to height helpers (src/lib/search/geo.ts).
 */
import { describe, expect, it } from 'vitest';
import {
  heightForBbox,
  heightForPlace,
  satelliteFlyHeight,
  DEFAULT_PLACE_HEIGHT_M,
} from '../geo';
import type { PlaceResult } from '../types';

describe('heightForBbox', () => {
  it('scales with the larger span (a bigger box flies higher)', () => {
    const small = heightForBbox([51.4, 51.6, -0.2, 0.0]); // ~0.2° tall
    const large = heightForBbox([40, 45, -75, -70]); // ~5° tall
    expect(large).toBeGreaterThan(small);
  });

  it('clamps tiny boxes up to the minimum height', () => {
    const h = heightForBbox([0, 0.00001, 0, 0.00001]);
    expect(h).toBeGreaterThanOrEqual(5_000);
  });

  it('clamps huge boxes down to the maximum height', () => {
    const h = heightForBbox([-85, 85, -179, 179]);
    expect(h).toBeLessThanOrEqual(20_000_000);
  });

  it('shrinks the longitude contribution at high latitude (cos scaling)', () => {
    // Same 10°-wide lon span; the high-latitude box should not fly higher
    // than the equatorial one (its degrees of longitude are narrower).
    const equator = heightForBbox([0, 0.1, 0, 10]);
    const highLat = heightForBbox([70, 70.1, 0, 10]);
    expect(highLat).toBeLessThanOrEqual(equator);
  });
});

describe('heightForPlace', () => {
  const base: Omit<PlaceResult, 'bbox'> = {
    kind: 'place',
    id: '1',
    label: 'Somewhere',
    lat: 10,
    lon: 20,
  };

  it('fits the bounding box when present', () => {
    const withBox: PlaceResult = { ...base, bbox: [40, 45, -75, -70] };
    expect(heightForPlace(withBox)).toBe(heightForBbox(withBox.bbox!));
  });

  it('uses the default height for a box-less point', () => {
    expect(heightForPlace(base)).toBe(DEFAULT_PLACE_HEIGHT_M);
  });
});

describe('satelliteFlyHeight', () => {
  it('is roughly twice the orbital altitude for high orbits', () => {
    // 20,000 km (MEO, e.g. GPS): 2× altitude (40,000 km) clears the 1500 km
    // floor, so the result tracks the orbit rather than the floor.
    expect(satelliteFlyHeight(20_000)).toBe(20_000 * 2 * 1000);
  });

  it('applies a floor so very low altitudes stay framed', () => {
    expect(satelliteFlyHeight(100)).toBe(1500 * 1000);
    expect(satelliteFlyHeight(0)).toBe(1500 * 1000);
  });
});
