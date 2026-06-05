import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  normalizeSanctionsResponse,
  buildSanctionsIndex,
  normalizeMmsi,
  normalizeImo,
  isSanctioned,
  lookupSanction,
  EMPTY_SANCTIONS_INDEX,
  type SanctionedVessel,
} from '../types';

// Real-shaped `/api/sanctions/vessels` envelope (mirrors proxy/sanctions.mjs):
// the server parses the OFAC SDN CSV, keeps vessel rows, and extracts IMO/MMSI
// from the REMARKS column. It ships a `vessels` array PLUS redundant
// `byImo`/`byMmsi`/`fetchedAt` — the normalizer reads only `vessels` +
// `fetchedAt` and rebuilds its own index, so the extra keys must be tolerated.
// Each vessel ALSO carries a `raw` field (the original SDN CSV row array) which
// the normalizer must tolerate-and-strip. Identifiers are realistic: many SDN
// vessels carry only an IMO, a few only an MMSI, some both, and some neither.
const SANCTIONS_ENVELOPE = {
  vessels: [
    {
      name: 'LADOGA',
      imo: '9201190',
      mmsi: '273430120',
      program: 'RUSSIA-EO14024',
      raw: ['15036', 'LADOGA', 'vessel', 'RUSSIA-EO14024', '-0- ', 'T2EU4'],
    },
    { name: 'PEACE', imo: '9229823', mmsi: null, program: 'IRAN' },
    { name: 'NEW KONK', imo: null, mmsi: '440133000', program: 'DPRK' },
    { name: 'GHOST', imo: null, mmsi: null, program: 'SDGT' },
  ],
  byImo: {
    '9201190': { name: 'LADOGA', imo: '9201190', mmsi: '273430120', program: 'RUSSIA-EO14024' },
    '9229823': { name: 'PEACE', imo: '9229823', mmsi: null, program: 'IRAN' },
  },
  byMmsi: {
    '273430120': { name: 'LADOGA', imo: '9201190', mmsi: '273430120', program: 'RUSSIA-EO14024' },
    '440133000': { name: 'NEW KONK', imo: null, mmsi: '440133000', program: 'DPRK' },
  },
  fetchedAt: 1700000000000,
};

// ─── normalizeSanctionsResponse (normalizer) ───────────────────────────────────

