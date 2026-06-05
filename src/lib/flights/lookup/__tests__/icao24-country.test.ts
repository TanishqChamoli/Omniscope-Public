// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  ICAO24_COUNTRY_RANGES,
  lookupCountry,
} from '../icao24-country';

describe('lookupCountry — ICAO 24-bit address → country', () => {
  it('resolves a United States address (A00000–AFFFFF block)', () => {
    const result = lookupCountry('a4f1e5');
    expect(result).not.toBeNull();
    expect(result?.code).toBe('US');
    expect(result?.name).toBe('United States');
    expect(result?.flag).toBe('🇺🇸');
  });

  it('resolves a United Kingdom address (400000–43FFFF block)', () => {
    const result = lookupCountry('400abc');
    expect(result).not.toBeNull();
    expect(result?.code).toBe('GB');
    expect(result?.name).toBe('United Kingdom');
    expect(result?.flag).toBe('🇬🇧');
  });

  it('returns null for an unallocated address below the first block', () => {
    expect(lookupCountry('0000ff')).toBeNull();
  });

  it('is case-insensitive (upper/lower hex resolve identically)', () => {
    expect(lookupCountry('A4F1E5')).toEqual(lookupCountry('a4f1e5'));
  });

  it('resolves boundary addresses at the exact start and end of a block', () => {
    // US block is A00000–AFFFFF inclusive.
    expect(lookupCountry('a00000')?.code).toBe('US');
    expect(lookupCountry('afffff')?.code).toBe('US');
  });

  it('returns null for empty / malformed input', () => {
    expect(lookupCountry('')).toBeNull();
    expect(lookupCountry(null)).toBeNull();
    expect(lookupCountry(undefined)).toBeNull();
    expect(lookupCountry('zzzzzz')).toBeNull();
  });

  it('resolves a representative sample of national blocks', () => {
    expect(lookupCountry('3c6444')?.code).toBe('DE'); // Germany 3C0000–3FFFFF
    expect(lookupCountry('800abc')?.code).toBe('IN'); // India 800000–83FFFF
    expect(lookupCountry('7c0000')?.code).toBe('AU'); // Australia 7C0000–7FFFFF
    expect(lookupCountry('c00abc')?.code).toBe('CA'); // Canada C00000–C3FFFF
  });

  it('ships a non-empty, sorted, non-overlapping range table', () => {
    expect(ICAO24_COUNTRY_RANGES.length).toBeGreaterThan(150);
    let prevEnd = -1;
    for (const [startHex, endHex] of ICAO24_COUNTRY_RANGES) {
      const start = parseInt(startHex, 16);
      const end = parseInt(endHex, 16);
      expect(end).toBeGreaterThanOrEqual(start);
      expect(start).toBeGreaterThan(prevEnd);
      prevEnd = end;
    }
  });
});
