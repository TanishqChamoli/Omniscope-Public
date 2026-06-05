import { z } from 'zod';

// ---------------------------------------------------------------------------
// Shared discriminated union for ACLED + GDACS events
// ---------------------------------------------------------------------------

/** ACLED event type categories (subset of common values). */
export type AcledEventType =
  | 'Battles'
  | 'Explosions/Remote violence'
  | 'Violence against civilians'
  | 'Protests'
  | 'Riots'
  | 'Strategic developments'
  | string;

/** GDACS alert levels. */
export type AlertLevel = 'Green' | 'Orange' | 'Red';

/**
 * GDELT CAMEO QuadClass — the four-way cooperation/conflict axis.
 * 1 = Verbal Cooperation, 2 = Material Cooperation,
 * 3 = Verbal Conflict, 4 = Material Conflict.
 */
export type QuadClass = 1 | 2 | 3 | 4;

/** Discriminator — which upstream data source the event came from. */
export type EventSource = 'acled' | 'gdacs' | 'gdelt' | 'asam' | 'liveuamap';

// ---------------------------------------------------------------------------
// ACLED event (conflict / political violence)
// ---------------------------------------------------------------------------

/** Compact ACLED conflict event record as returned by /api/events/acled. */
export interface AcledEvent {
  /** Source discriminator. */
  source: 'acled';
  /** Unique ACLED data ID. */
  id: string;
  /** Latitude (decimal degrees). */
  lat: number;
  /** Longitude (decimal degrees). */
  lon: number;
  /** High-level event category (e.g. "Battles", "Protests"). */
  eventType: AcledEventType;
  /** More granular sub-category. */
  subEventType: string;
  /** Primary actor involved. */
  actor1: string;
  /** Secondary actor (may be empty). */
  actor2: string;
  /** Reported fatalities (0 if unknown). */
  fatalities: number;
  /** Event date string ("YYYY-MM-DD"). */
  date: string;
  /** Country name. */
  country: string;
  /** Named location within country. */
  location: string;
  /** Reporter notes / event description. */
  notes: string;
  /** Journalist / NGO that reported the event. */
  sourceName: string;
}

// ---------------------------------------------------------------------------
// GDACS event (natural disaster)
// ---------------------------------------------------------------------------

/** Compact GDACS disaster event record as returned by /api/events/gdacs. */
export interface GdacsEvent {
  /** Source discriminator. */
  source: 'gdacs';
  /** GDACS event ID string. */
  id: string;
  /** Latitude (decimal degrees). */
  lat: number;
  /** Longitude (decimal degrees). */
  lon: number;
  /** Disaster type (e.g. "EQ", "FL", "TC", "DR", "VO"). */
  eventType: string;
  /** Alert severity: Green / Orange / Red (may be any string from GDACS). */
  alertLevel: string;
  /** Event name (e.g. "Tropical Cyclone BERYL"). */
  name: string;
  /** Short description from GDACS. */
  description: string;
  /** ISO 8601 start date. */
  fromDate: string;
  /** ISO 8601 end / last-updated date. */
  toDate: string;
  /** Severity data string (stringified GDACS severitydata object). */
  severity: string;
}

/** Union type for any event record. */
export type OmniscopeEvent = AcledEvent | GdacsEvent | GdeltEvent | AsamEvent | LiveuamapEvent;

// ---------------------------------------------------------------------------
// GDELT event (geocoded global news / conflict event)
// ---------------------------------------------------------------------------

/**
 * Compact GDELT 2.0 event record as returned by /api/events/gdelt.
 *
 * Sourced from our own Postgres store (the gdelt-events collector ingests the
 * GDELT 15-minute raw CSV; the browser never hits GDELT directly). Pre-filtered
 * server-side to geolocated conflict/protest events (CAMEO root code 10–20).
 */
export interface GdeltEvent {
  /** Source discriminator. */
  source: 'gdelt';
  /** GDELT GLOBALEVENTID (stringified — it is a 64-bit integer). */
  id: string;
  /** Latitude (decimal degrees). */
  lat: number;
  /** Longitude (decimal degrees). */
  lon: number;
  /** Event date string ("YYYY-MM-DD", derived from SQLDATE). */
  date: string;
  /** Primary actor name (may be empty). */
  actor1: string;
  /** Secondary actor name (may be empty). */
  actor2: string;
  /** CAMEO event root code (10–20 for the conflict/material window we ingest). */
  rootCode: number;
  /** CAMEO QuadClass: 1=Verbal Coop, 2=Material Coop, 3=Verbal Conflict, 4=Material Conflict. */
  quadClass: number;
  /** Goldstein scale (−10 most conflictual … +10 most cooperative). */
  goldstein: number;
  /** Number of source articles mentioning the event (corroboration count). */
  numMentions: number;
  /** Average media tone (negative = more negative coverage). */
  avgTone: number;
  /** Human-readable ActionGeo full name (e.g. "Palm Springs, California, United States"). */
  locationName: string;
  /** URL of the originating news article. */
  sourceUrl: string;
}

