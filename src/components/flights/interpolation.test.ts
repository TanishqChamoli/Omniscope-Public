import { describe, it, expect } from 'vitest';
import { predictPosition, type PositionSnapshot } from './interpolation';

describe('predictPosition', () => {
  const baseSnapshot: PositionSnapshot = {
    latitude: 48.8566,
    longitude: 2.3522,
    altitude: 10000,
    velocity: 250,
    heading: 90,
    verticalRate: 0,
    timestamp: 1000000,
  };

  it('returns original position when elapsed time is zero', () => {
    const result = predictPosition(baseSnapshot, 1000000);
    expect(result.latitude).toBe(48.8566);
    expect(result.longitude).toBe(2.3522);
    expect(result.altitude).toBe(10000);
  });

  it('returns original position when elapsed time is negative', () => {
    const result = predictPosition(baseSnapshot, 999000);
    expect(result.latitude).toBe(48.8566);
    expect(result.longitude).toBe(2.3522);
  });

  it('returns original position when velocity is null', () => {
    const noVelocity: PositionSnapshot = { ...baseSnapshot, velocity: null };
    const result = predictPosition(noVelocity, 1010000);
    expect(result.latitude).toBe(48.8566);
    expect(result.longitude).toBe(2.3522);
  });

  it('returns original position when velocity is zero', () => {
    const zeroVelocity: PositionSnapshot = { ...baseSnapshot, velocity: 0 };
    const result = predictPosition(zeroVelocity, 1010000);
    expect(result.latitude).toBe(48.8566);
    expect(result.longitude).toBe(2.3522);
  });

  it('returns original position when heading is null', () => {
    const noHeading: PositionSnapshot = { ...baseSnapshot, heading: null };
    const result = predictPosition(noHeading, 1010000);
    expect(result.latitude).toBe(48.8566);
    expect(result.longitude).toBe(2.3522);
  });

  it('stops extrapolation after MAX_EXTRAPOLATION_S (30s)', () => {
    const result = predictPosition(baseSnapshot, 1000000 + 31000);
    expect(result.latitude).toBe(48.8566);
    expect(result.longitude).toBe(2.3522);
  });

  it('moves position eastward for heading=90', () => {
    // 10 seconds at 250 m/s heading east = ~2500m eastward
    const result = predictPosition(baseSnapshot, 1000000 + 10000);
    expect(result.latitude).toBeCloseTo(48.8566, 2);
    expect(result.longitude).toBeGreaterThan(2.3522);
  });

  it('moves position northward for heading=0', () => {
    const northSnapshot: PositionSnapshot = { ...baseSnapshot, heading: 0 };
    const result = predictPosition(northSnapshot, 1000000 + 10000);
    expect(result.latitude).toBeGreaterThan(48.8566);
    expect(result.longitude).toBeCloseTo(2.3522, 3);
  });

  it('moves position southward for heading=180', () => {
    const southSnapshot: PositionSnapshot = { ...baseSnapshot, heading: 180 };
    const result = predictPosition(southSnapshot, 1000000 + 10000);
    expect(result.latitude).toBeLessThan(48.8566);
    expect(result.longitude).toBeCloseTo(2.3522, 3);
  });

  it('adjusts altitude with vertical rate', () => {
    const climbingSnapshot: PositionSnapshot = {
      ...baseSnapshot,
      verticalRate: 10,
    };
    // 10 seconds * 10 m/s = 100m altitude gain
    const result = predictPosition(climbingSnapshot, 1000000 + 10000);
    expect(result.altitude).toBeCloseTo(10100, 0);
  });

  it('does not let altitude go below zero', () => {
    const descendingSnapshot: PositionSnapshot = {
      ...baseSnapshot,
      altitude: 50,
      verticalRate: -20,
    };
    // 10 seconds * -20 m/s = -200m; 50 - 200 = -150 → clamped to 0
    const result = predictPosition(descendingSnapshot, 1000000 + 10000);
    expect(result.altitude).toBe(0);
  });

  it('handles null altitude (defaults to 0)', () => {
    const noAlt: PositionSnapshot = { ...baseSnapshot, altitude: null };
    const result = predictPosition(noAlt, 1000000 + 5000);
    expect(result.altitude).toBe(0);
  });

  it('produces reasonable displacement for 15s at cruise speed', () => {
    // 250 m/s * 15s = 3750m displacement
    const result = predictPosition(baseSnapshot, 1000000 + 15000);
    const latDiffDeg = Math.abs(result.latitude - baseSnapshot.latitude);
    const lonDiffDeg = Math.abs(result.longitude - baseSnapshot.longitude);
    // At 48°N, 1° lon ≈ 74km, 1° lat ≈ 111km
    // 3750m eastward ≈ 0.05° longitude shift
    expect(lonDiffDeg).toBeGreaterThan(0.02);
    expect(lonDiffDeg).toBeLessThan(0.1);
    expect(latDiffDeg).toBeLessThan(0.001);
  });
});
