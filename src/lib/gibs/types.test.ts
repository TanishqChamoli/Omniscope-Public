import { describe, it, expect } from 'vitest';
import {
  GIBS_LAYERS,
  GIBS_LAYER_ORDER,
  GIBS_WMTS_BASE,
  DEFAULT_GIBS_LAYER,
  formatGibsDate,
  resolveGibsTime,
  buildGibsUrlTemplate,
  gibsMimeType,
  type GibsLayerId,
} from './types';

const ALL_IDS: GibsLayerId[] = ['viirs-truecolor', 'black-marble', 'snow-cover', 'sea-ice'];

describe('GIBS_LAYERS catalog', () => {
  it('defines all four verified layers', () => {
    for (const id of ALL_IDS) {
      expect(GIBS_LAYERS[id]).toBeDefined();
      expect(GIBS_LAYERS[id]!.id).toBe(id);
    }
  });

  it('GIBS_LAYER_ORDER lists every layer exactly once', () => {
    expect([...GIBS_LAYER_ORDER].sort()).toEqual([...ALL_IDS].sort());
  });

  it('default layer is a valid catalog entry', () => {
    expect(GIBS_LAYERS[DEFAULT_GIBS_LAYER]).toBeDefined();
  });

  it('matches the verified layer names, matrix sets, formats, and levels', () => {
    expect(GIBS_LAYERS['viirs-truecolor']).toMatchObject({
      layerName: 'VIIRS_SNPP_CorrectedReflectance_TrueColor',
      tileMatrixSet: 'GoogleMapsCompatible_Level9',
      format: 'jpg',
      maxLevel: 9,
      dateStrategy: 'daily-recent',
    });
    expect(GIBS_LAYERS['black-marble']).toMatchObject({
      layerName: 'VIIRS_Black_Marble',
      tileMatrixSet: 'GoogleMapsCompatible_Level8',
      format: 'png',
      maxLevel: 8,
      dateStrategy: 'fixed',
      fixedDate: '2016-01-01',
    });
    expect(GIBS_LAYERS['snow-cover']).toMatchObject({
      layerName: 'MODIS_Terra_NDSI_Snow_Cover',
      tileMatrixSet: 'GoogleMapsCompatible_Level8',
      format: 'png',
      maxLevel: 8,
      dateStrategy: 'daily-recent',
    });
    expect(GIBS_LAYERS['sea-ice']).toMatchObject({
      layerName: 'AMSRU2_Sea_Ice_Concentration_25km',
      tileMatrixSet: 'GoogleMapsCompatible_Level6',
      format: 'png',
      maxLevel: 6,
      dateStrategy: 'fixed',
      fixedDate: '2025-09-01',
    });
  });

  it('every fixed-strategy layer supplies a fixedDate', () => {
    for (const id of ALL_IDS) {
      const c = GIBS_LAYERS[id]!;
      if (c.dateStrategy === 'fixed') {
        expect(c.fixedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
    }
  });
});

describe('formatGibsDate', () => {
  it('formats a UTC date as YYYY-MM-DD with zero-padding', () => {
    expect(formatGibsDate(new Date(Date.UTC(2026, 0, 5)))).toBe('2026-01-05');
    expect(formatGibsDate(new Date(Date.UTC(2025, 11, 31)))).toBe('2025-12-31');
  });
});

describe('resolveGibsTime', () => {
  const now = Date.UTC(2026, 5, 2); // 2026-06-02

  it('returns the pinned date for fixed-strategy layers', () => {
    expect(resolveGibsTime(GIBS_LAYERS['black-marble']!, 2, now)).toBe('2016-01-01');
    expect(resolveGibsTime(GIBS_LAYERS['sea-ice']!, 2, now)).toBe('2025-09-01');
  });

  it('returns today − offset for daily-recent layers', () => {
    expect(resolveGibsTime(GIBS_LAYERS['viirs-truecolor']!, 2, now)).toBe('2026-05-31');
    expect(resolveGibsTime(GIBS_LAYERS['snow-cover']!, 2, now)).toBe('2026-05-31');
  });

  it('honours a custom recent offset', () => {
    expect(resolveGibsTime(GIBS_LAYERS['viirs-truecolor']!, 0, now)).toBe('2026-06-02');
  });
});

describe('buildGibsUrlTemplate', () => {
  it('bakes layer/time/matrixset and keeps Cesium tile placeholders', () => {
    const url = buildGibsUrlTemplate(GIBS_LAYERS['viirs-truecolor']!, '2026-05-31');
    expect(url).toBe(
      `${GIBS_WMTS_BASE}/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/2026-05-31/GoogleMapsCompatible_Level9/{TileMatrix}/{TileRow}/{TileCol}.jpg`,
    );
  });

  it('uses the correct extension per layer format', () => {
    expect(buildGibsUrlTemplate(GIBS_LAYERS['black-marble']!, '2016-01-01')).toMatch(/\.png$/);
    expect(buildGibsUrlTemplate(GIBS_LAYERS['viirs-truecolor']!, '2026-05-31')).toMatch(/\.jpg$/);
  });

  it('resolves a default time when none is supplied', () => {
    const url = buildGibsUrlTemplate(GIBS_LAYERS['black-marble']!);
    expect(url).toContain('/2016-01-01/');
  });
});

describe('gibsMimeType', () => {
  it('maps format to a WMTS MIME type', () => {
    expect(gibsMimeType(GIBS_LAYERS['viirs-truecolor']!)).toBe('image/jpeg');
    expect(gibsMimeType(GIBS_LAYERS['black-marble']!)).toBe('image/png');
  });
});
