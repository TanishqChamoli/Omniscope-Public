// @vitest-environment node
/**
 * Unit tests for the pure grouped entity search (src/lib/search/entitySearch.ts).
 *
 * No React / Zustand / DOM — searchEntities operates on plain EntityCandidate
 * lists, so it runs in the Node environment. Covers group ordering, per-group
 * capping, kind isolation, the blank-query short-circuit, omitted-kind handling,
 * and the result-count helper.
 */
import { describe, expect, it } from 'vitest';
import {
  searchEntities,
  countEntityResults,
  ENTITY_GROUP_ORDER,
  DEFAULT_PER_GROUP_LIMIT,
} from '../entitySearch';
import type { EntityCandidate, EntityKind } from '../types';

function cand(
  kind: EntityKind,
  id: string,
  label: string,
  terms: string[],
  lat: number | null = 0,
  lon: number | null = 0,
): EntityCandidate {
  return { kind, id, label, sublabel: id, terms, lat, lon };
}

describe('ENTITY_GROUP_ORDER', () => {
  it('is flights → ships → satellites → ports', () => {
    expect([...ENTITY_GROUP_ORDER]).toEqual(['flight', 'ship', 'satellite', 'port']);
  });
});

describe('searchEntities — blank query', () => {
  it('returns no groups for an empty / whitespace query', () => {
    const input = { flights: [cand('flight', 'a', 'ALPHA', ['alpha'])] };
    expect(searchEntities('', input)).toEqual([]);
    expect(searchEntities('   ', input)).toEqual([]);
  });
});

describe('searchEntities — grouping & ordering', () => {
  it('emits non-empty groups in ENTITY_GROUP_ORDER regardless of input order', () => {
    const groups = searchEntities('alpha', {
      // intentionally out of display order
      ports: [cand('port', 'p', 'ALPHA PORT', ['alpha port', 'alpha'])],
      satellites: [cand('satellite', 's', 'ALPHA-SAT', ['alpha-sat', 'alpha'], null, null)],
      flights: [cand('flight', 'f', 'ALPHA AIR', ['alpha air', 'alpha'])],
      ships: [cand('ship', 'h', 'ALPHA SHIP', ['alpha ship', 'alpha'])],
    });
    expect(groups.map((g) => g.kind)).toEqual(['flight', 'ship', 'satellite', 'port']);
  });

  it('omits groups that have no match', () => {
    const groups = searchEntities('maersk', {
      flights: [cand('flight', 'f', 'UAL123', ['ual123'])],
      ships: [cand('ship', 'h', 'MAERSK', ['maersk'])],
    });
    expect(groups.map((g) => g.kind)).toEqual(['ship']);
  });

  it('keeps each group restricted to its own kind', () => {
    const groups = searchEntities('star', {
      flights: [cand('flight', 'f', 'STARLINER', ['starliner'])],
      satellites: [cand('satellite', 's', 'STARLINK-1', ['starlink-1'], null, null)],
    });
    for (const g of groups) {
      for (const r of g.results) expect(r.kind).toBe(g.kind);
    }
  });
});

describe('searchEntities — per-group capping', () => {
  it('caps each category at the default limit', () => {
    const flights = Array.from({ length: 12 }, (_, i) =>
      cand('flight', `f${i}`, `FLT${i}`, [`flt${i}`, 'flt']),
    );
    const [group] = searchEntities('flt', { flights });
    expect(group!.results).toHaveLength(DEFAULT_PER_GROUP_LIMIT);
  });

  it('honours a custom per-group limit', () => {
    const ships = Array.from({ length: 8 }, (_, i) =>
      cand('ship', `s${i}`, `SHIP${i}`, [`ship${i}`, 'ship']),
    );
    const [group] = searchEntities('ship', { ships }, 3);
    expect(group!.results).toHaveLength(3);
  });
});

describe('searchEntities — ports', () => {
  it('matches ports by name (case-insensitive substring)', () => {
    const groups = searchEntities('rott', {
      ports: [
        cand('port', 'wpi:1', 'ROTTERDAM', ['rotterdam', 'netherlands']),
        cand('port', 'wpi:2', 'SINGAPORE', ['singapore']),
      ],
    });
    expect(groups).toHaveLength(1);
    expect(groups[0]!.kind).toBe('port');
    expect(groups[0]!.results.map((r) => r.label)).toEqual(['ROTTERDAM']);
  });
});

describe('searchEntities — omitted kinds', () => {
  it('treats omitted candidate lists as empty without throwing', () => {
    const groups = searchEntities('zzz', {});
    expect(groups).toEqual([]);
  });
});

describe('countEntityResults', () => {
  it('sums results across every group', () => {
    const groups = searchEntities('alpha', {
      flights: [cand('flight', 'f', 'ALPHA AIR', ['alpha'])],
      ships: [
        cand('ship', 'h1', 'ALPHA ONE', ['alpha one', 'alpha']),
        cand('ship', 'h2', 'ALPHA TWO', ['alpha two', 'alpha']),
      ],
    });
    expect(countEntityResults(groups)).toBe(3);
  });

  it('returns 0 for no groups', () => {
    expect(countEntityResults([])).toBe(0);
  });
});
