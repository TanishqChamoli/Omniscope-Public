import { describe, it, expect } from 'vitest';
import { footprintRadiusKm, DEFAULT_ELEVATION_DEG } from './footprint';

const R_EARTH_KM = 6371;

describe('footprintRadiusKm', () => {
  it('defaults to the 10° operational-standard elevation', () => {
    expect(DEFAULT_ELEVATION_DEG).toBe(10);
    // Calling with no elevation arg must exactly equal calling with 10° explicitly.
    expect(footprintRadiusKm(408)).toBe(footprintRadiusKm(408, 10));
  });

  it('returns ~1362 km for the ISS @ 408km at ε=10° (useful coverage)', () => {
    expect(footprintRadiusKm(408)).toBeGreaterThan(1330);
    expect(footprintRadiusKm(408)).toBeLessThan(1390);
  });

  it('returns ~2222 km for the ISS @ 408km at ε=0° (geometric horizon)', () => {
    expect(footprintRadiusKm(408, 0)).toBeGreaterThan(2180);
    expect(footprintRadiusKm(408, 0)).toBeLessThan(2260);
  });

  it('GEO @ 35786km useful coverage is ~34% of Earth surface (large but not maximal)', () => {
    const r = footprintRadiusKm(35786);
    // Spherical-cap surface-area fraction: (1 - cos(λ)) / 2, where λ is the
    // geocentric central angle (r / R_earth). This is the "% of Earth" metric.
    const lambdaRad = r / R_EARTH_KM;
    const surfaceFraction = (1 - Math.cos(lambdaRad)) / 2;
    expect(surfaceFraction).toBeGreaterThan(0.32);
    expect(surfaceFraction).toBeLessThan(0.36);
  });

  it('GEO @ 35786km at ε=0° covers ~42% of Earth surface (geometric horizon)', () => {
    const r = footprintRadiusKm(35786, 0);
    const lambdaRad = r / R_EARTH_KM;
    const surfaceFraction = (1 - Math.cos(lambdaRad)) / 2;
    expect(surfaceFraction).toBeGreaterThan(0.40);
    expect(surfaceFraction).toBeLessThan(0.44);
  });

  it('useful coverage (ε=10°) is always smaller than geometric horizon (ε=0°)', () => {
    for (const alt of [408, 550, 1200, 20200, 35786]) {
      expect(footprintRadiusKm(alt, 10)).toBeLessThan(footprintRadiusKm(alt, 0));
    }
  });

  it('higher elevation thresholds yield smaller footprints', () => {
    expect(footprintRadiusKm(408, 30)).toBeLessThan(footprintRadiusKm(408, 10));
    expect(footprintRadiusKm(408, 10)).toBeLessThan(footprintRadiusKm(408, 0));
  });

  it('returns 0 for non-positive altitude (no NaN)', () => {
    expect(footprintRadiusKm(0)).toBe(0);
    expect(footprintRadiusKm(-100)).toBe(0);
  });

  it('returns 0 for non-finite altitude (NaN / Infinity guard)', () => {
    expect(footprintRadiusKm(NaN)).toBe(0);
    expect(footprintRadiusKm(Infinity)).toBe(0);
    expect(footprintRadiusKm(-Infinity)).toBe(0);
  });

  it('never produces NaN across a wide altitude range', () => {
    for (let alt = 1; alt <= 40000; alt += 137) {
      expect(Number.isNaN(footprintRadiusKm(alt))).toBe(false);
    }
  });
});
