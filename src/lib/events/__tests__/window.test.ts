/**
 * Tests for the playback windowed-events client + pure filtering helpers.
 *
 * Covers:
 *   - parseEventsWindowResponse: envelope validation, per-row drop, coercion
 *   - windowEventToOmniscope: ACLED / GDACS / GDELT reconstruction via the
 *     shared live normalizers (field semantics + ts → ISO date)
 *   - isEventVisibleAt: trailing-window boundaries (inclusive edges, no future)
 *   - eventFadeAlpha: fresh = 1, far edge = minAlpha, midpoint, out-of-window = 0
 *   - fetchEventsWindow: fail-safe ([] on network/HTTP/JSON/abort) + URL building
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  parseEventsWindowResponse,
  windowEventToOmniscope,
  isEventVisibleAt,
  eventFadeAlpha,
  fetchEventsWindow,
  EVENT_VISIBILITY_WINDOW_MS,
  EVENT_FADE_MIN_ALPHA,
} from '../window';
import type { AcledEvent, GdacsEvent, GdeltEvent, AsamEvent } from '../types';
import type { WindowEvent } from '../window';

// ---------------------------------------------------------------------------
// Wire-row fixtures (the shape `/api/events/window` returns)
// ---------------------------------------------------------------------------

const TS = Date.UTC(2023, 10, 15, 12, 0, 0); // 2023-11-15T12:00:00.000Z
const ISO = new Date(TS).toISOString();

function acledRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'acled',
    id: 'a1',
    ts: TS,
    lat: 12.5,
    lon: 34.5,
    category: 'Battles',
    title: 'Armed clash near town',
    summary: 'Reporter notes here',
    severity: 3,
    url: null,
    raw: {
      subEventType: 'Armed clash',
      actor1: 'Group A',
      actor2: 'Group B',
      country: 'Examplestan',
      location: 'Capital City',
      sourceName: 'Local Reporter',
    },
    ...overrides,
  };
}

function gdacsRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'gdacs',
    id: 'EQ:1000123',
    ts: TS,
    lat: -8.1,
    lon: 120.3,
    category: 'EQ',
    title: 'Earthquake M5.5',
    summary: 'Magnitude 5.5 earthquake',
    severity: null,
    url: null,
    raw: {
      alertLevel: 'Orange',
      toDate: '2023-11-16T00:00:00.000Z',
      severity: 'Magnitude 5.5M, Depth 10km',
    },
    ...overrides,
  };
}

function gdeltRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'gdelt',
    id: '99887766',
    ts: TS,
    lat: 48.85,
    lon: 2.35,
    category: '19',
    title: 'Paris, France',
    summary: null,
    severity: -4.5,
    url: 'https://news.example/article',
    raw: {
      actor1: 'POLICE',
      actor2: 'PROTESTERS',
      eventRootCode: 19,
      quadClass: 4,
      numMentions: 12,
      avgTone: -6.3,
    },
    ...overrides,
  };
}

function asamRow(overrides: Record<string, unknown> = {}) {
  return {
    source: 'asam',
    id: '2024-058',
    ts: TS,
    lat: 14.5,
    lon: 43.2,
    category: 'Fired Upon',
    title: 'Vessel fired upon in Gulf of Aden',
    summary: 'A merchant vessel was fired upon by armed men in two skiffs.',
    severity: null,
    url: null,
    raw: {
      navArea: 'NAVAREA IX',
      subreg: '62',
      hostility: 'Fired Upon',
      victim: 'MV Example Trader',
      aggressor: 'Two skiffs, armed men',
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// parseEventsWindowResponse
// ---------------------------------------------------------------------------

describe('parseEventsWindowResponse', () => {
  it('parses a valid mixed-source envelope', () => {
    const out = parseEventsWindowResponse({ events: [acledRow(), gdacsRow(), gdeltRow()] });
    expect(out).toHaveLength(3);
    expect(out.map((e) => e.source)).toEqual(['acled', 'gdacs', 'gdelt']);
    expect(out[0]!.id).toBe('a1');
    expect(out[0]!.ts).toBe(TS);
  });

  it('accepts asam rows (source enum includes asam)', () => {
    const out = parseEventsWindowResponse({ events: [asamRow()] });
    expect(out).toHaveLength(1);
    expect(out[0]!.source).toBe('asam');
    expect(out[0]!.id).toBe('2024-058');
    expect(out[0]!.raw).toMatchObject({ victim: 'MV Example Trader' });
  });

  it('returns [] for a malformed envelope (not an object)', () => {
    expect(parseEventsWindowResponse(null)).toEqual([]);
    expect(parseEventsWindowResponse('nope')).toEqual([]);
    expect(parseEventsWindowResponse(42)).toEqual([]);
  });

  it('returns [] when `events` is missing or not an array', () => {
    expect(parseEventsWindowResponse({})).toEqual([]);
    expect(parseEventsWindowResponse({ events: 'x' })).toEqual([]);
  });

  it('drops individual malformed rows but keeps valid ones', () => {
    const out = parseEventsWindowResponse({
      events: [
        acledRow(),
        { source: 'acled', id: 'bad', lat: 1, lon: 2 }, // missing ts → dropped
        { source: 'unknown', id: 'x', ts: TS, lat: 1, lon: 2 }, // bad source → dropped
        gdeltRow(),
      ],
    });
    expect(out).toHaveLength(2);
    expect(out.map((e) => e.id)).toEqual(['a1', '99887766']);
  });

  it('drops rows with non-finite lat/lon', () => {
    const out = parseEventsWindowResponse({
      events: [acledRow({ lat: 'not-a-number' }), acledRow({ id: 'ok' })],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('ok');
  });

  it('coerces string-encoded numerics (ts/lat/lon) so valid rows survive', () => {
    const out = parseEventsWindowResponse({
      events: [acledRow({ ts: String(TS), lat: '12.5', lon: '34.5' })],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.ts).toBe(TS);
    expect(out[0]!.lat).toBeCloseTo(12.5);
  });

  it('normalises absent nullable fields to null', () => {
    const out = parseEventsWindowResponse({
      events: [{ source: 'gdelt', id: 'g', ts: TS, lat: 1, lon: 2 }],
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.category).toBeNull();
    expect(out[0]!.title).toBeNull();
    expect(out[0]!.severity).toBeNull();
    expect(out[0]!.raw).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// windowEventToOmniscope
// ---------------------------------------------------------------------------

describe('windowEventToOmniscope', () => {
  it('reconstructs an ACLED event with raw extras + ts→ISO date', () => {
    const [we] = parseEventsWindowResponse({ events: [acledRow()] });
    const ev = windowEventToOmniscope(we!) as AcledEvent;
    expect(ev).not.toBeNull();
    expect(ev.source).toBe('acled');
    expect(ev.id).toBe('a1');
    expect(ev.eventType).toBe('Battles');
    expect(ev.subEventType).toBe('Armed clash');
    expect(ev.actor1).toBe('Group A');
    expect(ev.actor2).toBe('Group B');
    expect(ev.fatalities).toBe(3);
    expect(ev.country).toBe('Examplestan');
    expect(ev.location).toBe('Capital City');
    expect(ev.notes).toBe('Reporter notes here');
    expect(ev.sourceName).toBe('Local Reporter');
    expect(ev.date).toBe(ISO);
  });

  it('reconstructs a GDACS event (alertLevel, name, dates, severity string)', () => {
    const [we] = parseEventsWindowResponse({ events: [gdacsRow()] });
    const ev = windowEventToOmniscope(we!) as GdacsEvent;
    expect(ev.source).toBe('gdacs');
    expect(ev.id).toBe('EQ:1000123');
    expect(ev.eventType).toBe('EQ');
    expect(ev.alertLevel).toBe('Orange');
    expect(ev.name).toBe('Earthquake M5.5');
    expect(ev.description).toBe('Magnitude 5.5 earthquake');
    expect(ev.fromDate).toBe(ISO);
    expect(ev.toDate).toBe('2023-11-16T00:00:00.000Z');
    expect(ev.severity).toBe('Magnitude 5.5M, Depth 10km');
  });

  it('reconstructs a GDELT event (actors, codes, goldstein from severity)', () => {
    const [we] = parseEventsWindowResponse({ events: [gdeltRow()] });
    const ev = windowEventToOmniscope(we!) as GdeltEvent;
    expect(ev.source).toBe('gdelt');
    expect(ev.id).toBe('99887766');
    expect(ev.actor1).toBe('POLICE');
    expect(ev.actor2).toBe('PROTESTERS');
    expect(ev.rootCode).toBe(19);
    expect(ev.quadClass).toBe(4);
    expect(ev.goldstein).toBe(-4.5);
    expect(ev.numMentions).toBe(12);
    expect(ev.avgTone).toBe(-6.3);
    expect(ev.locationName).toBe('Paris, France');
    expect(ev.sourceUrl).toBe('https://news.example/article');
    expect(ev.date).toBe(ISO);
  });

  it('falls back to category for GDELT rootCode when raw.eventRootCode is absent', () => {
    const [we] = parseEventsWindowResponse({
      events: [gdeltRow({ category: '14', raw: { quadClass: 3 } })],
    });
    const ev = windowEventToOmniscope(we!) as GdeltEvent;
    expect(ev.rootCode).toBe(14);
    expect(ev.quadClass).toBe(3);
  });

  it('defaults a missing GDACS alertLevel to Green', () => {
    const [we] = parseEventsWindowResponse({ events: [gdacsRow({ raw: {} })] });
    const ev = windowEventToOmniscope(we!) as GdacsEvent;
    expect(ev.alertLevel).toBe('Green');
  });

  it('treats null ACLED severity as 0 fatalities', () => {
    const [we] = parseEventsWindowResponse({ events: [acledRow({ severity: null })] });
    const ev = windowEventToOmniscope(we!) as AcledEvent;
    expect(ev.fatalities).toBe(0);
  });

  it('reconstructs an ASAM piracy event (hostility, victim/aggressor, navArea from raw)', () => {
    const [we] = parseEventsWindowResponse({ events: [asamRow()] });
    const ev = windowEventToOmniscope(we!) as AsamEvent;
    expect(ev).not.toBeNull();
    expect(ev.source).toBe('asam');
    expect(ev.id).toBe('2024-058');
    expect(ev.ts).toBe(TS);
    expect(ev.lat).toBeCloseTo(14.5);
    expect(ev.lon).toBeCloseTo(43.2);
    expect(ev.title).toBe('Vessel fired upon in Gulf of Aden');
    expect(ev.summary).toBe('A merchant vessel was fired upon by armed men in two skiffs.');
    expect(ev.category).toBe('Fired Upon');
    expect(ev.navArea).toBe('NAVAREA IX');
    expect(ev.victim).toBe('MV Example Trader');
    expect(ev.aggressor).toBe('Two skiffs, armed men');
  });

  it('nulls ASAM raw extras when the raw bag is absent', () => {
    const [we] = parseEventsWindowResponse({ events: [asamRow({ raw: null, summary: null, category: null, title: null })] });
    const ev = windowEventToOmniscope(we!) as AsamEvent;
    expect(ev.source).toBe('asam');
    expect(ev.navArea).toBeNull();
    expect(ev.victim).toBeNull();
    expect(ev.aggressor).toBeNull();
    expect(ev.summary).toBeNull();
    expect(ev.category).toBeNull();
    expect(ev.title).toBe(''); // absent title coalesces to empty string
  });

  it('returns null for an unknown non-gdelt source (never mis-normalised as GDELT)', () => {
    // Bypass Zod (which would reject the source) to exercise the guard directly.
    const rogue = { ...asamRow(), source: 'mystery' } as unknown as WindowEvent;
    expect(windowEventToOmniscope(rogue)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// isEventVisibleAt
// ---------------------------------------------------------------------------

describe('isEventVisibleAt', () => {
  const NOW = Date.UTC(2026, 0, 10, 0, 0, 0);
  const W = EVENT_VISIBILITY_WINDOW_MS;

  it('shows an event whose ts === currentTime (fresh)', () => {
    expect(isEventVisibleAt(NOW, NOW)).toBe(true);
  });

  it('shows an event exactly at the trailing edge (currentTime - window)', () => {
    expect(isEventVisibleAt(NOW - W, NOW)).toBe(true);
  });

  it('hides an event 1 ms older than the trailing edge', () => {
    expect(isEventVisibleAt(NOW - W - 1, NOW)).toBe(false);
  });

  it('hides a future event (ts > currentTime) — playback never reveals the future', () => {
    expect(isEventVisibleAt(NOW + 1, NOW)).toBe(false);
  });

  it('shows an event in the middle of the window', () => {
    expect(isEventVisibleAt(NOW - W / 2, NOW)).toBe(true);
  });

  it('respects a custom window width', () => {
    const customW = 60 * 60 * 1000; // 1 h
    expect(isEventVisibleAt(NOW - customW, NOW, customW)).toBe(true);
    expect(isEventVisibleAt(NOW - customW - 1, NOW, customW)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// eventFadeAlpha
// ---------------------------------------------------------------------------

describe('eventFadeAlpha', () => {
  const NOW = Date.UTC(2026, 0, 10, 0, 0, 0);
  const W = EVENT_VISIBILITY_WINDOW_MS;

  it('returns 1 for a fresh event (ts === currentTime)', () => {
    expect(eventFadeAlpha(NOW, NOW)).toBe(1);
  });

  it('returns minAlpha at the far (oldest) edge of the window', () => {
    expect(eventFadeAlpha(NOW - W, NOW)).toBeCloseTo(EVENT_FADE_MIN_ALPHA, 6);
  });

  it('returns the linear midpoint alpha at half the window age', () => {
    const expected = 1 - 0.5 * (1 - EVENT_FADE_MIN_ALPHA);
    expect(eventFadeAlpha(NOW - W / 2, NOW)).toBeCloseTo(expected, 6);
  });

  it('returns 0 for an event older than the window', () => {
    expect(eventFadeAlpha(NOW - W - 1, NOW)).toBe(0);
  });

  it('returns 0 for a future event', () => {
    expect(eventFadeAlpha(NOW + 1000, NOW)).toBe(0);
  });

  it('decreases monotonically as an event ages', () => {
    const a0 = eventFadeAlpha(NOW, NOW);
    const a1 = eventFadeAlpha(NOW - W * 0.25, NOW);
    const a2 = eventFadeAlpha(NOW - W * 0.5, NOW);
    const a3 = eventFadeAlpha(NOW - W * 0.75, NOW);
    expect(a0).toBeGreaterThan(a1);
    expect(a1).toBeGreaterThan(a2);
    expect(a2).toBeGreaterThan(a3);
  });

  it('honours a custom minAlpha floor', () => {
    expect(eventFadeAlpha(NOW - W, NOW, W, 0.5)).toBeCloseTo(0.5, 6);
  });
});

// ---------------------------------------------------------------------------
// fetchEventsWindow — fail-safe + URL building
// ---------------------------------------------------------------------------

describe('fetchEventsWindow', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parses a valid response into WindowEvents', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ events: [acledRow(), gdeltRow()] }) }),
    );
    const out = await fetchEventsWindow(TS - 1000, TS + 1000, ['acled', 'gdelt']);
    expect(out).toHaveLength(2);
    expect(out[0]!.source).toBe('acled');
    expect(out[1]!.source).toBe('gdelt');
  });

  it('returns [] on a network error (never throws)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    await expect(fetchEventsWindow(0, 1000, ['acled'])).resolves.toEqual([]);
  });

  it('returns [] on a non-OK HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    await expect(fetchEventsWindow(0, 1000)).resolves.toEqual([]);
  });

  it('returns [] when the body is not valid JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => {
          throw new Error('Unexpected token');
        },
      }),
    );
    await expect(fetchEventsWindow(0, 1000)).resolves.toEqual([]);
  });

  it('returns [] when the request is aborted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new DOMException('The operation was aborted.', 'AbortError')),
    );
    const ac = new AbortController();
    ac.abort();
    await expect(fetchEventsWindow(0, 1000, ['acled'], ac.signal)).resolves.toEqual([]);
  });

  it('builds the request URL with floored ms + a sources CSV', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ events: [] }) });
    vi.stubGlobal('fetch', fetchMock);

    await fetchEventsWindow(123.9, 456.7, ['acled', 'gdelt']);

    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).toContain('/api/events/window?');
    expect(url).toContain('start=123');
    expect(url).toContain('end=456');
    // URLSearchParams percent-encodes the comma in the CSV.
    expect(url).toContain('sources=acled%2Cgdelt');
  });

  it('omits the sources param when no sources are given (all-sources query)', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ events: [] }) });
    vi.stubGlobal('fetch', fetchMock);

    await fetchEventsWindow(0, 1000, []);

    const url = String(fetchMock.mock.calls[0]![0]);
    expect(url).not.toContain('sources=');
  });

  it('forwards the AbortSignal to fetch', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ events: [] }) });
    vi.stubGlobal('fetch', fetchMock);

    const ac = new AbortController();
    await fetchEventsWindow(0, 1000, ['gdacs'], ac.signal);

    const opts = fetchMock.mock.calls[0]![1] as { signal?: AbortSignal };
    expect(opts.signal).toBe(ac.signal);
  });
});
