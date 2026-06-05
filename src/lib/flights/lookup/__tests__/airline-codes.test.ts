// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { AIRLINE_CODES, lookupAirline } from '../airline-codes';

describe('lookupAirline — callsign → operating airline', () => {
  it('resolves a callsign to its ICAO operator (AAL297 → American Airlines)', () => {
    expect(lookupAirline('AAL297')).toEqual({
      code: 'AAL',
      name: 'American Airlines',
    });
  });

  it('returns null for an unknown 3-letter prefix', () => {
    expect(lookupAirline('XYZNOPE')).toBeNull();
  });

  it('returns null for registration-style callsigns (no 3-letter operator prefix)', () => {
    // GA registrations like N1401E begin with letter+digits, not a 3-letter code.
    expect(lookupAirline('N1401E')).toBeNull();
  });

  it('is case-insensitive and tolerates surrounding whitespace', () => {
    expect(lookupAirline('  aal297 ')).toEqual({
      code: 'AAL',
      name: 'American Airlines',
    });
  });

  it('resolves a sample of well-known operators', () => {
    expect(lookupAirline('BAW123')?.name).toBe('British Airways');
    expect(lookupAirline('DLH456')?.name).toBe('Lufthansa');
    expect(lookupAirline('UAL789')?.name).toBe('United Airlines');
    expect(lookupAirline('SWA10')?.name).toBe('Southwest Airlines');
    expect(lookupAirline('RYR42')?.name).toBe('Ryanair');
  });

  it('returns null for empty / malformed input', () => {
    expect(lookupAirline('')).toBeNull();
    expect(lookupAirline(null)).toBeNull();
    expect(lookupAirline(undefined)).toBeNull();
    expect(lookupAirline('12')).toBeNull();
  });

  it('ships a substantial airline table keyed by 3-letter ICAO codes', () => {
    const keys = Object.keys(AIRLINE_CODES);
    expect(keys.length).toBeGreaterThan(900);
    for (const key of keys.slice(0, 200)) {
      expect(key).toMatch(/^[A-Z]{3}$/);
      expect(AIRLINE_CODES[key]?.name).toBeTruthy();
    }
  });
});
