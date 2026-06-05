/**
 * Tests for buildEnabledIndex — the pre-indexed category filter Map.
 *
 * buildEnabledIndex is the performance-critical optimisation that converts
 * the per-satellite classifySatellite() call in the Eyes-on-Point hot loop
 * into an O(1) Map lookup. These tests verify:
 *
 *   1. The Map is keyed by NORAD catalog ID (number).
 *   2. Enabled/disabled state from categoryFilters is reflected correctly.
 *   3. Every major satellite category round-trips through the index.
 *   4. Satellites not present in the record set are absent from the Map (not
 *      present → caller should default to `true` / visible).
 *   5. Re-building with changed filters produces the correct new Map.
 */

import { describe, it, expect } from 'vitest';
import { buildEnabledIndex, type SatelliteType } from '../category';
import type { TLEJsonRecord } from '../types';

// ─── Test fixtures ────────────────────────────────────────────────────────────

const ISS_NORAD_ID = 25544;

/** Minimal TLEJsonRecord factory — only name + NORAD ID are used by buildEnabledIndex. */
function makeTLE(noradId: number, name: string): TLEJsonRecord {
  return {
    OBJECT_NAME: name,
    OBJECT_ID: `${noradId}-A`,
    EPOCH: '2024-01-01T00:00:00Z',
    MEAN_MOTION: 15.5,
    ECCENTRICITY: 0.001,
    INCLINATION: 55.0,
    RA_OF_ASC_NODE: 0,
    ARG_OF_PERICENTER: 0,
    MEAN_ANOMALY: 0,
    EPHEMERIS_TYPE: 0,
    CLASSIFICATION_TYPE: 'U',
    NORAD_CAT_ID: noradId,
    ELEMENT_SET_NO: 999,
    REV_AT_EPOCH: 0,
    BSTAR: 0.0001,
    MEAN_MOTION_DOT: 1e-7,
    MEAN_MOTION_DDOT: 0,
  };
}

const ALL_ON: Record<SatelliteType, boolean> = {
  starlink: true,
  oneweb: true,
  gps: true,
  weather: true,
  iss: true,
  science: true,
  debris: true,
  military: true,
  other: true,
};

// Representative TLE records for each category
const SAMPLE_RECORDS: TLEJsonRecord[] = [
  makeTLE(12345,        'STARLINK-1234'),     // → 'starlink'
  makeTLE(ISS_NORAD_ID, 'ISS (ZARYA)'),       // → 'iss' (by NORAD ID)
  makeTLE(50001,        'NAVSTAR 83'),         // → 'gps'
  makeTLE(43652,        'USA 290'),            // → 'military'
  makeTLE(33591,        'NOAA 19'),            // → 'weather'
  makeTLE(33442,        'COSMOS 2251 DEB'),    // → 'debris'
  makeTLE(40941,        'INTELSAT 34'),        // → 'other'
];

// ─── Basic map construction ───────────────────────────────────────────────────

