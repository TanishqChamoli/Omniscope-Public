import { describe, it, expect } from 'vitest';
import { mergeTLERecords } from '../celestrak';
import type { TLEJsonRecord } from '../types';

/** Minimal TLEJsonRecord factory for tests — only NORAD_CAT_ID and OBJECT_NAME matter here. */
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

describe('mergeTLERecords', () => {
  it('returns base unchanged when supplemental is empty', () => {
    const base = [makeTLE(1001, 'SAT-A'), makeTLE(1002, 'SAT-B')];
    const result = mergeTLERecords(base, []);
    expect(result).toBe(base); // exact same reference
    expect(result).toHaveLength(2);
  });

  it('appends supplemental records that are not in base', () => {
    const base         = [makeTLE(1001, 'SAT-A'), makeTLE(1002, 'SAT-B')];
    const supplemental = [makeTLE(1003, 'SAR-LUPE 1'), makeTLE(1004, 'SAPPHIRE')];
    const result = mergeTLERecords(base, supplemental);
    expect(result).toHaveLength(4);
    expect(result.map((r) => r.NORAD_CAT_ID)).toEqual([1001, 1002, 1003, 1004]);
  });

  it('deduplicates records already present in base by NORAD ID', () => {
    const base         = [makeTLE(1001, 'SAT-A'), makeTLE(1002, 'SAT-B'), makeTLE(1003, 'SAT-C')];
    const supplemental = [
      makeTLE(1002, 'SAT-B DUPLICATE'), // same NORAD ID — should be dropped
      makeTLE(1004, 'SAR-LUPE 1'),      // new — should be included
    ];
    const result = mergeTLERecords(base, supplemental);
    expect(result).toHaveLength(4);
    expect(result.map((r) => r.NORAD_CAT_ID)).toEqual([1001, 1002, 1003, 1004]);
    // Original name (from base) is preserved for the duplicate
    expect(result.find((r) => r.NORAD_CAT_ID === 1002)?.OBJECT_NAME).toBe('SAT-B');
  });

  it('returns base reference (no copy) when all supplemental are duplicates', () => {
    const base         = [makeTLE(1001, 'SAT-A'), makeTLE(1002, 'SAT-B')];
    const supplemental = [makeTLE(1001, 'SAT-A DUP'), makeTLE(1002, 'SAT-B DUP')];
    const result = mergeTLERecords(base, supplemental);
    expect(result).toBe(base); // exact same reference — no unnecessary copy
    expect(result).toHaveLength(2);
  });

  it('handles an empty base by returning all supplemental records', () => {
    const base         = [] as TLEJsonRecord[];
    const supplemental = [makeTLE(1003, 'SAR-LUPE 1'), makeTLE(1004, 'SAPPHIRE')];
    const result = mergeTLERecords(base, supplemental);
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.NORAD_CAT_ID)).toEqual([1003, 1004]);
  });

  it('preserves order: base records come before new supplemental records', () => {
    const base         = [makeTLE(10, 'STARLINK-1'), makeTLE(20, 'GPS-A')];
    const supplemental = [makeTLE(30, 'SAR-LUPE 1'), makeTLE(10, 'STARLINK-1 DUP')];
    const result = mergeTLERecords(base, supplemental);
    expect(result.map((r) => r.NORAD_CAT_ID)).toEqual([10, 20, 30]);
  });
});
