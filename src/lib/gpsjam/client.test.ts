import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// idb-keyval uses IndexedDB, which the node test env lacks. Mock it so the
// cache is always a miss (get → undefined) and writes are no-ops.
vi.mock('idb-keyval', () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => undefined),
}));

import { buildGpsJamUrl, fetchGpsJamHexes } from './client';

const SAMPLE_CSV = [
  'hex,count_good_aircraft,count_bad_aircraft',
  '84004b5ffffffff,90,10', // 10% bad → kept
  '8401227ffffffff,100,0', // 0% bad → filtered (< 2%)
  '840124bffffffff,50,50', // 50% bad → kept
].join('\n');

function csvResponse(): Response {
  return new Response(SAMPLE_CSV, {
    status: 200,
    headers: { 'content-type': 'text/csv' },
  });
}

describe('buildGpsJamUrl', () => {
  it('builds the proxied .csv URL for a date', () => {
    expect(buildGpsJamUrl('2026-05-28')).toBe('/api/gpsjam/2026-05-28-h3_4.csv');
    expect(buildGpsJamUrl('2024-01-01')).toBe('/api/gpsjam/2024-01-01-h3_4.csv');
  });
});

describe('fetchGpsJamHexes', () => {
  beforeEach(() => {
    // Silence DEV-mode URL logging during tests.
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fetches the most recent day and returns hexes above the threshold', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => csvResponse());
    vi.stubGlobal('fetch', fetchMock);

    const { hexes, date } = await fetchGpsJamHexes();

    // 2 of 3 rows are >= 2% bad GPS.
    expect(hexes).toHaveLength(2);
    expect(hexes.every((h) => h.badPct >= 2)).toBe(true);
    expect(hexes.every((h) => h.boundary.length >= 6)).toBe(true);
    expect(date).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // First attempt targets a proxied .csv URL.
    const firstUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(firstUrl).toMatch(/^\/api\/gpsjam\/\d{4}-\d{2}-\d{2}-h3_4\.csv$/);
  });

  it('falls back to an older day when the most recent one 404s', async () => {
    let call = 0;
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => {
      call += 1;
      if (call === 1) return new Response('not found', { status: 404 });
      return csvResponse();
    });
    vi.stubGlobal('fetch', fetchMock);

    const { hexes } = await fetchGpsJamHexes();

    expect(call).toBe(2); // 404 once, then success
    expect(hexes.length).toBeGreaterThan(0);

    // The fallback URL is an older (different) date than the first attempt.
    const url1 = String(fetchMock.mock.calls[0]?.[0]);
    const url2 = String(fetchMock.mock.calls[1]?.[0]);
    expect(url1).not.toBe(url2);
  });

  it('throws a clear error when every recent day 404s', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 404 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchGpsJamHexes()).rejects.toThrow(/no data for the last/);
    // Walks back MAX_LOOKBACK_DAYS (4) days before giving up.
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
