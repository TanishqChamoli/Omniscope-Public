/**
 * Unit tests for useSelectedShipTrail helpers.
 *
 * Tests the pure/testable functions in `src/lib/ships/useSelectedShipTrail.ts`
 * without a live backend:
 *  - buildShipHistoryUrl — URL construction
 *  - fetchShipHistory    — response parsing (using fetch mock)
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  buildShipHistoryUrl,
  fetchShipHistory,
} from '../useSelectedShipTrail';

// ---------------------------------------------------------------------------
// buildShipHistoryUrl
// ---------------------------------------------------------------------------

describe('buildShipHistoryUrl', () => {
  it('builds the correct URL for a given MMSI and minutes', () => {
    const url = buildShipHistoryUrl('123456789', 60);
    expect(url).toBe('/api/ships/history?mmsi=123456789&minutes=60');
  });

  it('URL-encodes special characters in MMSI', () => {
    const url = buildShipHistoryUrl('a b+c', 30);
    // encodeURIComponent encodes space → %20, + → %2B, but here + in MMSI → %2B
    expect(url).toBe('/api/ships/history?mmsi=a%20b%2Bc&minutes=30');
  });

  it('uses different minute values', () => {
    expect(buildShipHistoryUrl('111', 15)).toContain('minutes=15');
    expect(buildShipHistoryUrl('222', 180)).toContain('minutes=180');
  });
});

// ---------------------------------------------------------------------------
// fetchShipHistory — response parsing
// ---------------------------------------------------------------------------

const MMSI = '987654321';
const T0 = 1_700_000_000_000; // arbitrary epoch ms

const validPayload = {
  mmsi: MMSI,
  total: 3,
  points: [
    { ts: T0,         lat: 51.1, lon: -1.2, sog: 5.0,  cog: 90,  heading: 88 },
    { ts: T0 + 60000, lat: 51.2, lon: -1.1, sog: 5.2,  cog: 91,  heading: null },
    { ts: T0 + 120000, lat: 51.3, lon: -1.0, sog: null, cog: null, heading: null },
  ],
};

describe('fetchShipHistory — response parsing', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns parsed trail on 200 OK', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => validPayload,
    } as Response);

    const result = await fetchShipHistory(MMSI, 60);
    expect(result.mmsi).toBe(MMSI);
    expect(result.points).toHaveLength(3);
    expect(result.points[0]).toMatchObject({ ts: T0, lat: 51.1, lon: -1.2, sog: 5.0, cog: 90, heading: 88 });
  });

  it('maps null sog/cog/heading onto points', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => validPayload,
    } as Response);

    const { points } = await fetchShipHistory(MMSI, 60);
    const thirdPoint = points[2]!;
    expect(thirdPoint.sog).toBeNull();
    expect(thirdPoint.cog).toBeNull();
    expect(thirdPoint.heading).toBeNull();
  });

  it('returns empty points array when payload has no points', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ mmsi: MMSI, total: 0 }), // no `points` field
    } as Response);

    const { points } = await fetchShipHistory(MMSI, 60);
    expect(points).toHaveLength(0);
  });

  it('throws on non-2xx response', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
    } as Response);

    await expect(fetchShipHistory(MMSI, 60)).rejects.toThrow('404');
  });

  it('passes the abort signal to fetch', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => validPayload,
    } as Response);
    globalThis.fetch = mockFetch;

    const controller = new AbortController();
    await fetchShipHistory(MMSI, 60, controller.signal);
    expect(mockFetch).toHaveBeenCalledWith(
      expect.stringContaining(MMSI),
      { signal: controller.signal },
    );
  });
});
