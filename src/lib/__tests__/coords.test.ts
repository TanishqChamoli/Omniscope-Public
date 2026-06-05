import { describe, it, expect } from 'vitest';
import {
  latToDMS,
  lonToDMS,
  formatLatLonDMS,
  formatLatLonPair,
  formatLatLonHuman,
} from '../coords';

describe('latToDMS', () => {
  it('formats a northern latitude with N suffix', () => {
    expect(latToDMS(37.7749)).toBe(`37° 46' 29.64" N`);
  });

  it('formats a southern latitude with absolute value + S suffix', () => {
    expect(latToDMS(-33.8688)).toBe(`33° 52' 07.68" S`);
  });

  it('treats zero as northern (N)', () => {
    expect(latToDMS(0)).toBe(`00° 00' 00.00" N`);
  });

  it('pads the degree component to 2 digits', () => {
    expect(latToDMS(5.5)).toBe(`05° 30' 00.00" N`);
  });

  it('pads minutes/seconds with leading zeros under 10', () => {
    // 1.0166666… deg = 1° 01' 00.00"
    expect(latToDMS(1 + 1 / 60)).toBe(`01° 01' 00.00" N`);
  });

  it('carries seconds rollover so 59.996 at 2-decimal precision becomes the next minute', () => {
    // 0° 0' 59.996" rounds to 60.00 → carries into 0° 1' 0.00"
    expect(latToDMS(59.996 / 3600)).toBe(`00° 01' 00.00" N`);
  });

  it('respects custom seconds precision', () => {
    expect(latToDMS(37.7749, 0)).toBe(`37° 46' 30" N`);
  });

  it('handles a non-finite input gracefully', () => {
    expect(latToDMS(Number.NaN)).toContain('—');
  });
});

describe('lonToDMS', () => {
  it('formats an eastern longitude with E suffix', () => {
    expect(lonToDMS(151.2093)).toBe(`151° 12' 33.48" E`);
  });

  it('formats a western longitude with absolute value + W suffix', () => {
    expect(lonToDMS(-122.4194)).toBe(`122° 25' 09.84" W`);
  });

  it('treats zero as eastern (E)', () => {
    expect(lonToDMS(0)).toBe(`000° 00' 00.00" E`);
  });

  it('pads the degree component to 3 digits (longitude can reach 180)', () => {
    expect(lonToDMS(9.5)).toBe(`009° 30' 00.00" E`);
  });

  it('formats the antimeridian +180 correctly', () => {
    expect(lonToDMS(180)).toBe(`180° 00' 00.00" E`);
  });
});

describe('formatLatLonDMS', () => {
  it('joins lat + lon DMS with a comma+space separator', () => {
    expect(formatLatLonDMS(37.7749, -122.4194)).toBe(
      `37° 46' 29.64" N, 122° 25' 09.84" W`,
    );
  });
});

describe('formatLatLonPair', () => {
  it('produces a "lat, lon" decimal pair with default 4-digit precision', () => {
    expect(formatLatLonPair(37.7749, -122.4194)).toBe('37.7749, -122.4194');
  });

  it('keeps the negative sign on negative coordinates (no abs/hemisphere)', () => {
    expect(formatLatLonPair(-33.8688, 151.2093)).toBe('-33.8688, 151.2093');
  });

  it('pads to the requested precision (default 4)', () => {
    expect(formatLatLonPair(5.1, 2.2)).toBe('5.1000, 2.2000');
  });

  it('rounds to the requested precision', () => {
    expect(formatLatLonPair(12.345678, -98.7654321)).toBe('12.3457, -98.7654');
  });

  it('respects an explicit precision argument', () => {
    expect(formatLatLonPair(12.345678, -98.7654321, 2)).toBe('12.35, -98.77');
  });

  it('handles non-finite coordinates without throwing', () => {
    expect(formatLatLonPair(Number.NaN, 0)).toContain('—');
  });
});

describe('formatLatLonHuman', () => {
  it('formats a northern + western point with hemisphere suffixes', () => {
    expect(formatLatLonHuman(37.7749, -122.4194)).toBe('37.7749° N, 122.4194° W');
  });

  it('formats a southern + eastern point with hemisphere suffixes', () => {
    expect(formatLatLonHuman(-33.8688, 151.2093)).toBe('33.8688° S, 151.2093° E');
  });

  it('treats zero values as N and E', () => {
    expect(formatLatLonHuman(0, 0)).toBe('0.0000° N, 0.0000° E');
  });
});