describe('buildEnabledIndex', () => {
  it('returns a Map with one entry per TLE record', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, ALL_ON);
    expect(index.size).toBe(SAMPLE_RECORDS.length);
  });

  it('keys are NORAD catalog IDs (numbers)', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, ALL_ON);
    for (const rec of SAMPLE_RECORDS) {
      expect(index.has(rec.NORAD_CAT_ID)).toBe(true);
    }
  });

  it('all categories enabled → every entry is true', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, ALL_ON);
    for (const [, enabled] of index) {
      expect(enabled).toBe(true);
    }
  });

  it('empty record list → empty Map', () => {
    const index = buildEnabledIndex([], ALL_ON);
    expect(index.size).toBe(0);
  });

  // ─── Per-category disabled state ─────────────────────────────────────────

  it('starlink disabled → STARLINK record is false, others unchanged', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, starlink: false });
    expect(index.get(12345)).toBe(false);           // STARLINK-1234
    expect(index.get(ISS_NORAD_ID)).toBe(true);     // ISS
    expect(index.get(50001)).toBe(true);            // GPS
    expect(index.get(43652)).toBe(true);            // military
    expect(index.get(40941)).toBe(true);            // other
  });

  it('iss disabled → ISS record is false, starlink unaffected', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, iss: false });
    expect(index.get(ISS_NORAD_ID)).toBe(false);
    expect(index.get(12345)).toBe(true);
  });

  it('gps disabled → GPS record is false', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, gps: false });
    expect(index.get(50001)).toBe(false);
    expect(index.get(12345)).toBe(true);
  });

  it('military disabled → military record is false', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, military: false });
    expect(index.get(43652)).toBe(false);
    expect(index.get(40941)).toBe(true);            // other still on
  });

  it('weather disabled → NOAA record is false', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, weather: false });
    expect(index.get(33591)).toBe(false);           // NOAA 19
    expect(index.get(40941)).toBe(true);            // other still on
  });

  it('debris disabled → debris record is false', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, debris: false });
    expect(index.get(33442)).toBe(false);           // COSMOS 2251 DEB
    expect(index.get(12345)).toBe(true);            // starlink still on
  });

  it('other disabled → other record is false', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, other: false });
    expect(index.get(40941)).toBe(false);           // INTELSAT 34
    expect(index.get(12345)).toBe(true);
  });

  it('all categories disabled → every entry is false', () => {
    const allOff: Record<SatelliteType, boolean> = {
      starlink: false, oneweb: false, gps: false, weather: false, iss: false,
      science: false, debris: false, military: false, other: false,
    };
    const index = buildEnabledIndex(SAMPLE_RECORDS, allOff);
    for (const [, enabled] of index) {
      expect(enabled).toBe(false);
    }
  });

  // ─── Re-building reflects new filter state ────────────────────────────────

  it('re-building with updated filters produces correct new Map (old Map unchanged)', () => {
    const indexAllOn  = buildEnabledIndex(SAMPLE_RECORDS, ALL_ON);
    const indexNoGps  = buildEnabledIndex(SAMPLE_RECORDS, { ...ALL_ON, gps: false });

    // New map has GPS disabled
    expect(indexNoGps.get(50001)).toBe(false);
    // Original map is unchanged (functional — no shared state)
    expect(indexAllOn.get(50001)).toBe(true);
  });

  // ─── ISS classified by NORAD ID, not name ────────────────────────────────

  it('ISS NORAD ID 25544 is always classified as iss regardless of name', () => {
    const weirdNameISS = makeTLE(ISS_NORAD_ID, 'SOME WEIRD NAME');
    const index = buildEnabledIndex([weirdNameISS], { ...ALL_ON, iss: false });
    // NORAD 25544 → 'iss' by ID rule → disabled because iss=false
    expect(index.get(ISS_NORAD_ID)).toBe(false);
  });

  // ─── GPS precedes military (regression guard) ─────────────────────────────

  it('GPS sat with USA- suffix stays in gps category (not military)', () => {
    const gpsSat = makeTLE(99901, 'GPS BIIF-1 (USA-213)');
    const index = buildEnabledIndex([gpsSat], { ...ALL_ON, military: false, gps: true });
    // Should be 'gps' (enabled), NOT 'military' (disabled)
    expect(index.get(99901)).toBe(true);
  });

  it('USA-NNN classified sat stays in military category', () => {
    const milSat = makeTLE(38753, 'USA-224');
    const index = buildEnabledIndex([milSat], { ...ALL_ON, military: false, gps: true });
    expect(index.get(38753)).toBe(false);
  });

  // ─── Lookup behaviour for absent IDs ─────────────────────────────────────

  it('NORAD ID not in TLE records returns undefined from Map.get()', () => {
    const index = buildEnabledIndex(SAMPLE_RECORDS, ALL_ON);
    // 99999 is not in SAMPLE_RECORDS
    expect(index.get(99999)).toBeUndefined();
    // Caller convention: undefined → default to true (visible)
    expect(index.get(99999) ?? true).toBe(true);
  });
});
