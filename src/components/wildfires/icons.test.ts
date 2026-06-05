import { describe, it, expect } from 'vitest';
import {
  selectFireTier,
  fireImageForTier,
  FRP_MODERATE_MIN,
  FRP_HIGH_MIN,
  FRP_EXTREME_MIN,
  type FireTier,
  type WildfireIconCache,
} from './icons';

const ALL_TIERS: FireTier[] = ['low', 'moderate', 'high', 'extreme'];

describe('selectFireTier — FRP intensity tiering', () => {
  it('maps representative FRP values to the expected tier', () => {
    expect(selectFireTier(0).tier).toBe('low');
    expect(selectFireTier(5).tier).toBe('low');
    expect(selectFireTier(50).tier).toBe('moderate');
    expect(selectFireTier(250).tier).toBe('high');
    expect(selectFireTier(1000).tier).toBe('extreme');
  });

  it('uses inclusive lower bounds at each threshold', () => {
    expect(selectFireTier(FRP_MODERATE_MIN - 0.01).tier).toBe('low');
    expect(selectFireTier(FRP_MODERATE_MIN).tier).toBe('moderate');

    expect(selectFireTier(FRP_HIGH_MIN - 0.01).tier).toBe('moderate');
    expect(selectFireTier(FRP_HIGH_MIN).tier).toBe('high');

    expect(selectFireTier(FRP_EXTREME_MIN - 0.01).tier).toBe('high');
    expect(selectFireTier(FRP_EXTREME_MIN).tier).toBe('extreme');
  });

  it('emoji size increases monotonically with severity', () => {
    const sizes = ALL_TIERS.map((tier) => {
      const frp =
        tier === 'low' ? 0 : tier === 'moderate' ? 50 : tier === 'high' ? 250 : 1000;
      return selectFireTier(frp).size;
    });
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i]!).toBeGreaterThan(sizes[i - 1]!);
    }
  });

  it('alpha is non-decreasing with severity and within 0–1', () => {
    const low = selectFireTier(0);
    const moderate = selectFireTier(50);
    const high = selectFireTier(250);
    const extreme = selectFireTier(1000);

    expect(low.alpha).toBeCloseTo(0.7);
    expect(moderate.alpha).toBeCloseTo(0.85);
    expect(high.alpha).toBeCloseTo(1.0);
    expect(extreme.alpha).toBeCloseTo(1.0);

    expect(moderate.alpha).toBeGreaterThan(low.alpha);
    expect(high.alpha).toBeGreaterThan(moderate.alpha);

    for (const s of [low, moderate, high, extreme]) {
      expect(s.alpha).toBeGreaterThan(0);
      expect(s.alpha).toBeLessThanOrEqual(1);
    }
  });

  it('only the extreme tier carries a glow halo', () => {
    expect(selectFireTier(0).glow).toBe(false);
    expect(selectFireTier(50).glow).toBe(false);
    expect(selectFireTier(250).glow).toBe(false);
    expect(selectFireTier(1000).glow).toBe(true);
  });

  it('clamps non-finite / negative FRP to the low tier', () => {
    expect(selectFireTier(-100).tier).toBe('low');
    expect(selectFireTier(Number.NaN).tier).toBe('low');
  });

  it('reported tier always matches a WildfireIconCache key', () => {
    for (const frp of [0, 9, 10, 99, 100, 499, 500, 5000]) {
      expect(ALL_TIERS).toContain(selectFireTier(frp).tier);
    }
  });
});

describe('fireImageForTier — maps tier to the matching cached image', () => {
  const fakeIcons: WildfireIconCache = {
    low: 'IMG_LOW',
    moderate: 'IMG_MODERATE',
    high: 'IMG_HIGH',
    extreme: 'IMG_EXTREME',
  };

  it('returns the image for the requested tier', () => {
    expect(fireImageForTier(fakeIcons, 'low')).toBe('IMG_LOW');
    expect(fireImageForTier(fakeIcons, 'moderate')).toBe('IMG_MODERATE');
    expect(fireImageForTier(fakeIcons, 'high')).toBe('IMG_HIGH');
    expect(fireImageForTier(fakeIcons, 'extreme')).toBe('IMG_EXTREME');
  });

  it('resolves a distinct image for the tier chosen by selectFireTier', () => {
    const tier = selectFireTier(1000).tier;
    expect(fireImageForTier(fakeIcons, tier)).toBe('IMG_EXTREME');
  });
});
