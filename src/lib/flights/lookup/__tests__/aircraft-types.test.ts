// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  EXTRA_AIRCRAFT_TYPES,
  lookupAircraftType,
} from '../aircraft-types';

describe('lookupAircraftType — ICAO type designator → full model', () => {
  it('resolves a curated designator with manufacturer (A20N → Airbus A320neo)', () => {
    expect(lookupAircraftType('A20N')).toEqual({
      code: 'A20N',
      fullName: 'Airbus A320neo',
      manufacturer: 'Airbus',
    });
  });

  it('resolves another curated designator (B738 → Boeing 737-800)', () => {
    expect(lookupAircraftType('B738')).toEqual({
      code: 'B738',
      fullName: 'Boeing 737-800',
      manufacturer: 'Boeing',
    });
  });

  it('resolves a designator only present in the Doc 8643 extra map', () => {
    const result = lookupAircraftType('A124');
    expect(result?.code).toBe('A124');
    expect(result?.fullName).toBe('Antonov An-124 Ruslan');
    expect(result?.manufacturer).toBe('Antonov');
  });

  it('is case-insensitive and tolerates surrounding whitespace', () => {
    expect(lookupAircraftType(' a20n ')).toEqual({
      code: 'A20N',
      fullName: 'Airbus A320neo',
      manufacturer: 'Airbus',
    });
  });

  it('returns null for an unknown designator', () => {
    expect(lookupAircraftType('ZZZZ')).toBeNull();
  });

  it('returns null for empty / malformed input', () => {
    expect(lookupAircraftType('')).toBeNull();
    expect(lookupAircraftType(null)).toBeNull();
    expect(lookupAircraftType(undefined)).toBeNull();
  });

  it('derives a manufacturer for multi-word curated makers', () => {
    // "De Havilland Dash 8 Q400" must yield the full two-word manufacturer.
    expect(lookupAircraftType('DH8D')?.manufacturer).toBe('De Havilland');
    expect(lookupAircraftType('V22')?.manufacturer).toBe('Bell Boeing');
  });

  it('ships a substantial extra type table with manufacturer on every entry', () => {
    const keys = Object.keys(EXTRA_AIRCRAFT_TYPES);
    expect(keys.length).toBeGreaterThan(500);
    for (const key of keys) {
      expect(EXTRA_AIRCRAFT_TYPES[key]?.fullName).toBeTruthy();
      expect(EXTRA_AIRCRAFT_TYPES[key]?.manufacturer).toBeTruthy();
    }
  });
});