describe('normalizeSanctionsResponse', () => {
  it('normalizes a real-shaped /api/sanctions/vessels envelope', () => {
    const index = normalizeSanctionsResponse(SANCTIONS_ENVELOPE);

    expect(index.vessels).toHaveLength(4);
    expect(index.fetchedAt).toBe(1700000000000);

    // MMSI set carries the three vessels with a valid 9-digit MMSI.
    expect(index.mmsiSet.size).toBe(2);
    expect(index.mmsiSet.has('273430120')).toBe(true);
    expect(index.mmsiSet.has('440133000')).toBe(true);

    // IMO set carries the two vessels with a valid 7-digit IMO.
    expect(index.imoSet.size).toBe(2);
    expect(index.imoSet.has('9201190')).toBe(true);
    expect(index.imoSet.has('9229823')).toBe(true);
  });

  it('ignores the server-supplied byImo/byMmsi indexes (single source of truth = vessels)', () => {
    // Poison the redundant indexes — the normalizer must NOT read them.
    const index = normalizeSanctionsResponse({
      ...SANCTIONS_ENVELOPE,
      byImo: { '0000000': { name: 'BOGUS', imo: '0000000', mmsi: null, program: 'X' } },
      byMmsi: { '000000000': { name: 'BOGUS', imo: null, mmsi: '000000000', program: 'X' } },
    });
    expect(index.imoSet.has('0000000')).toBe(false);
    expect(index.mmsiSet.has('000000000')).toBe(false);
    expect(index.vessels).toHaveLength(4);
  });

  it('tolerates and strips the per-vessel `raw` SDN-row field present in the live API', () => {
    const index = normalizeSanctionsResponse(SANCTIONS_ENVELOPE);
    const ladoga = index.vessels.find((v) => v.name === 'LADOGA')!;
    expect(ladoga).toBeDefined();
    expect(ladoga.imo).toBe('9201190');
    // The normalized vessel keeps only the four canonical fields — `raw` is gone.
    expect(Object.keys(ladoga).sort()).toEqual(['imo', 'mmsi', 'name', 'program']);
    expect('raw' in ladoga).toBe(false);
  });

  it('indexes vessels with only an IMO, only an MMSI, both, or neither', () => {
    const index = normalizeSanctionsResponse(SANCTIONS_ENVELOPE);
    // both → in both sets
    expect(isSanctioned(index, '273430120', '9201190')).toBe(true);
    // imo-only
    expect(isSanctioned(index, null, '9229823')).toBe(true);
    expect(index.mmsiSet.has('')).toBe(false);
    // mmsi-only
    expect(isSanctioned(index, '440133000', null)).toBe(true);
    // neither → unreachable by identifier, but still retained in the vessel list
    expect(index.vessels.some((v) => v.name === 'GHOST')).toBe(true);
  });

  it('coerces malformed identifiers to null so they never produce a false match', () => {
    const index = normalizeSanctionsResponse({
      vessels: [
        { name: 'SHORT MMSI', imo: null, mmsi: '12345', program: 'X' }, // not 9 digits
        { name: 'LONG IMO', imo: '12345678', mmsi: null, program: 'Y' }, // not 7 digits
        { name: 'ALPHA', imo: 'ABCDEFG', mmsi: '9-digit?', program: 'Z' },
      ],
      fetchedAt: null,
    });
    expect(index.mmsiSet.size).toBe(0);
    expect(index.imoSet.size).toBe(0);
    expect(index.vessels).toHaveLength(3); // rows retained, identifiers nulled
    expect(index.vessels.every((v) => v.mmsi === null && v.imo === null)).toBe(true);
  });

  it('trims blank/whitespace name + program to null and trims real values', () => {
    const index = normalizeSanctionsResponse({
      vessels: [
        { name: '   ', imo: '9201190', mmsi: null, program: '' },
        { name: '  LADOGA  ', imo: null, mmsi: '273430120', program: '  IRAN  ' },
      ],
      fetchedAt: null,
    });
    expect(index.vessels[0]!.name).toBeNull();
    expect(index.vessels[0]!.program).toBeNull();
    expect(index.vessels[1]!.name).toBe('LADOGA');
    expect(index.vessels[1]!.program).toBe('IRAN');
  });

  it('tolerates absent optional fields (name/imo/mmsi/program all optional)', () => {
    const index = normalizeSanctionsResponse({ vessels: [{}], fetchedAt: null });
    expect(index.vessels).toHaveLength(1);
    const v = index.vessels[0]!;
    expect(v.name).toBeNull();
    expect(v.imo).toBeNull();
    expect(v.mmsi).toBeNull();
    expect(v.program).toBeNull();
  });

  it('returns an empty index for an empty vessels list', () => {
    const index = normalizeSanctionsResponse({ vessels: [], fetchedAt: 123 });
    expect(index.vessels).toEqual([]);
    expect(index.mmsiSet.size).toBe(0);
    expect(index.imoSet.size).toBe(0);
    expect(index.fetchedAt).toBe(123);
  });

  it('throws ZodError on a structurally invalid envelope', () => {
    expect(() => normalizeSanctionsResponse({ foo: 'bar' })).toThrow(ZodError);
    expect(() => normalizeSanctionsResponse({ vessels: 'nope', fetchedAt: null })).toThrow(ZodError);
    expect(() => normalizeSanctionsResponse(null)).toThrow(ZodError);
    // fetchedAt is required (number | null) — a missing key is invalid.
    expect(() => normalizeSanctionsResponse({ vessels: [] })).toThrow(ZodError);
  });
});

// ─── buildSanctionsIndex ───────────────────────────────────────────────────────

describe('buildSanctionsIndex', () => {
  it('builds membership sets and detail maps from a normalized vessel list', () => {
    const vessels: SanctionedVessel[] = [
      { name: 'A', imo: '9201190', mmsi: '273430120', program: 'P1' },
      { name: 'B', imo: '9229823', mmsi: null, program: 'P2' },
    ];
    const index = buildSanctionsIndex(vessels, 42);
    expect(index.fetchedAt).toBe(42);
    expect(index.byMmsi.get('273430120')?.name).toBe('A');
    expect(index.byImo.get('9229823')?.name).toBe('B');
    expect(index.byImo.get('9201190')?.name).toBe('A');
  });

  it('keeps the first vessel seen for a duplicated identifier (deterministic)', () => {
    const vessels: SanctionedVessel[] = [
      { name: 'FIRST', imo: '9201190', mmsi: '273430120', program: 'P1' },
      { name: 'SECOND', imo: '9201190', mmsi: '273430120', program: 'P2' },
    ];
    const index = buildSanctionsIndex(vessels, null);
    expect(index.byImo.get('9201190')?.name).toBe('FIRST');
    expect(index.byMmsi.get('273430120')?.name).toBe('FIRST');
    expect(index.imoSet.size).toBe(1);
    expect(index.mmsiSet.size).toBe(1);
  });

  it('produces an empty index for an empty list', () => {
    const index = buildSanctionsIndex([], null);
    expect(index.mmsiSet.size).toBe(0);
    expect(index.imoSet.size).toBe(0);
    expect(index.byMmsi.size).toBe(0);
    expect(index.byImo.size).toBe(0);
  });
});

// ─── normalizeMmsi ─────────────────────────────────────────────────────────────

