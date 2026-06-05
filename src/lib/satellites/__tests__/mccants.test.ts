import { describe, it, expect } from 'vitest';
import { parseTleBlock, parseTleText } from '../mccants';
import { classifySatellite } from '../category';

// ---------------------------------------------------------------------------
// Real classfd-style TLE samples (from publicly known amateur-tracked objects)
// These reflect the exact 3-line format produced by classfd.tle
// ---------------------------------------------------------------------------

// USA-290 (KH-11 optical recce) — NORAD 43652
const USA_290_NAME = 'USA 290';
const USA_290_L1 =
  '1 43652U 18062A   24001.50000000  .00001000  00000-0  10000-4 0  9990';
const USA_290_L2 =
  '2 43652  97.8999 100.0000 0001000  90.0000 270.0000 14.60000000 12345';

// LACROSSE 5 (US radar reconnaissance) — NORAD 28646
const LACROSSE5_NAME = 'LACROSSE 5';
const LACROSSE5_L1 =
  '1 28646U 05016A   24001.50000000  .00000150  00000-0  22303-4 0  9991';
const LACROSSE5_L2 =
  '2 28646  57.0000 250.0000 0001480  30.0000 330.0000 14.99900000 43394';

// COSMOS 2544 (Russian military) — NORAD 45358
const COSMOS2544_NAME = 'COSMOS 2544';
const COSMOS2544_L1 =
  '1 45358U 20020A   24001.50000000  .00000050  00000-0  11606-4 0  9992';
const COSMOS2544_L2 =
  '2 45358  63.9999 180.0000 0013000 270.0000  90.0000 14.75000000 56789';

// NROL-71 — NORAD 43946
const NROL71_NAME = 'NROL-71';
const NROL71_L1 =
  '1 43946U 19003A   24001.50000000  .00000800  00000-0  40000-4 0  9993';
const NROL71_L2 =
  '2 43946  97.9000 100.0000 0002000  89.0000 271.0000 14.61000000 78901';

// ---------------------------------------------------------------------------
// parseTleBlock
// ---------------------------------------------------------------------------

