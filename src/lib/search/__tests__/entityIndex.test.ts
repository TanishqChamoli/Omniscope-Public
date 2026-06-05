// @vitest-environment node
/**
 * Unit tests for the pure entity-index builders (src/lib/search/entityIndex.ts).
 *
 * Verifies candidate construction (labels, sublabels, lowercased search terms)
 * for flights/ships/satellites and the packed-array position lookup used by the
 * satellite fly-to path. No React / Zustand / Cesium — plain Node.
 */
import { describe, expect, it } from 'vitest';
import {
  buildFlightCandidates,
  buildShipCandidates,
  buildSatelliteCandidates,
  buildPortCandidates,
  getSatellitePosition,
} from '../entityIndex';
import { FLOATS_PER_SATELLITE } from '@/lib/satellites/types';
import type { Aircraft } from '@/lib/flights/types';
import type { Ship } from '@/lib/ships/types';
import type { TLEJsonRecord } from '@/lib/satellites/types';
import type { Port } from '@/lib/ports/types';

function aircraft(partial: Partial<Aircraft>): Aircraft {
  return {
    icao24: 'abc123',
    callsign: 'UAL123',
    registration: 'N12345',
    aircraftType: 'B738',
    category: null,
    longitude: -73.9,
    latitude: 40.7,
    altitudeM: 10000,
    velocityMS: 230,
    heading: 90,
    verticalRateMS: 0,
    squawk: null,
    onGround: false,
    isMilitary: false,
    isInteresting: false,
    lastContact: 0,
    originCountry: null,
    ...partial,
  };
}

describe('buildFlightCandidates', () => {
  it('indexes callsign, hex, and registration (lowercased)', () => {
    const [c] = buildFlightCandidates([aircraft({})]);
    expect(c).toMatchObject({ kind: 'flight', id: 'abc123', label: 'UAL123', sublabel: 'ABC123' });
    expect(c!.terms).toEqual(['ual123', 'abc123', 'n12345']);
    expect(c!.lat).toBe(40.7);
    expect(c!.lon).toBe(-73.9);
  });

  it('falls back to registration then bracketed hex when callsign is absent', () => {
    const [withReg] = buildFlightCandidates([aircraft({ callsign: null })]);
    expect(withReg!.label).toBe('N12345');
    const [hexOnly] = buildFlightCandidates([
      aircraft({ callsign: null, registration: null }),
    ]);
    expect(hexOnly!.label).toBe('[ABC123]');
    expect(hexOnly!.terms).toEqual(['abc123']);
  });
});

describe('buildShipCandidates', () => {
  const ship = (partial: Partial<Ship>): Ship =>
    ({
      mmsi: '477123456',
      name: 'EVER GIVEN',
      lat: 30.0,
      lon: 32.5,
      sog: 12,
      cog: 180,
      heading: 181,
      lastUpdate: 0,
      shipType: 'cargo',
      ...partial,
    }) as Ship;

  it('indexes name and MMSI', () => {
    const [c] = buildShipCandidates([ship({})]);
    expect(c).toMatchObject({ kind: 'ship', id: '477123456', label: 'EVER GIVEN', sublabel: 'MMSI 477123456' });
    expect(c!.terms).toEqual(['ever given', '477123456']);
  });

  it('falls back to "MMSI <id>" label for nameless vessels', () => {
    const [c] = buildShipCandidates([ship({ name: '' })]);
    expect(c!.label).toBe('MMSI 477123456');
    expect(c!.terms).toEqual(['477123456']);
  });
});

describe('buildSatelliteCandidates', () => {
  const rec = (partial: Partial<TLEJsonRecord>): TLEJsonRecord =>
    ({
      OBJECT_NAME: 'ISS (ZARYA)',
      OBJECT_ID: '1998-067A',
      NORAD_CAT_ID: 25544,
      EPOCH: '2026-01-01T00:00:00',
      MEAN_MOTION: 15.5,
      ECCENTRICITY: 0.0001,
      INCLINATION: 51.6,
      RA_OF_ASC_NODE: 0,
      ARG_OF_PERICENTER: 0,
      MEAN_ANOMALY: 0,
      EPHEMERIS_TYPE: 0,
      CLASSIFICATION_TYPE: 'U',
      ELEMENT_SET_NO: 999,
      REV_AT_EPOCH: 1,
      BSTAR: 0,
      MEAN_MOTION_DOT: 0,
      MEAN_MOTION_DDOT: 0,
      ...partial,
    }) as TLEJsonRecord;

  it('indexes object name, NORAD id, and intl designator; position deferred', () => {
    const [c] = buildSatelliteCandidates([rec({})]);
    expect(c).toMatchObject({
      kind: 'satellite',
      id: '25544',
      label: 'ISS (ZARYA)',
      sublabel: 'NORAD 25544',
      lat: null,
      lon: null,
    });
    expect(c!.terms).toEqual(['iss (zarya)', '25544', '1998-067a']);
  });
});

describe('buildPortCandidates', () => {
  const port = (partial: Partial<Port>): Port => ({
    id: 'wpi:1234',
    name: 'ROTTERDAM',
    lat: 51.95,
    lon: 4.13,
    harborSize: 'L',
    harborType: 'CB',
    country: 'Netherlands',
    ...partial,
  });

  it('indexes name and country (lowercased); keeps the position', () => {
    const [c] = buildPortCandidates([port({})]);
    expect(c).toMatchObject({
      kind: 'port',
      id: 'wpi:1234',
      label: 'ROTTERDAM',
      sublabel: 'Netherlands',
      lat: 51.95,
      lon: 4.13,
    });
    expect(c!.terms).toEqual(['rotterdam', 'netherlands']);
  });

  it('falls back to "Port <id>" label and "Port" sublabel for nameless rows', () => {
    const [c] = buildPortCandidates([port({ name: null, country: null })]);
    expect(c!.label).toBe('Port wpi:1234');
    expect(c!.sublabel).toBe('Port');
    expect(c!.terms).toEqual([]);
  });
});

describe('getSatellitePosition — packed-array lookup', () => {
  /** Pack [noradId, lon, lat, altKm, velKmS] records into a Float32Array. */
  function pack(records: Array<[number, number, number, number, number]>): Float32Array {
    const arr = new Float32Array(records.length * FLOATS_PER_SATELLITE);
    records.forEach((r, i) => arr.set(r, i * FLOATS_PER_SATELLITE));
    return arr;
  }

  it('returns the matching satellite position (lon/lat/altKm)', () => {
    const positions = pack([
      [25544, 12.5, -7.25, 420, 7.66],
      [43013, -100, 45, 550, 7.5],
    ]);
    const pos = getSatellitePosition(43013, positions, 2);
    expect(pos).toEqual({ lon: -100, lat: 45, altitudeKm: 550 });
  });

  it('returns null when the NORAD id is not present', () => {
    const positions = pack([[25544, 0, 0, 420, 7.66]]);
    expect(getSatellitePosition(99999, positions, 1)).toBeNull();
  });

  it('returns null when positions are absent', () => {
    expect(getSatellitePosition(25544, null, 0)).toBeNull();
  });

  it('does not read past positionCount', () => {
    // Array physically holds 2 records but only 1 is valid.
    const positions = pack([
      [25544, 1, 2, 420, 7],
      [43013, 3, 4, 550, 7],
    ]);
    expect(getSatellitePosition(43013, positions, 1)).toBeNull();
  });
});
