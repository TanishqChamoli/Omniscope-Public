// @vitest-environment node
/**
 * Unit tests for the pure unified-search ranking (src/lib/search/ranking.ts).
 *
 * No React / Zustand / DOM — ranking operates on plain EntityCandidate data, so
 * it runs in the Node environment. Covers the per-term tier scoring, the
 * best-tier reduction across a candidate's terms, and the full rank ordering
 * (tier → kind tie-break → label length → alphabetical) plus the blank-query
 * and limit edge cases.
 */
import { describe, expect, it } from 'vitest';
import {
  scoreTerm,
  bestTier,
  rankEntities,
  normalizeQuery,
  SCORE_EXACT,
  SCORE_PREFIX,
  SCORE_WORD_PREFIX,
  SCORE_SUBSTRING,
  NO_MATCH,
} from '../ranking';
import type { EntityCandidate } from '../types';

function flight(id: string, label: string, terms: string[]): EntityCandidate {
  return { kind: 'flight', id, label, sublabel: id.toUpperCase(), terms, lat: 0, lon: 0 };
}
function ship(id: string, label: string, terms: string[]): EntityCandidate {
  return { kind: 'ship', id, label, sublabel: `MMSI ${id}`, terms, lat: 0, lon: 0 };
}
function satellite(id: string, label: string, terms: string[]): EntityCandidate {
  return { kind: 'satellite', id, label, sublabel: `NORAD ${id}`, terms, lat: null, lon: null };
}

describe('normalizeQuery', () => {
  it('lowercases and trims', () => {
    expect(normalizeQuery('  UAL123  ')).toBe('ual123');
  });
});

describe('scoreTerm — tiers', () => {
  it('exact match (case-insensitive) is the top tier', () => {
    expect(scoreTerm('UAL123', 'ual123')).toBe(SCORE_EXACT);
  });

  it('whole-term prefix beats word-prefix', () => {
    expect(scoreTerm('ual123', 'ual')).toBe(SCORE_PREFIX);
  });

  it('word-prefix matches a token inside the term', () => {
    // "angel" is not a prefix of the whole string but is of the word "angeles"
    expect(scoreTerm('los angeles', 'angel')).toBe(SCORE_WORD_PREFIX);
  });

  it('substring is the weakest positive tier', () => {
    expect(scoreTerm('starlink-1234', 'rlin')).toBe(SCORE_SUBSTRING);
  });

  it('no match returns NO_MATCH', () => {
    expect(scoreTerm('starlink', 'qantas')).toBe(NO_MATCH);
  });

  it('empty query or empty term never matches', () => {
    expect(scoreTerm('anything', '')).toBe(NO_MATCH);
    expect(scoreTerm('', 'anything')).toBe(NO_MATCH);
  });
});

describe('bestTier — across a candidate’s terms', () => {
  it('picks the strongest matching term', () => {
    // hex is an exact match, callsign only a substring → exact wins
    const c = flight('abc123', 'UAL123', ['ual123', 'abc123', 'n12345']);
    expect(bestTier(c, 'abc123')).toBe(SCORE_EXACT);
  });

  it('returns NO_MATCH when no term matches', () => {
    const c = ship('123', 'EVER GIVEN', ['ever given', '123']);
    expect(bestTier(c, 'maersk')).toBe(NO_MATCH);
  });
});

describe('rankEntities — ordering & filtering', () => {
  it('returns [] for a blank query', () => {
    const c = [flight('abc123', 'UAL123', ['ual123', 'abc123'])];
    expect(rankEntities('   ', c)).toEqual([]);
  });

  it('excludes non-matching candidates', () => {
    const cands = [
      flight('abc123', 'UAL123', ['ual123', 'abc123']),
      ship('999', 'MAERSK', ['maersk', '999']),
    ];
    const out = rankEntities('ual', cands);
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('abc123');
  });

  it('orders by match tier first (prefix beats substring)', () => {
    const cands = [
      satellite('1', 'COSMOS 2251', ['cosmos 2251', '1']), // substring "sta"? no — use star
      flight('star1', 'STARLINER', ['starliner', 'star1']), // prefix of "star"
      ship('2', 'POLARSTAR', ['polarstar', '2']), // substring "star"
    ];
    const out = rankEntities('star', cands);
    // STARLINER (prefix) must rank above POLARSTAR (substring); COSMOS excluded.
    expect(out.map((r) => r.label)).toEqual(['STARLINER', 'POLARSTAR']);
    expect(out[0]!.score).toBe(SCORE_PREFIX);
    expect(out[1]!.score).toBe(SCORE_SUBSTRING);
  });

  it('breaks tier ties by kind: flight > ship > satellite', () => {
    const cands = [
      satellite('s', 'ALPHA-SAT', ['alpha-sat', 's']),
      ship('h', 'ALPHA', ['alpha', 'h']),
      flight('f', 'ALPHA', ['alpha', 'f']),
    ];
    const out = rankEntities('alpha', cands);
    expect(out.map((r) => r.kind)).toEqual(['flight', 'ship', 'satellite']);
  });

  it('breaks kind ties by shorter label, then alphabetically', () => {
    const cands = [
      flight('1', 'QANTAS LONGHAUL', ['qantas longhaul', '1']),
      flight('2', 'QANTAS', ['qantas', '2']),
    ];
    const out = rankEntities('qantas', cands);
    // Both flights, both prefix-tier → shorter "QANTAS" first.
    expect(out.map((r) => r.label)).toEqual(['QANTAS', 'QANTAS LONGHAUL']);
  });

  it('respects the result limit', () => {
    const cands = Array.from({ length: 50 }, (_, i) =>
      flight(`f${i}`, `FLT${i}`, [`flt${i}`, `f${i}`]),
    );
    expect(rankEntities('flt', cands, 5)).toHaveLength(5);
  });

  it('exposes the raw match tier as score (tie-breakers do not change it)', () => {
    const cands = [flight('abc', 'UAL', ['ual', 'abc'])];
    const out = rankEntities('ual', cands);
    expect(out[0]!.score).toBe(SCORE_EXACT);
  });

  it('matches numeric identifiers (hex / mmsi / norad)', () => {
    const cands = [
      flight('4ca7b2', 'BAW123', ['baw123', '4ca7b2']),
      ship('477123456', 'CMA CGM', ['cma cgm', '477123456']),
      satellite('25544', 'ISS (ZARYA)', ['iss (zarya)', '25544']),
    ];
    expect(rankEntities('4ca7b2', cands)[0]!.id).toBe('4ca7b2');
    expect(rankEntities('477123', cands)[0]!.id).toBe('477123456');
    expect(rankEntities('25544', cands)[0]!.id).toBe('25544');
  });
});