// ---------------------------------------------------------------------------
// ASAM event (maritime piracy / armed-robbery-at-sea incident)
// ---------------------------------------------------------------------------

/**
 * Compact ASAM (Anti-Shipping Activity Messages) piracy incident record.
 *
 * Sourced from the NGA ASAM feed via our own Postgres store. ASAM is
 * **playback-window only** — events surface through /api/events/window during
 * historical replay; there is no live /api/events/asam route.
 */
export interface AsamEvent {
  /** Source discriminator. */
  source: 'asam';
  /** ASAM reference number (e.g. "2024-058"), stringified. */
  id: string;
  /** Incident timestamp (epoch milliseconds). */
  ts: number;
  /** Latitude (decimal degrees). */
  lat: number;
  /** Longitude (decimal degrees). */
  lon: number;
  /** Formatted incident title. */
  title: string;
  /** Incident description / narrative (null if absent). */
  summary: string | null;
  /** Hostility type / category (e.g. "Boarding", "Robbery", null if absent). */
  category: string | null;
  /** NGA navigational area (e.g. "NAVAREA XI", null if absent). */
  navArea: string | null;
  /** Vessel targeted (null if absent). */
  victim: string | null;
  /** Aggressor description (null if absent). */
  aggressor: string | null;
}

// ---------------------------------------------------------------------------
// Liveuamap event (live open-source conflict-news marker)
// ---------------------------------------------------------------------------

/**
 * Compact Liveuamap conflict-news marker record.
 *
 * Sourced by scraping the embedded marker blob from liveuamap.com into our own
 * Postgres `events` store (source = 'liveuamap'). Like ASAM, Liveuamap is
 * **playback-window only** — markers surface through /api/events/window during
 * historical replay; there is no live /api/events/liveuamap route. Liveuamap is
 * a live-only feed, so the backend accretes its own rolling 7-day history.
 */
export interface LiveuamapEvent {
  /** Source discriminator. */
  source: 'liveuamap';
  /** Liveuamap marker id (stringified). */
  id: string;
  /** Marker timestamp (epoch milliseconds). */
  ts: number;
  /** Latitude (decimal degrees). */
  lat: number;
  /** Longitude (decimal degrees). */
  lon: number;
  /** Marker headline (e.g. "Death toll of Russian missile strike in Dnipro increases"). */
  title: string;
  /** Human-readable place (e.g. "Dnipropetrovsk Oblast, Ukraine"), null if absent. */
  location: string | null;
  /** Liveuamap permalink to the marker, null if absent. */
  url: string | null;
  /** Liveuamap category id (stringified), null if absent. */
  category: string | null;
  /** Upstream origin link the marker was sourced from (Telegram/Twitter/…), null if absent. */
  origin: string | null;
}

// ---------------------------------------------------------------------------
// API response envelope schema (Zod for runtime validation)
// ---------------------------------------------------------------------------

const acledEventSchema = z.object({
  source: z.literal('acled'),
  id: z.string(),
  lat: z.number(),
  lon: z.number(),
  eventType: z.string(),
  subEventType: z.string(),
  actor1: z.string(),
  actor2: z.string(),
  fatalities: z.number().int().nonnegative(),
  date: z.string(),
  country: z.string(),
  location: z.string(),
  notes: z.string(),
  sourceName: z.string(),
});

const gdacsEventSchema = z.object({
  source: z.literal('gdacs'),
  id: z.string(),
  lat: z.number(),
  lon: z.number(),
  eventType: z.string(),
  alertLevel: z.string(),
  name: z.string(),
  description: z.string(),
  fromDate: z.string(),
  toDate: z.string(),
  severity: z.string().optional().default(''),
});

/** Schema for the /api/events/acled response body. */
const acledResponseSchema = z.object({
  events: z.array(z.unknown()),
  count: z.number(),
  fetchedAt: z.string(),
  error: z.string().optional(),
});

/** Schema for the /api/events/gdacs response body. */
const gdacsResponseSchema = z.object({
  events: z.array(z.unknown()),
  count: z.number(),
  fetchedAt: z.string(),
  error: z.string().optional(),
});

const gdeltEventSchema = z.object({
  source: z.literal('gdelt'),
  id: z.string(),
  lat: z.number(),
  lon: z.number(),
  date: z.string(),
  actor1: z.string(),
  actor2: z.string(),
  rootCode: z.number().int(),
  quadClass: z.number().int(),
  goldstein: z.number(),
  numMentions: z.number().int().nonnegative(),
  avgTone: z.number(),
  locationName: z.string(),
  sourceUrl: z.string(),
});

