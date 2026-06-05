/**
 * Playback windowed-events client + pure filtering helpers.
 *
 * The live event routes (`/api/events/acled|gdacs|gdelt`) return source-specific
 * shapes consumed by the live {@link EventLayer}. PLAYBACK instead reads the
 * unified, restart-surviving store via `GET /api/events/window`, which returns
 * ONE compact row shape across all sources:
 *
 * ```
 * { source, id, ts, lat, lon, category, title, summary, severity, url, raw }
 * ```
 *
 * ASAM piracy events (`source: 'asam'`) are **playback-window only** — they
 * surface exclusively through this window endpoint; there is no live
 * `/api/events/asam` route.
 *
 * This module:
 *  - validates that wire shape with Zod ({@link parseEventsWindowResponse});
 *  - fetches it fail-safe ({@link fetchEventsWindow} → `[]` on any error);
 *  - reconstructs the strongly-typed `AcledEvent` / `GdacsEvent` / `GdeltEvent`
 *    / `AsamEvent` objects the existing {@link EventInspector} expects, REUSING
 *    the live normalizers where they exist ({@link windowEventToOmniscope});
 *  - exposes the pure visibility-window predicate + fade-alpha used by
 *    {@link PlaybackEvents} to decide which events are "active" at the playback
 *    cursor and how strongly to draw them.
 */

import { z } from 'zod';
import {
  type AcledEvent,
  type GdacsEvent,
  type GdeltEvent,
  type AsamEvent,
  type LiveuamapEvent,
  type OmniscopeEvent,
  type EventSource,
  normalizeAcledEvent,
  normalizeGdacsEvent,
  normalizeGdeltEvent,
} from './types';

// ---------------------------------------------------------------------------
// Visibility-window constants
// ---------------------------------------------------------------------------

/**
 * Trailing visibility window (ms) for playback events. An event is "active" at
 * the playback cursor `t` when its event-time `ts` falls in `[t - WINDOW, t]`.
 * Events are point-in-time-ish, so we keep them on screen for a trailing 6 h and
 * fade them as they age out of the window.
 */
export const EVENT_VISIBILITY_WINDOW_MS = 6 * 60 * 60 * 1000;

/**
 * Minimum billboard alpha applied to the oldest still-visible event (at the far
 * edge of the window). Fresh events draw at full alpha (1.0); older ones fade
 * linearly down to this floor so they remain faintly visible rather than
 * popping out abruptly.
 */
export const EVENT_FADE_MIN_ALPHA = 0.18;

// ---------------------------------------------------------------------------
// Wire shape (unified `/api/events/window` row) + Zod validation
// ---------------------------------------------------------------------------

/**
 * A single event row from `GET /api/events/window` (see the proxy's
 * `eventRowToWire`). The compact, source-agnostic projection of the unified
 * `events` table; source-specific extras live in {@link WindowEvent.raw}.
 */
export interface WindowEvent {
  /** Which upstream source the event came from. */
  source: EventSource;
  /**
   * Source-scoped id (string). NOTE: GDACS ids are prefixed with the event type
   * (e.g. `"EQ:1000123"`) because GDACS ids are unique only within a type.
   */
  id: string;
  /** Event-time, Unix epoch milliseconds. */
  ts: number;
  /** Latitude (decimal degrees). */
  lat: number;
  /** Longitude (decimal degrees). */
  lon: number;
  /** Source category (ACLED eventType / GDACS type code / GDELT CAMEO root). */
  category: string | null;
  /** Human-readable title. */
  title: string | null;
  /** Longer description / notes. */
  summary: string | null;
  /** Numeric severity (ACLED fatalities / GDACS magnitude / GDELT goldstein). */
  severity: number | null;
  /** Source article URL (GDELT) or null. */
  url: string | null;
  /** Source-specific extra fields (alertLevel, quadClass, actors, …). */
  raw: Record<string, unknown> | null;
}

/**
 * Zod schema for one window row. `ts`/`lat`/`lon` are coerced defensively so a
 * string-encoded number never drops an otherwise-valid row; rows missing those
 * required numerics are rejected (they cannot be placed on the timeline / globe).
 */
const windowEventSchema = z.object({
  source: z.enum(['acled', 'gdacs', 'gdelt', 'asam', 'liveuamap']),
  id: z.coerce.string(),
  ts: z.coerce.number().finite(),
  lat: z.coerce.number().finite(),
  lon: z.coerce.number().finite(),
  category: z.string().nullish().transform((v) => v ?? null),
  title: z.string().nullish().transform((v) => v ?? null),
  summary: z.string().nullish().transform((v) => v ?? null),
  severity: z.coerce.number().nullish().transform((v) => (v == null || Number.isNaN(v) ? null : v)),
  url: z.string().nullish().transform((v) => v ?? null),
  raw: z.unknown().optional().transform((v): Record<string, unknown> | null =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null,
  ),
});

