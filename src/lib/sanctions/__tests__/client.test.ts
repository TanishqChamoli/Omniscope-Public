import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// idb-keyval uses IndexedDB, which the node test env lacks. Mock it so the
// cache is a miss by default (get → undefined) and writes are no-ops; an
// individual test can override `get` to exercise the cache-hit path.
vi.mock('idb-keyval', () => ({
  get: vi.fn(async () => undefined),
  set: vi.fn(async () => undefined),
}));

import { get as idbGet, set as idbSet } from 'idb-keyval';
import { fetchSanctions } from '../client';

// Real-shaped `/api/sanctions/vessels` envelope (mirrors proxy/sanctions.mjs).
const SANCTIONS_BODY = {
  vessels: [
    { name: 'LADOGA', imo: '9201190', mmsi: '273430120', program: 'RUSSIA-EO14024' },
    { name: 'PEACE', imo: '9229823', mmsi: null, program: 'IRAN' },
    { name: 'NEW KONK', imo: null, mmsi: '440133000', program: 'DPRK' },
  ],
  byImo: {},
  byMmsi: {},
  fetchedAt: 1700000000000,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('fetchSanctions', () => {
  beforeEach(() => {
    vi.mocked(idbGet).mockResolvedValue(undefined); // default: cache miss
    vi.mocked(idbSet).mockResolvedValue(undefined);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.mocked(idbGet).mockReset();
    vi.mocked(idbSet).mockReset();
  });

  it('fetches the proxied endpoint and builds a normalized index', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => jsonResponse(SANCTIONS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const index = await fetchSanctions();

    expect(index.vessels).toHaveLength(3);
    expect(index.mmsiSet.has('273430120')).toBe(true);
    expect(index.imoSet.has('9229823')).toBe(true);
    expect(index.fetchedAt).toBe(1700000000000);

    // Hits the proxied sanctions URL.
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/sanctions/vessels');
    // Caches the result for subsequent sessions.
    expect(idbSet).toHaveBeenCalledTimes(1);
  });

  it('serves a fresh IndexedDB cache without hitting the network', async () => {
    vi.mocked(idbGet).mockResolvedValue({
      cachedAt: Date.now(), // fresh — within the 24 h TTL
      vessels: SANCTIONS_BODY.vessels.map((v) => ({
        name: v.name,
        imo: v.imo,
        mmsi: v.mmsi,
        program: v.program,
      })),
      sourceFetchedAt: 1700000000000,
    });
    const fetchMock = vi.fn(async () => jsonResponse(SANCTIONS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const index = await fetchSanctions();

    expect(fetchMock).not.toHaveBeenCalled(); // cache hit → no network
    expect(index.vessels).toHaveLength(3);
    expect(index.mmsiSet.has('273430120')).toBe(true);
  });

  it('ignores a stale cache (older than the TTL) and refetches', async () => {
    vi.mocked(idbGet).mockResolvedValue({
      cachedAt: Date.now() - 25 * 60 * 60 * 1000, // 25 h old → stale
      vessels: [],
      sourceFetchedAt: 0,
    });
    const fetchMock = vi.fn(async () => jsonResponse(SANCTIONS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const index = await fetchSanctions();

    expect(fetchMock).toHaveBeenCalledTimes(1); // stale → network fetch
    expect(index.vessels).toHaveLength(3);
  });

  it('throws a clear error on a non-OK HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}, 503)));
    await expect(fetchSanctions()).rejects.toThrow(/Sanctions fetch error: 503/);
  });

  it('throws when the body is not valid JSON', async () => {
    const badResponse = new Response('<html>not json</html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    vi.stubGlobal('fetch', vi.fn(async () => badResponse));
    await expect(fetchSanctions()).rejects.toThrow(/not valid JSON/);
  });

  it('throws when the dataset is empty (server cache still warming up)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ vessels: [], fetchedAt: null })));
    await expect(fetchSanctions()).rejects.toThrow(/empty/);
  });

  it('propagates an AbortError when the signal is already aborted', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      return jsonResponse(SANCTIONS_BODY);
    });
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    controller.abort();
    await expect(fetchSanctions(controller.signal)).rejects.toThrow();
  });

  it('times out (and rejects) when the fetch hangs past the timeout ceiling', async () => {
    vi.useFakeTimers();
    try {
      // A fetch that never settles on its own but rejects when its signal is
      // aborted — models a slow / unreachable proxy that would otherwise wedge
      // the layer on an eternal "Loading OFAC SDN list…" spinner.
      const fetchMock = vi.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const promise = fetchSanctions();
      // Attach the rejection handler BEFORE advancing time so the eventual
      // rejection is never momentarily unhandled.
      const expectation = expect(promise).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(15_000);
      await expectation;

      expect(fetchMock).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