/** Schema for the /api/events/gdelt response body. */
const gdeltResponseSchema = z.object({
  events: z.array(z.unknown()),
  count: z.number(),
  fetchedAt: z.string(),
  error: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Normalizers — transform and validate raw proxy responses
// ---------------------------------------------------------------------------

/**
 * Normalize a raw ACLED proxy row into a typed AcledEvent.
 *
 * @param raw - Unknown row from /api/events/acled response
 * @returns Validated AcledEvent, or null if the row is malformed
 */
export function normalizeAcledEvent(raw: unknown): AcledEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const parsed = acledEventSchema.safeParse({
    source: 'acled',
    id:           String(r.id ?? ''),
    lat:          typeof r.lat === 'number' ? r.lat : parseFloat(String(r.lat ?? '')),
    lon:          typeof r.lon === 'number' ? r.lon : parseFloat(String(r.lon ?? '')),
    eventType:    String(r.eventType ?? ''),
    subEventType: String(r.subEventType ?? ''),
    actor1:       String(r.actor1 ?? ''),
    actor2:       String(r.actor2 ?? ''),
    fatalities:   typeof r.fatalities === 'number' ? r.fatalities : parseInt(String(r.fatalities ?? '0'), 10),
    date:         String(r.date ?? ''),
    country:      String(r.country ?? ''),
    location:     String(r.location ?? ''),
    notes:        String(r.notes ?? ''),
    sourceName:   String(r.sourceName ?? ''),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Normalize a raw GDACS proxy row into a typed GdacsEvent.
 *
 * @param raw - Unknown row from /api/events/gdacs response
 * @returns Validated GdacsEvent, or null if the row is malformed
 */
export function normalizeGdacsEvent(raw: unknown): GdacsEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const parsed = gdacsEventSchema.safeParse({
    source: 'gdacs',
    id:          String(r.id ?? ''),
    lat:         typeof r.lat === 'number' ? r.lat : parseFloat(String(r.lat ?? '')),
    lon:         typeof r.lon === 'number' ? r.lon : parseFloat(String(r.lon ?? '')),
    eventType:   String(r.eventType ?? 'UNKNOWN'),
    alertLevel:  String(r.alertLevel ?? 'Green'),
    name:        String(r.name ?? ''),
    description: String(r.description ?? ''),
    fromDate:    String(r.fromDate ?? ''),
    toDate:      String(r.toDate ?? ''),
    severity:    String(r.severity ?? ''),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Parse and validate the raw /api/events/acled response JSON into typed events.
 *
 * @param json - Unknown API response
 * @returns Tuple of [validEvents, optionalError]
 */
export function parseAcledResponse(json: unknown): [AcledEvent[], string | undefined] {
  const parsed = acledResponseSchema.safeParse(json);
  if (!parsed.success) return [[], 'Unexpected ACLED response shape'];
  const events = parsed.data.events.map(normalizeAcledEvent).filter((e): e is AcledEvent => e !== null);
  return [events, parsed.data.error];
}

/**
 * Parse and validate the raw /api/events/gdacs response JSON into typed events.
 *
 * @param json - Unknown API response
 * @returns Tuple of [validEvents, optionalError]
 */
export function parseGdacsResponse(json: unknown): [GdacsEvent[], string | undefined] {
  const parsed = gdacsResponseSchema.safeParse(json);
  if (!parsed.success) return [[], 'Unexpected GDACS response shape'];
  const events = parsed.data.events.map(normalizeGdacsEvent).filter((e): e is GdacsEvent => e !== null);
  return [events, parsed.data.error];
}

/**
 * Normalize a raw GDELT proxy row into a typed GdeltEvent.
 *
 * @param raw - Unknown row from /api/events/gdelt response
 * @returns Validated GdeltEvent, or null if the row is malformed
 */
export function normalizeGdeltEvent(raw: unknown): GdeltEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const parsed = gdeltEventSchema.safeParse({
    source: 'gdelt',
    id:           String(r.id ?? ''),
    lat:          typeof r.lat === 'number' ? r.lat : parseFloat(String(r.lat ?? '')),
    lon:          typeof r.lon === 'number' ? r.lon : parseFloat(String(r.lon ?? '')),
    date:         String(r.date ?? ''),
    actor1:       String(r.actor1 ?? ''),
    actor2:       String(r.actor2 ?? ''),
    rootCode:     typeof r.rootCode === 'number' ? r.rootCode : parseInt(String(r.rootCode ?? '0'), 10),
    quadClass:    typeof r.quadClass === 'number' ? r.quadClass : parseInt(String(r.quadClass ?? '0'), 10),
    goldstein:    typeof r.goldstein === 'number' ? r.goldstein : parseFloat(String(r.goldstein ?? '0')),
    numMentions:  typeof r.numMentions === 'number' ? r.numMentions : parseInt(String(r.numMentions ?? '0'), 10),
    avgTone:      typeof r.avgTone === 'number' ? r.avgTone : parseFloat(String(r.avgTone ?? '0')),
    locationName: String(r.locationName ?? ''),
    sourceUrl:    String(r.sourceUrl ?? ''),
  });
  return parsed.success ? parsed.data : null;
}

/**
 * Parse and validate the raw /api/events/gdelt response JSON into typed events.
 *
 * @param json - Unknown API response
 * @returns Tuple of [validEvents, optionalError]
 */
export function parseGdeltResponse(json: unknown): [GdeltEvent[], string | undefined] {
  const parsed = gdeltResponseSchema.safeParse(json);
  if (!parsed.success) return [[], 'Unexpected GDELT response shape'];
  const events = parsed.data.events.map(normalizeGdeltEvent).filter((e): e is GdeltEvent => e !== null);
  return [events, parsed.data.error];
}

// ---------------------------------------------------------------------------
// GDACS event type display helpers
// ---------------------------------------------------------------------------

/** Human-readable label for a GDACS event type code. */
export function gdacsEventTypeLabel(code: string): string {
  const labels: Record<string, string> = {
    EQ: 'Earthquake',
    FL: 'Flood',
    TC: 'Tropical Cyclone',
    DR: 'Drought',
    VO: 'Volcano',
    WF: 'Wildfire',
    TS: 'Tsunami',
  };
  return labels[code.toUpperCase()] ?? code;
}

/** Emoji icon for a GDACS event type code. */
export function gdacsEventTypeEmoji(code: string): string {
  const emojis: Record<string, string> = {
    EQ: '🌍',
    FL: '🌊',
    TC: '🌀',
    DR: '🏜️',
    VO: '🌋',
    WF: '🔥',
    TS: '🌊',
  };
  return emojis[code.toUpperCase()] ?? '⚠️';
}

/** Tailwind color class for a GDACS alert level. */
export function alertLevelColor(level: string): string {
  switch (level.toLowerCase()) {
    case 'red':    return 'text-red-500';
    case 'orange': return 'text-orange-400';
    default:       return 'text-green-400';
  }
}

// ---------------------------------------------------------------------------
// GDELT display helpers (CAMEO root codes + QuadClass)
// ---------------------------------------------------------------------------

/**
 * Human-readable label for a CAMEO event root code.
 *
 * We only ingest the conflict/material window (10–20); the full table is mapped
 * for completeness so an out-of-window code never renders as a bare number.
 */
export function cameoRootCodeLabel(code: number): string {
  const labels: Record<number, string> = {
    1: 'Make public statement',
    2: 'Appeal',
    3: 'Express intent to cooperate',
    4: 'Consult',
    5: 'Engage in diplomatic cooperation',
    6: 'Engage in material cooperation',
    7: 'Provide aid',
    8: 'Yield',
    9: 'Investigate',
    10: 'Demand',
    11: 'Disapprove',
    12: 'Reject',
    13: 'Threaten',
    14: 'Protest',
    15: 'Exhibit force posture',
    16: 'Reduce relations',
    17: 'Coerce',
    18: 'Assault',
    19: 'Fight',
    20: 'Use unconventional mass violence',
  };
  return labels[code] ?? `CAMEO ${code}`;
}

/** Human-readable label for a CAMEO QuadClass (1–4). */
export function quadClassLabel(quad: number): string {
  switch (quad) {
    case 1:  return 'Verbal Cooperation';
    case 2:  return 'Material Cooperation';
    case 3:  return 'Verbal Conflict';
    case 4:  return 'Material Conflict';
    default: return 'Unknown';
  }
}

/** Tailwind text-color class for a CAMEO QuadClass (1–4). */
export function quadClassColor(quad: number): string {
  switch (quad) {
    case 1:  return 'text-green-400';
    case 2:  return 'text-teal-400';
    case 3:  return 'text-amber-400';
    case 4:  return 'text-red-500';
    default: return 'text-[--text-muted]';
  }
}

/** Emoji marker for a CAMEO QuadClass (1–4) — used in the inspector header. */
export function quadClassEmoji(quad: number): string {
  switch (quad) {
    case 1:  return '🤝';
    case 2:  return '📦';
    case 3:  return '🗣️';
    case 4:  return '💥';
    default: return '📰';
  }
}