/** Envelope schema — lenient (matches the live response validators): only `events` is required. */
const eventsWindowResponseSchema = z.object({
  events: z.array(z.unknown()),
  error: z.string().optional(),
});

/**
 * Parse + validate the raw `/api/events/window` response JSON into typed
 * {@link WindowEvent}s. Malformed rows are dropped individually; a malformed
 * envelope yields `[]`. Never throws.
 *
 * @param json - Unknown API response body.
 * @returns Validated window events (possibly empty).
 */
export function parseEventsWindowResponse(json: unknown): WindowEvent[] {
  const parsed = eventsWindowResponseSchema.safeParse(json);
  if (!parsed.success) return [];
  const out: WindowEvent[] = [];
  for (const row of parsed.data.events) {
    const r = windowEventSchema.safeParse(row);
    if (r.success) out.push(r.data as WindowEvent);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Fetch client
// ---------------------------------------------------------------------------

/**
 * Fetch events whose event-time `ts` falls within `[start, end]` for the given
 * sources from the playback window endpoint.
 *
 * FAIL-SAFE: any network error, non-OK status, or malformed body resolves to
 * `[]` (never throws, never rejects) — a playback overlay must degrade quietly
 * rather than break the globe. Abort (via `signal`) also resolves to `[]`.
 *
 * @param start   - Window start (epoch ms or anything `Date`-parseable upstream).
 * @param end     - Window end (epoch ms).
 * @param sources - Subset of `['acled','gdacs','gdelt','asam']`. Empty/omitted → all.
 * @param signal  - Optional AbortSignal for cancellation.
 * @returns Validated {@link WindowEvent}s, or `[]` on any failure.
 */
export async function fetchEventsWindow(
  start: number,
  end: number,
  sources?: readonly EventSource[],
  signal?: AbortSignal,
): Promise<WindowEvent[]> {
  try {
    const params = new URLSearchParams({
      start: String(Math.floor(start)),
      end: String(Math.floor(end)),
    });
    if (sources && sources.length > 0) {
      params.set('sources', sources.join(','));
    }

    const res = await fetch(`/api/events/window?${params.toString()}`, { signal });
    if (!res.ok) return [];
    const json: unknown = await res.json();
    return parseEventsWindowResponse(json);
  } catch {
    // Network error, abort, or JSON parse failure → quiet empty result.
    return [];
  }
}

// ---------------------------------------------------------------------------
// Reconstruction → typed events for the existing EventInspector
// ---------------------------------------------------------------------------

/** Safe string read from a `raw` bag. */
function rawStr(raw: Record<string, unknown> | null, key: string): string {
  const v = raw?.[key];
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

/** Safe number read from a `raw` bag (NaN/absent → fallback). */
function rawNum(raw: Record<string, unknown> | null, key: string, fallback: number): number {
  const v = raw?.[key];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

/** Parse a category string into a number (GDELT CAMEO root code); 0 if absent/non-numeric. */
function categoryAsNumber(category: string | null): number {
  if (category == null || category.trim() === '') return 0;
  const n = Number(category);
  return Number.isFinite(n) ? n : 0;
}

/**
 * Reconstruct the strongly-typed `OmniscopeEvent` the {@link EventInspector}
 * renders from a unified {@link WindowEvent}, REUSING the live normalizers
 * (`normalizeAcledEvent` / `normalizeGdacsEvent` / `normalizeGdeltEvent`) so the
 * playback path shares the exact same Zod validation + field semantics as live.
 *
 * ASAM has no live route/normalizer, so its branch maps the window row directly
 * into an {@link AsamEvent}.
 *
 * @param we - A validated window event.
 * @returns The typed event, or `null` if it fails the source normalizer.
 */
export function windowEventToOmniscope(we: WindowEvent): OmniscopeEvent | null {
  const iso = new Date(we.ts).toISOString();
  const raw = we.raw;

  if (we.source === 'acled') {
    return normalizeAcledEvent({
      id: we.id,
      lat: we.lat,
      lon: we.lon,
      eventType: we.category ?? '',
      subEventType: rawStr(raw, 'subEventType'),
      actor1: rawStr(raw, 'actor1'),
      actor2: rawStr(raw, 'actor2'),
      fatalities: we.severity != null && Number.isFinite(we.severity) ? we.severity : 0,
      date: iso,
      country: rawStr(raw, 'country'),
      location: rawStr(raw, 'location'),
      notes: we.summary ?? '',
      sourceName: rawStr(raw, 'sourceName'),
    });
  }

  if (we.source === 'gdacs') {
    return normalizeGdacsEvent({
      id: we.id,
      lat: we.lat,
      lon: we.lon,
      eventType: we.category ?? 'UNKNOWN',
      alertLevel: rawStr(raw, 'alertLevel') || 'Green',
      name: we.title ?? '',
      description: we.summary ?? '',
      fromDate: iso,
      toDate: rawStr(raw, 'toDate'),
      severity: rawStr(raw, 'severity'),
    });
  }

  if (we.source === 'asam') {
    // ASAM has no live normalizer — map the window row straight into AsamEvent.
    return {
      source: 'asam',
      id: we.id,
      ts: we.ts,
      lat: we.lat,
      lon: we.lon,
      title: we.title ?? '',
      summary: we.summary,
      category: we.category,
      navArea: raw && typeof raw.navArea === 'string' ? raw.navArea : null,
      victim: raw && typeof raw.victim === 'string' ? raw.victim : null,
      aggressor: raw && typeof raw.aggressor === 'string' ? raw.aggressor : null,
    } satisfies AsamEvent;
  }

  if (we.source === 'liveuamap') {
    // Liveuamap has no live normalizer — map the window row straight into a
    // LiveuamapEvent. The collector stores the human place in `summary` and the
    // upstream origin link under `raw.origin`.
    return {
      source: 'liveuamap',
      id: we.id,
      ts: we.ts,
      lat: we.lat,
      lon: we.lon,
      title: we.title ?? '',
      location: we.summary,
      url: we.url,
      category: we.category,
      origin: raw && typeof raw.origin === 'string' ? raw.origin : null,
    } satisfies LiveuamapEvent;
  }

  // Any non-gdelt source that reaches here is unknown — never mis-normalize it
  // as a (malformed) GDELT event.
  if (we.source !== 'gdelt') return null;

  return normalizeGdeltEvent({
    id: we.id,
    lat: we.lat,
    lon: we.lon,
    date: iso,
    actor1: rawStr(raw, 'actor1'),
    actor2: rawStr(raw, 'actor2'),
    rootCode: rawNum(raw, 'eventRootCode', categoryAsNumber(we.category)),
    quadClass: rawNum(raw, 'quadClass', 0),
    goldstein: we.severity != null && Number.isFinite(we.severity) ? we.severity : 0,
    numMentions: rawNum(raw, 'numMentions', 0),
    avgTone: rawNum(raw, 'avgTone', 0),
    locationName: we.title ?? '',
    sourceUrl: we.url ?? '',
  });
}

// ---------------------------------------------------------------------------
// Pure visibility-window helpers
// ---------------------------------------------------------------------------

/**
 * Is an event "active" at the playback cursor? True when its event-time `ts`
 * falls in the trailing window `[currentTime - windowMs, currentTime]`.
 *
 * Future events (`ts > currentTime`) are NOT shown — playback must not reveal
 * events that haven't happened yet at the scrubbed instant. Events older than
 * the window are dropped.
 *
 * @param ts          - Event-time, epoch ms.
 * @param currentTime - Playback cursor, epoch ms.
 * @param windowMs    - Trailing window width (default {@link EVENT_VISIBILITY_WINDOW_MS}).
 */
export function isEventVisibleAt(
  ts: number,
  currentTime: number,
  windowMs: number = EVENT_VISIBILITY_WINDOW_MS,
): boolean {
  return ts <= currentTime && ts >= currentTime - windowMs;
}

/**
 * Fade alpha (0..1) for an event at the playback cursor.
 *
 * - Returns `0` when the event is outside the visibility window (future or
 *   older than `windowMs`) — caller should hide it.
 * - Returns `1` for a fresh event (`ts === currentTime`).
 * - Fades linearly down to `minAlpha` at the far (oldest) edge of the window.
 *
 * @param ts          - Event-time, epoch ms.
 * @param currentTime - Playback cursor, epoch ms.
 * @param windowMs    - Trailing window width (default {@link EVENT_VISIBILITY_WINDOW_MS}).
 * @param minAlpha    - Floor alpha at the window edge (default {@link EVENT_FADE_MIN_ALPHA}).
 */
export function eventFadeAlpha(
  ts: number,
  currentTime: number,
  windowMs: number = EVENT_VISIBILITY_WINDOW_MS,
  minAlpha: number = EVENT_FADE_MIN_ALPHA,
): number {
  if (!isEventVisibleAt(ts, currentTime, windowMs) || windowMs <= 0) {
    return ts === currentTime ? 1 : 0;
  }
  const age = currentTime - ts; // 0 (fresh) .. windowMs (oldest)
  const t = age / windowMs; // 0 .. 1
  return 1 - t * (1 - minAlpha); // 1 .. minAlpha
}

export type { AcledEvent, GdacsEvent, GdeltEvent, AsamEvent, LiveuamapEvent };
