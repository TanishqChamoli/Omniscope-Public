// @vitest-environment node
/**
 * Unit tests for the pure LayerPanel search helper (src/lib/layerSearch.ts).
 *
 * No React / Zustand / DOM — searchLayers operates on plain `{ id, section }`
 * descriptors, so it runs in the Node environment. Covers the blank-query
 * short-circuit, label / section / keyword / id matching, case-insensitivity,
 * the derived section set, purity, the graceful id fallback for un-mapped
 * layers, and a drift guard asserting every real LAYER_DEF has a search label.
 */
import { describe, it, expect } from 'vitest';
import {
  searchLayers,
  layerMatchesQuery,
  layerHaystack,
  normalizeQuery,
  LAYER_LABELS,
  SECTION_LABELS,
  type LayerSearchInput,
} from './layerSearch';
import { LAYER_DEFS } from '@/components/layer-panel/layer-defs';

// A small synthetic fixture so the matching tests don't depend on the live
// registry's exact contents (the registry is exercised separately below).
const FIXTURE: LayerSearchInput[] = [
  { id: 'flights', section: 'aviation' },
  { id: 'ships', section: 'maritime' },
  { id: 'earthquakes', section: 'geophysical' },
  { id: 'gps-jamming', section: 'intel' },
  { id: 'nws-alerts', section: 'weather' },
];

describe('normalizeQuery', () => {
  it('trims and lower-cases', () => {
    expect(normalizeQuery('  ShIPS  ')).toBe('ships');
  });

  it('reduces a whitespace-only query to empty', () => {
    expect(normalizeQuery('   ')).toBe('');
  });
});

describe('searchLayers — blank query (no filter)', () => {
  it('returns every id and section, with active=false', () => {
    const result = searchLayers('', FIXTURE);
    expect(result.active).toBe(false);
    expect(result.query).toBe('');
    expect(result.ids.size).toBe(FIXTURE.length);
    for (const layer of FIXTURE) {
      expect(result.ids.has(layer.id)).toBe(true);
      expect(result.sections.has(layer.section)).toBe(true);
    }
  });

  it('treats a whitespace-only query as blank', () => {
    const result = searchLayers('   ', FIXTURE);
    expect(result.active).toBe(false);
    expect(result.ids.size).toBe(FIXTURE.length);
  });
});

describe('searchLayers — label matching', () => {
  it('matches a layer by its human label substring', () => {
    const result = searchLayers('flight', FIXTURE);
    expect(result.active).toBe(true);
    expect(result.ids.has('flights')).toBe(true);
    expect(result.ids.has('ships')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(searchLayers('SHIPS', FIXTURE).ids.has('ships')).toBe(true);
    expect(searchLayers('Earthquakes', FIXTURE).ids.has('earthquakes')).toBe(true);
  });

  it('returns an empty id set (active) when nothing matches', () => {
    const result = searchLayers('zzznomatch', FIXTURE);
    expect(result.active).toBe(true);
    expect(result.ids.size).toBe(0);
    expect(result.sections.size).toBe(0);
  });
});

describe('searchLayers — id, section & keyword matching', () => {
  it('matches the dash-to-space id ("gps" → gps-jamming)', () => {
    expect(searchLayers('gps', FIXTURE).ids.has('gps-jamming')).toBe(true);
  });

  it('matches an alias keyword not present in the label ("quakes" → earthquakes)', () => {
    expect(searchLayers('quakes', FIXTURE).ids.has('earthquakes')).toBe(true);
  });

  it('matches a data-source keyword ("ais" → ships)', () => {
    expect(searchLayers('ais', FIXTURE).ids.has('ships')).toBe(true);
  });

  it('matches by section display name ("weather" → nws-alerts)', () => {
    const result = searchLayers('weather', FIXTURE);
    expect(result.ids.has('nws-alerts')).toBe(true);
    expect(result.sections.has('weather')).toBe(true);
  });

  it('matches by section id ("intel" → gps-jamming)', () => {
    expect(searchLayers('intel', FIXTURE).ids.has('gps-jamming')).toBe(true);
  });
});

describe('searchLayers — derived section set', () => {
  it('collects only sections that have ≥1 matching layer', () => {
    const result = searchLayers('flight', FIXTURE);
    expect([...result.sections]).toEqual(['aviation']);
  });

  it('section-name query surfaces every layer in that section (real registry)', () => {
    const result = searchLayers('weather & climate', LAYER_DEFS);
    const weatherIds = LAYER_DEFS.filter((l) => l.section === 'weather').map((l) => l.id);
    for (const id of weatherIds) {
      expect(result.ids.has(id), `expected "${id}" to match the weather section`).toBe(true);
    }
    expect(result.sections.has('weather')).toBe(true);
  });
});

describe('searchLayers — purity', () => {
  it('does not mutate the input array and returns fresh Sets each call', () => {
    const input = [...FIXTURE];
    const a = searchLayers('ship', input);
    const b = searchLayers('ship', input);
    expect(input).toEqual(FIXTURE);
    expect(a.ids).not.toBe(b.ids);
    expect([...a.ids]).toEqual([...b.ids]);
  });
});

describe('layerHaystack / layerMatchesQuery', () => {
  it('combines label, section label, section id, id words, and keywords', () => {
    const hay = layerHaystack({ id: 'gps-jamming', section: 'intel' });
    expect(hay).toContain('gps jamming'); // label, lower-cased
    expect(hay).toContain('events & intel'); // section label
    expect(hay).toContain('intel'); // section id
    expect(hay).toContain('spoofing'); // keyword
  });

  it('falls back to the dash-to-space id for an un-mapped layer (graceful)', () => {
    const unknown: LayerSearchInput = { id: 'future-layer', section: 'analysis' };
    expect(layerHaystack(unknown)).toContain('future layer');
    expect(layerMatchesQuery(unknown, 'future')).toBe(true);
  });

  it('a blank normalized query matches every layer', () => {
    expect(layerMatchesQuery({ id: 'ships', section: 'maritime' }, '')).toBe(true);
  });
});

// ─── Drift guard against the live registry ────────────────────────────────────

describe('search tables stay in sync with LAYER_DEFS', () => {
  it('every non-placeholder layer id has a search label', () => {
    for (const layer of LAYER_DEFS) {
      if (layer.placeholder) continue;
      expect(
        LAYER_LABELS[layer.id],
        `layer "${layer.id}" is missing a LAYER_LABELS entry (search would fall back to its id)`,
      ).toBeDefined();
    }
  });

  it('every section used by a layer has a SECTION_LABELS entry', () => {
    for (const layer of LAYER_DEFS) {
      expect(
        SECTION_LABELS[layer.section],
        `section "${layer.section}" is missing a SECTION_LABELS entry`,
      ).toBeDefined();
    }
  });

  it('every real layer id is findable by its own label', () => {
    for (const layer of LAYER_DEFS) {
      const label = LAYER_LABELS[layer.id];
      if (!label) continue;
      const result = searchLayers(label, LAYER_DEFS);
      expect(result.ids.has(layer.id), `"${layer.id}" should match its own label "${label}"`).toBe(true);
    }
  });
});
