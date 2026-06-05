import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchVolcanoes } from './client';
import { eonetEventSchema, usgsVolcanoSchema } from './types';

describe('eonetEventSchema', () => {
  it('parses an EONET event with a Smithsonian cross-reference', () => {
    const parsed = eonetEventSchema.parse({
      id: 'EONET_20103',
      title: 'Rincon de la Vieja Volcano, Costa Rica',
      description: null,
      closed: null,
      categories: [{ id: 'volcanoes', title: 'Volcanoes' }],
      sources: [{ id: 'SIVolcano', url: 'https://volcano.si.edu/volcano.cfm?vn=345020' }],
      geometry: [
        { date: '2026-04-27T00:00:00Z', type: 'Point', coordinates: [-85.3364, 10.8314] },
      ],
    });
    expect(parsed.id).toBe('EONET_20103');
    expect(parsed.geometry[0]?.coordinates).toEqual([-85.3364, 10.8314]);
  });

  it('accepts events with a null description and no sources', () => {
    const parsed = eonetEventSchema.parse({
      id: 'EONET_1',
      title: 'Lone Volcano, Nowhere',
      geometry: [{ coordinates: [0, 0] }],
    });
    expect(parsed.sources).toBeUndefined();
  });
});

describe('usgsVolcanoSchema', () => {
  it('parses the elevated endpoint fields (lat/long/vnum/noticeSynopsis)', () => {
    const parsed = usgsVolcanoSchema.parse({
      vName: 'Great Sitkin',
      vnum: '311120',
      lat: 52.0765,
      long: -176.1109,
      alertLevel: 'WATCH',
      colorCode: 'ORANGE',
      noticeSynopsis: 'Slow eruption of lava continues within the summit crater.',
    });
    expect(parsed.lat).toBe(52.0765);
    expect(parsed.long).toBe(-176.1109);
    expect(parsed.vnum).toBe('311120');
    expect(parsed.noticeSynopsis).toContain('lava');
  });
});

const EONET_PAYLOAD = {
  title: 'EONET Events',
  events: [
    {
      id: 'EONET_20103',
      title: 'Rincon de la Vieja Volcano, Costa Rica',
      description: null,
      closed: null,
      categories: [{ id: 'volcanoes', title: 'Volcanoes' }],
      sources: [{ id: 'SIVolcano', url: 'https://volcano.si.edu/volcano.cfm?vn=345020' }],
      geometry: [
        { date: '2026-04-27T00:00:00Z', type: 'Point', coordinates: [-85.3364, 10.8314] },
      ],
    },
    {
      id: 'EONET_20200',
      title: 'Etna Volcano, Italy',
      description: null,
      closed: null,
      categories: [{ id: 'volcanoes', title: 'Volcanoes' }],
      sources: [{ id: 'SIVolcano', url: 'https://volcano.si.edu/volcano.cfm?vn=211060' }],
      geometry: [
        { date: '2026-05-20T00:00:00Z', type: 'Point', coordinates: [14.999, 37.748] },
      ],
    },
  ],
};

describe('fetchVolcanoes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('maps EONET events into Volcano records and extracts smithsonianNumber', async () => {
    // EONET succeeds, USGS returns an empty array.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('eonet')) {
          return new Response(JSON.stringify(EONET_PAYLOAD), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const result = await fetchVolcanoes();
    const rincon = result.volcanoes.find((v) => v.name === 'Rincon de la Vieja');

    expect(result.isFallback).toBe(false);
    expect(rincon).toBeDefined();
    expect(rincon?.source).toBe('eonet');
    expect(rincon?.status).toBe('unrest');
    expect(rincon?.country).toBe('Costa Rica');
    // GeoJSON [lon, lat] → latitude is index [1].
    expect(rincon?.latitude).toBe(10.8314);
    expect(rincon?.longitude).toBe(-85.3364);
    expect(rincon?.smithsonianNumber).toBe('345020');
    expect(rincon?.lastEruption).toBe('2026-04-27T00:00:00Z');
  });

  it('merges USGS alert data into EONET entries by Smithsonian number (vnum)', async () => {
    const usgsPayload = [
      {
        vName: 'Mt Etna (USGS naming differs)',
        vnum: '211060',
        lat: 37.748,
        long: 14.999,
        alertLevel: 'WARNING',
        colorCode: 'RED',
        noticeSynopsis: 'Lava fountaining from the summit craters.',
      },
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('eonet')) {
          return new Response(JSON.stringify(EONET_PAYLOAD), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(usgsPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const result = await fetchVolcanoes();
    // Despite the differing name, the merge joins on vnum=211060.
    const etna = result.volcanoes.find((v) => v.smithsonianNumber === '211060');

    expect(result.isFallback).toBe(false);
    expect(etna).toBeDefined();
    expect(etna?.name).toBe('Etna');
    expect(etna?.alertLevel).toBe('Warning');
    expect(etna?.status).toBe('erupting');
    expect(etna?.description).toContain('Lava fountaining');
    // No duplicate USGS entry was appended for the same volcano.
    expect(result.volcanoes.filter((v) => v.smithsonianNumber === '211060')).toHaveLength(1);
  });

  it('stays live (isFallback=false) when EONET succeeds but USGS fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('eonet')) {
          return new Response(JSON.stringify(EONET_PAYLOAD), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('boom', { status: 500 });
      }),
    );

    const result = await fetchVolcanoes();
    expect(result.isFallback).toBe(false);
    expect(result.volcanoes.length).toBe(2);
    expect(result.failReasons.some((r) => r.startsWith('USGS'))).toBe(true);
  });

  it('falls back to the static dataset only when both APIs fail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('boom', { status: 500 })),
    );

    const result = await fetchVolcanoes();
    expect(result.isFallback).toBe(true);
    expect(result.volcanoes.length).toBeGreaterThan(0);
    expect(result.volcanoes.every((v) => v.source === 'fallback')).toBe(true);
    expect(result.failReasons.length).toBeGreaterThan(0);
  });
});