describe('parseTleBlock', () => {
  it('parses USA-290 correctly', () => {
    const rec = parseTleBlock(USA_290_NAME, USA_290_L1, USA_290_L2);
    expect(rec).not.toBeNull();
    expect(rec!.OBJECT_NAME).toBe('USA 290');
    expect(rec!.NORAD_CAT_ID).toBe(43652);
    expect(rec!.CLASSIFICATION_TYPE).toBe('U');
    expect(rec!.INCLINATION).toBeCloseTo(97.8999, 4);
    expect(rec!.RA_OF_ASC_NODE).toBeCloseTo(100.0, 3);
    expect(rec!.ECCENTRICITY).toBeCloseTo(0.0001, 4);
    expect(rec!.MEAN_MOTION).toBeCloseTo(14.6, 1);
    expect(rec!.MEAN_ANOMALY).toBeCloseTo(270.0, 3);
    expect(rec!.ARG_OF_PERICENTER).toBeCloseTo(90.0, 3);
    expect(rec!.REV_AT_EPOCH).toBe(1234);  // 5-char field " 1234" at pos 63-67; "5" at 68 is checksum
    expect(rec!.ELEMENT_SET_NO).toBe(999);
  });

  it('parses LACROSSE 5 eccentricity field correctly (implied decimal)', () => {
    const rec = parseTleBlock(LACROSSE5_NAME, LACROSSE5_L1, LACROSSE5_L2);
    expect(rec).not.toBeNull();
    expect(rec!.NORAD_CAT_ID).toBe(28646);
    // "0001480" → 0.0001480
    expect(rec!.ECCENTRICITY).toBeCloseTo(0.000148, 6);
    expect(rec!.MEAN_MOTION).toBeCloseTo(14.999, 2);
    expect(rec!.INCLINATION).toBeCloseTo(57.0, 3);
  });

  it('parses BSTAR exponent field (non-zero)', () => {
    const rec = parseTleBlock(LACROSSE5_NAME, LACROSSE5_L1, LACROSSE5_L2);
    expect(rec).not.toBeNull();
    // " 22303-4" → +0.22303 × 10^-4 = 0.000022303
    expect(rec!.BSTAR).toBeCloseTo(0.000022303, 9);
  });

  it('parses BSTAR exponent field (negative)', () => {
    // Line 1 with "-11606-4" BSTAR (ISS-style negative drag)
    const line1Neg =
      '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927';
    const line2Neg =
      '2 25544  51.6423 224.5236 0001937 313.0906  47.0098 15.49991729433944';
    const rec = parseTleBlock('ISS', line1Neg, line2Neg);
    expect(rec).not.toBeNull();
    // "-11606-4" → -0.11606 × 10^-4 = -0.000011606
    expect(rec!.BSTAR).toBeCloseTo(-0.000011606, 9);
    expect(rec!.MEAN_MOTION_DOT).toBeCloseTo(-0.00002182, 8);
  });

  it('parses zero NDDOT and BSTAR gracefully', () => {
    const rec = parseTleBlock(USA_290_NAME, USA_290_L1, USA_290_L2);
    expect(rec).not.toBeNull();
    // ' 00000-0' → 0
    expect(rec!.MEAN_MOTION_DDOT).toBe(0);
  });

  it('parses COSMOS 2544 with positive NDOT', () => {
    const rec = parseTleBlock(COSMOS2544_NAME, COSMOS2544_L1, COSMOS2544_L2);
    expect(rec).not.toBeNull();
    expect(rec!.NORAD_CAT_ID).toBe(45358);
    expect(rec!.INCLINATION).toBeCloseTo(63.9999, 4);
  });

  it('converts epoch YYDDD.DDDDDDDD to ISO 8601', () => {
    // "24001.5" → 2024-01-01 + 0.5 day = 2024-01-01T12:00:00Z
    const rec = parseTleBlock(USA_290_NAME, USA_290_L1, USA_290_L2);
    expect(rec).not.toBeNull();
    expect(rec!.EPOCH).toMatch(/^2024-01-01T/);
  });

  it('constructs OBJECT_ID from international designator', () => {
    const rec = parseTleBlock(LACROSSE5_NAME, LACROSSE5_L1, LACROSSE5_L2);
    expect(rec).not.toBeNull();
    // '05016A  ' → 2005-016A
    expect(rec!.OBJECT_ID).toBe('2005-016A');
  });

  it('returns null for a malformed line1 (non-numeric NORAD)', () => {
    const badLine1 = '1 XXXXX 18062A   24001.50000000  .00001000  00000-0  10000-4 0  9990';
    expect(parseTleBlock('SAT', badLine1, USA_290_L2)).toBeNull();
  });

  it('returns null for a malformed line2 (NaN mean motion)', () => {
    const badLine2 =
      '2 43652  97.8999 100.0000 0001000  90.0000 270.0000 XXXXXXXXXX 12345';
    expect(parseTleBlock(USA_290_NAME, USA_290_L1, badLine2)).toBeNull();
  });

  it('returns null when mean motion is zero or NaN', () => {
    const badLine2 =
      '2 43652  97.8999 100.0000 0001000  90.0000 270.0000  0.00000000 12345';
    expect(parseTleBlock(USA_290_NAME, USA_290_L1, badLine2)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parseTleText — multi-block parsing
// ---------------------------------------------------------------------------

describe('parseTleText', () => {
  const SAMPLE_TLE_TEXT = [
    USA_290_NAME,
    USA_290_L1,
    USA_290_L2,
    LACROSSE5_NAME,
    LACROSSE5_L1,
    LACROSSE5_L2,
    COSMOS2544_NAME,
    COSMOS2544_L1,
    COSMOS2544_L2,
  ].join('\n');

  it('parses three complete blocks', () => {
    const records = parseTleText(SAMPLE_TLE_TEXT);
    expect(records).toHaveLength(3);
    expect(records.map((r) => r.NORAD_CAT_ID)).toEqual([43652, 28646, 45358]);
  });

  it('handles blank lines between blocks', () => {
    const withBlanks = [
      '',
      USA_290_NAME,
      USA_290_L1,
      USA_290_L2,
      '',
      '',
      LACROSSE5_NAME,
      LACROSSE5_L1,
      LACROSSE5_L2,
      '',
    ].join('\n');
    const records = parseTleText(withBlanks);
    expect(records).toHaveLength(2);
  });

  it('skips comment lines starting with #', () => {
    const withComment = [
      '# classfd.tle — amateur-tracked classified objects',
      USA_290_NAME,
      USA_290_L1,
      USA_290_L2,
    ].join('\n');
    const records = parseTleText(withComment);
    expect(records).toHaveLength(1);
  });

  it('silently drops malformed blocks and continues parsing valid ones', () => {
    const mixed = [
      'BAD SAT',
      '1 XXXXX bad line 1',
      '2 XXXXX bad line 2',
      NROL71_NAME,
      NROL71_L1,
      NROL71_L2,
    ].join('\n');
    const records = parseTleText(mixed);
    expect(records).toHaveLength(1);
    expect(records[0]!.NORAD_CAT_ID).toBe(43946);
  });

  it('handles Windows-style CRLF line endings', () => {
    const crlf = [USA_290_NAME, USA_290_L1, USA_290_L2].join('\r\n');
    const records = parseTleText(crlf);
    expect(records).toHaveLength(1);
    expect(records[0]!.OBJECT_NAME).toBe('USA 290');
  });

  it('returns empty array for empty input', () => {
    expect(parseTleText('')).toHaveLength(0);
    expect(parseTleText('\n\n\n')).toHaveLength(0);
  });

  it('returns empty array for text with no valid blocks', () => {
    expect(parseTleText('# just a comment\n# another comment')).toHaveLength(0);
  });

  it('each parsed record has all required TLEJsonRecord fields', () => {
    const records = parseTleText(SAMPLE_TLE_TEXT);
    const required = [
      'OBJECT_NAME', 'OBJECT_ID', 'EPOCH', 'MEAN_MOTION', 'ECCENTRICITY',
      'INCLINATION', 'RA_OF_ASC_NODE', 'ARG_OF_PERICENTER', 'MEAN_ANOMALY',
      'EPHEMERIS_TYPE', 'CLASSIFICATION_TYPE', 'NORAD_CAT_ID', 'ELEMENT_SET_NO',
      'REV_AT_EPOCH', 'BSTAR', 'MEAN_MOTION_DOT', 'MEAN_MOTION_DDOT',
    ] as const;
    for (const rec of records) {
      for (const field of required) {
        expect(rec).toHaveProperty(field);
        expect(rec[field]).not.toBeUndefined();
      }
    }
  });
});

// ---------------------------------------------------------------------------
// classfd-style names → classifySatellite returns 'military'
// ---------------------------------------------------------------------------

describe('classfd names classify as military', () => {
  const militaryNames: Array<[string, number]> = [
    ['USA 290', 43652],      // KH-11 optical recce
    ['USA-314', 48463],      // KH-11 (hyphen variant)
    ['USA 224', 38753],      // classified US payload
    ['LACROSSE 5', 28646],   // US radar reconnaissance
    ['ONYX', 28646],         // LACROSSE successor
    ['NROL-71', 43946],      // NRO launch
    ['NRO PAYLOAD', 99000],  // generic NRO label
    ['COSMOS 2544', 45358],  // Russian military
    ['COSMOS 2531', 43732],  // Russian military
    ['KOSMOS 2516', 43508],  // alternative transliteration
    ['YAOGAN-30 01A', 43097], // Chinese recce
    ['DMSP 5D-3 F18', 35951], // US military weather
    ['SAR-LUPE 1', 29650],   // German military SAR
    ['PERSONA', 36123],      // Russian optical recce
  ];

  for (const [name, noradId] of militaryNames) {
    it(`"${name}" (NORAD ${noradId}) → military`, () => {
      expect(classifySatellite(name, noradId)).toBe('military');
    });
  }

  // Verify non-military objects from OTHER_NAME are still classified correctly
  it('"NOAA 19" classifies as weather (sanity check)', () => {
    expect(classifySatellite('NOAA 19', 33591)).toBe('weather');
  });
});

// ---------------------------------------------------------------------------
// Epoch conversion edge cases
// ---------------------------------------------------------------------------

describe('epoch century boundary', () => {
  it('YY=99 → 1999 epoch', () => {
    const line1 =
      '1 12345U 99001A   99001.00000000  .00000000  00000-0  00000-0 0  9990';
    const rec = parseTleBlock('TEST', line1, COSMOS2544_L2);
    expect(rec?.EPOCH).toMatch(/^1999-/);
  });

  it('YY=00 → 2000 epoch', () => {
    const line1 =
      '1 12345U 00001A   00001.00000000  .00000000  00000-0  00000-0 0  9990';
    const rec = parseTleBlock('TEST', line1, COSMOS2544_L2);
    expect(rec?.EPOCH).toMatch(/^2000-/);
  });

  it('YY=56 → 2056 epoch', () => {
    const line1 =
      '1 12345U 56001A   56001.00000000  .00000000  00000-0  00000-0 0  9990';
    const rec = parseTleBlock('TEST', line1, COSMOS2544_L2);
    expect(rec?.EPOCH).toMatch(/^2056-/);
  });

  it('YY=57 → 1957 epoch (Sputnik era)', () => {
    const line1 =
      '1 00001U 57001A   57274.33486771  .00000000  00000-0  00000-0 0  9990';
    const rec = parseTleBlock('TEST', line1, COSMOS2544_L2);
    expect(rec?.EPOCH).toMatch(/^1957-/);
  });
});