describe('normalizeMmsi', () => {
  it('accepts a canonical 9-digit string', () => {
    expect(normalizeMmsi('273430120')).toBe('273430120');
  });

  it('coerces a numeric MMSI to its string form (live ships carry strings, SDN strings)', () => {
    expect(normalizeMmsi(273430120)).toBe('273430120');
  });

  it('trims surrounding whitespace', () => {
    expect(normalizeMmsi('  273430120  ')).toBe('273430120');
  });

  it('rejects non-9-digit values', () => {
    expect(normalizeMmsi('12345')).toBeNull(); // too short
    expect(normalizeMmsi('1234567890')).toBeNull(); // too long
    expect(normalizeMmsi('27343012A')).toBeNull(); // non-numeric
    expect(normalizeMmsi('')).toBeNull();
  });

  it('returns null for null/undefined', () => {
    expect(normalizeMmsi(null)).toBeNull();
    expect(normalizeMmsi(undefined)).toBeNull();
  });
});

// ─── normalizeImo ──────────────────────────────────────────────────────────────

describe('normalizeImo', () => {
  it('accepts a canonical 7-digit string', () => {
    expect(normalizeImo('9201190')).toBe('9201190');
  });

  it('coerces a numeric IMO (live ships carry IMO as a number)', () => {
    expect(normalizeImo(9201190)).toBe('9201190');
  });

  it('rejects non-7-digit values', () => {
    expect(normalizeImo('12345')).toBeNull();
    expect(normalizeImo('12345678')).toBeNull();
    expect(normalizeImo('920119X')).toBeNull();
  });

  it('returns null for null/undefined', () => {
    expect(normalizeImo(null)).toBeNull();
    expect(normalizeImo(undefined)).toBeNull();
  });
});

// ─── isSanctioned (matching logic) ─────────────────────────────────────────────

describe('isSanctioned', () => {
  const index = normalizeSanctionsResponse(SANCTIONS_ENVELOPE);

  it('matches by MMSI', () => {
    expect(isSanctioned(index, '273430120', null)).toBe(true);
    expect(isSanctioned(index, '440133000', null)).toBe(true);
  });

  it('matches by IMO', () => {
    expect(isSanctioned(index, null, '9201190')).toBe(true);
    expect(isSanctioned(index, null, '9229823')).toBe(true);
  });

  it('matches a live ship carrying a numeric IMO against the string-keyed set', () => {
    // Ship.imo is `number` in the live data model — must still match.
    expect(isSanctioned(index, '999999999', 9201190)).toBe(true);
  });

  it('matches when either identifier hits, even if the other is clean', () => {
    // MMSI not listed, but IMO is → still sanctioned.
    expect(isSanctioned(index, '111111111', '9229823')).toBe(true);
    // IMO not listed, but MMSI is → still sanctioned.
    expect(isSanctioned(index, '273430120', '1234567')).toBe(true);
  });

  it('returns false when neither identifier is on the list', () => {
    expect(isSanctioned(index, '111111111', '1234567')).toBe(false);
  });

  it('returns false for null/undefined identifiers', () => {
    expect(isSanctioned(index, null, null)).toBe(false);
    expect(isSanctioned(index, undefined, undefined)).toBe(false);
  });

  it('returns false for malformed identifiers (never coerced into a match)', () => {
    expect(isSanctioned(index, '27343012', '920119')).toBe(false); // both one digit short
  });

  it('returns false against the shared empty index', () => {
    expect(isSanctioned(EMPTY_SANCTIONS_INDEX, '273430120', '9201190')).toBe(false);
  });
});

// ─── lookupSanction (detail resolution) ────────────────────────────────────────

describe('lookupSanction', () => {
  const index = normalizeSanctionsResponse(SANCTIONS_ENVELOPE);

  it('resolves the matched vessel detail by MMSI', () => {
    const hit = lookupSanction(index, '440133000', null);
    expect(hit?.name).toBe('NEW KONK');
    expect(hit?.program).toBe('DPRK');
  });

  it('resolves the matched vessel detail by IMO', () => {
    const hit = lookupSanction(index, null, '9229823');
    expect(hit?.name).toBe('PEACE');
    expect(hit?.program).toBe('IRAN');
  });

  it('prefers the MMSI match over the IMO match (more specific to the live vessel)', () => {
    // MMSI 273430120 → LADOGA; IMO 9229823 → PEACE. MMSI wins.
    const hit = lookupSanction(index, '273430120', '9229823');
    expect(hit?.name).toBe('LADOGA');
  });

  it('returns null when neither identifier matches', () => {
    expect(lookupSanction(index, '111111111', '1234567')).toBeNull();
  });

  it('returns null for null inputs', () => {
    expect(lookupSanction(index, null, null)).toBeNull();
  });
});
