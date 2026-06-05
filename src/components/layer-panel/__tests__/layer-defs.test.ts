import { describe, it, expect } from 'vitest';
import {
  LAYER_DEFS,
  sectionTotal,
  filterLayerIds,
  childLayerIds,
  rootLayerIds,
  hasChildLayers,
  getLayerDef,
} from '../layer-defs';

// ─── LAYER_DEFS integrity ─────────────────────────────────────────────────────

describe('LAYER_DEFS', () => {
  it('has no duplicate IDs', () => {
    const ids = LAYER_DEFS.map((l) => l.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('every layer belongs to a known domain', () => {
    const validSections = new Set([
      'basemap',
      'aviation',
      'maritime',
      'space',
      'geophysical',
      'weather',
      'infrastructure',
      'news',
      'intel',
      'analysis',
    ]);
    for (const layer of LAYER_DEFS) {
      expect(validSections.has(layer.section), `layer "${layer.id}" has unknown section "${layer.section}"`).toBe(true);
    }
  });
});

// ─── sectionTotal ─────────────────────────────────────────────────────────────

describe('sectionTotal', () => {
  it('Basemap & Globe counts 9 layers (terrain, lighting, imagery, gibs-imagery, place-labels, photoreal, bloom, atmosphere-tint, imagery-grading)', () => {
    expect(sectionTotal('basemap')).toBe(9);
  });

  it('Aviation counts 7 layers (flights + its 2 derived children, airports, no-fly-zones, restricted-airspace, tfr)', () => {
    expect(sectionTotal('aviation')).toBe(7);
  });

  it('Maritime counts 4 layers (ships + its sanctioned-vessels child, seaports, submarine-cables)', () => {
    expect(sectionTotal('maritime')).toBe(4);
  });

  it('Space counts 3 layers (satellites, launches, aurora-oval)', () => {
    expect(sectionTotal('space')).toBe(3);
  });

  it('Geophysical counts 3 layers (earthquakes, volcanoes, tectonic-plates)', () => {
    expect(sectionTotal('geophysical')).toBe(3);
  });

  it('Weather & Climate counts 5 layers (cyclones, lightning, nws-alerts, wildfires, eonet)', () => {
    expect(sectionTotal('weather')).toBe(5);
  });

  it('Infrastructure counts 5 layers (power-plants + its nuclear-plants child, military-bases, pipelines, internet-infrastructure)', () => {
    expect(sectionTotal('infrastructure')).toBe(5);
  });

  it('News & Media counts 1 layer (events)', () => {
    expect(sectionTotal('news')).toBe(1);
  });

  it('Events & Intel counts 1 layer (gps-jamming)', () => {
    expect(sectionTotal('intel')).toBe(1);
  });

  it('Analysis Tools counts 2 layers (area-scan, traffic-heatmap)', () => {
    expect(sectionTotal('analysis')).toBe(2);
  });

  it('sum of all section totals equals total non-placeholder LAYER_DEFS count', () => {
    const grandTotal = LAYER_DEFS.filter((l) => !l.placeholder).length;
    const sectionSum =
      sectionTotal('basemap') +
      sectionTotal('aviation') +
      sectionTotal('maritime') +
      sectionTotal('space') +
      sectionTotal('geophysical') +
      sectionTotal('weather') +
      sectionTotal('infrastructure') +
      sectionTotal('news') +
      sectionTotal('intel') +
      sectionTotal('analysis');
    expect(sectionSum).toBe(grandTotal);
  });

  it('grand total is 40', () => {
    const grandTotal = LAYER_DEFS.filter((l) => !l.placeholder).length;
    expect(grandTotal).toBe(40);
  });
});

// ─── filterLayerIds ───────────────────────────────────────────────────────────

describe('filterLayerIds', () => {
  it('empty filter returns all layer IDs', () => {
    const result = filterLayerIds('');
    expect(result.size).toBe(LAYER_DEFS.length);
    for (const layer of LAYER_DEFS) {
      expect(result.has(layer.id)).toBe(true);
    }
  });

  it('filter "flights" matches only flights', () => {
    const result = filterLayerIds('flights');
    expect(result.has('flights')).toBe(true);
    expect(result.has('earthquakes')).toBe(false);
  });

  it('filter "place" matches place-labels (dash → space normalisation)', () => {
    const result = filterLayerIds('place');
    expect(result.has('place-labels')).toBe(true);
  });

  it('filter "gps" matches gps-jamming', () => {
    const result = filterLayerIds('gps');
    expect(result.has('gps-jamming')).toBe(true);
    expect(result.has('flights')).toBe(false);
  });

  it('filter is case-insensitive', () => {
    expect(filterLayerIds('SHIPS').has('ships')).toBe(true);
    expect(filterLayerIds('Terrain').has('terrain')).toBe(true);
  });

  it('filter with no matches returns empty set', () => {
    expect(filterLayerIds('zzznomatch').size).toBe(0);
  });
});

// ─── Domain membership ────────────────────────────────────────────────────────

describe('basemap domain membership', () => {
  const basemapLayers = LAYER_DEFS.filter((l) => l.section === 'basemap').map((l) => l.id);

  it.each(['terrain', 'lighting', 'imagery', 'gibs-imagery', 'place-labels', 'photoreal', 'bloom', 'atmosphere-tint', 'imagery-grading'])(
    '"%s" is in the basemap domain',
    (id) => {
      expect(basemapLayers).toContain(id);
    },
  );
});

describe('aviation domain membership', () => {
  const aviationLayers = LAYER_DEFS.filter((l) => l.section === 'aviation').map((l) => l.id);

  it.each(['flights', 'emergency-squawks', 'surveillance-aircraft', 'airports', 'no-fly-zones', 'restricted-airspace', 'tfr'])(
    '"%s" is in the aviation domain',
    (id) => {
      expect(aviationLayers).toContain(id);
    },
  );
});

describe('maritime domain membership', () => {
  const maritimeLayers = LAYER_DEFS.filter((l) => l.section === 'maritime').map((l) => l.id);

  it.each(['ships', 'sanctioned-vessels', 'seaports', 'submarine-cables'])(
    '"%s" is in the maritime domain',
    (id) => {
      expect(maritimeLayers).toContain(id);
    },
  );
});

describe('space domain membership', () => {
  const spaceLayers = LAYER_DEFS.filter((l) => l.section === 'space').map((l) => l.id);

  it.each(['satellites', 'launches', 'aurora-oval'])('"%s" is in the space domain', (id) => {
    expect(spaceLayers).toContain(id);
  });
});

describe('geophysical domain membership', () => {
  const geoLayers = LAYER_DEFS.filter((l) => l.section === 'geophysical').map((l) => l.id);

  it.each(['earthquakes', 'volcanoes', 'tectonic-plates'])(
    '"%s" is in the geophysical domain',
    (id) => {
      expect(geoLayers).toContain(id);
    },
  );
});

describe('weather domain membership', () => {
  const weatherLayers = LAYER_DEFS.filter((l) => l.section === 'weather').map((l) => l.id);

  it.each(['cyclones', 'lightning', 'nws-alerts', 'wildfires', 'eonet'])(
    '"%s" is in the weather domain',
    (id) => {
      expect(weatherLayers).toContain(id);
    },
  );
});

describe('infrastructure domain membership', () => {
  const infraLayers = LAYER_DEFS.filter((l) => l.section === 'infrastructure').map((l) => l.id);

  it.each(['power-plants', 'nuclear-plants', 'military-bases', 'pipelines', 'internet-infrastructure'])(
    '"%s" is in the infrastructure domain',
    (id) => {
      expect(infraLayers).toContain(id);
    },
  );

  it('submarine-cables and seaports are NOT in infrastructure (moved to maritime)', () => {
    expect(infraLayers).not.toContain('submarine-cables');
    expect(infraLayers).not.toContain('seaports');
  });
});

describe('news, intel & analysis domain membership', () => {
  it('events is in the news domain', () => {
    const newsLayers = LAYER_DEFS.filter((l) => l.section === 'news').map((l) => l.id);
    expect(newsLayers).toContain('events');
  });

  it('gps-jamming is in the intel domain', () => {
    const intelLayers = LAYER_DEFS.filter((l) => l.section === 'intel').map((l) => l.id);
    expect(intelLayers).toContain('gps-jamming');
  });

  it.each(['area-scan', 'traffic-heatmap'])('"%s" is in the analysis domain', (id) => {
    const analysisLayers = LAYER_DEFS.filter((l) => l.section === 'analysis').map((l) => l.id);
    expect(analysisLayers).toContain(id);
  });
});

// ─── Tree model (parentId / children / roots) ─────────────────────────────────

describe('layer tree model', () => {
  it('emergency-squawks is a child of flights', () => {
    expect(getLayerDef('emergency-squawks')?.parentId).toBe('flights');
  });

  it('surveillance-aircraft is a child of flights', () => {
    expect(getLayerDef('surveillance-aircraft')?.parentId).toBe('flights');
  });

  it('childLayerIds("flights") returns its two derived layers in registry order', () => {
    expect(childLayerIds('flights')).toEqual(['emergency-squawks', 'surveillance-aircraft']);
  });

  it('hasChildLayers is true for flights and false for a leaf layer', () => {
    expect(hasChildLayers('flights')).toBe(true);
    expect(hasChildLayers('earthquakes')).toBe(false);
    expect(hasChildLayers('emergency-squawks')).toBe(false);
  });

  it('childLayerIds returns an empty array for a leaf layer', () => {
    expect(childLayerIds('volcanoes')).toEqual([]);
  });

  it('childLayerIds("ships") returns its sanctioned-vessels child', () => {
    expect(childLayerIds('ships')).toEqual(['sanctioned-vessels']);
  });

  it('sanctioned-vessels is a child of ships', () => {
    expect(getLayerDef('sanctioned-vessels')?.parentId).toBe('ships');
  });

  it('hasChildLayers is true for ships (parents the sanctioned-vessels overlay)', () => {
    expect(hasChildLayers('ships')).toBe(true);
  });

  it('nuclear-plants is a child of power-plants', () => {
    expect(getLayerDef('nuclear-plants')?.parentId).toBe('power-plants');
  });

  it('childLayerIds("power-plants") returns its nuclear-plants child', () => {
    expect(childLayerIds('power-plants')).toEqual(['nuclear-plants']);
  });

  it('hasChildLayers is true for power-plants (parents the nuclear-plants overlay)', () => {
    expect(hasChildLayers('power-plants')).toBe(true);
  });

  it('rootLayerIds("infrastructure") keeps power-plants but excludes its nuclear-plants child', () => {
    const roots = rootLayerIds('infrastructure');
    expect(roots).toContain('power-plants');
    expect(roots).not.toContain('nuclear-plants');
  });

  it('rootLayerIds("aviation") excludes nested flight children but keeps flights', () => {
    const roots = rootLayerIds('aviation');
    expect(roots).toContain('flights');
    expect(roots).not.toContain('emergency-squawks');
    expect(roots).not.toContain('surveillance-aircraft');
  });

  it('rootLayerIds("aviation") preserves the panel render order (flights → airports → no-fly-zones → restricted-airspace → tfr)', () => {
    expect(rootLayerIds('aviation')).toEqual([
      'flights',
      'airports',
      'no-fly-zones',
      'restricted-airspace',
      'tfr',
    ]);
  });

  it('rootLayerIds("maritime") is exactly ships + seaports + submarine-cables (sanctioned-vessels nested under ships)', () => {
    expect(rootLayerIds('maritime')).toEqual(['ships', 'seaports', 'submarine-cables']);
  });

  it('rootLayerIds("basemap") returns all 9 basemap layers (none are nested)', () => {
    expect(rootLayerIds('basemap')).toEqual([
      'terrain',
      'lighting',
      'imagery',
      'gibs-imagery',
      'place-labels',
      'photoreal',
      'bloom',
      'atmosphere-tint',
      'imagery-grading',
    ]);
  });

  it('every child layer references an existing parent in the same section', () => {
    for (const layer of LAYER_DEFS) {
      if (!layer.parentId) continue;
      const parent = getLayerDef(layer.parentId);
      expect(parent, `parent "${layer.parentId}" of "${layer.id}" must exist`).toBeDefined();
      expect(parent?.section, `child "${layer.id}" must share its parent's section`).toBe(layer.section);
    }
  });

  it('no child layer is itself a parent (tree depth is 1 — no grandchildren yet)', () => {
    for (const layer of LAYER_DEFS) {
      if (layer.parentId) {
        expect(hasChildLayers(layer.id), `"${layer.id}" is both a child and a parent`).toBe(false);
      }
    }
  });

  it('getLayerDef returns undefined for an unknown id', () => {
    expect(getLayerDef('does-not-exist')).toBeUndefined();
  });
});
