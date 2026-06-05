import { z } from 'zod';

/**
 * A normalized Temporary Flight Restriction (TFR) record, mirroring one element
 * of the proxy `GET /api/tfr/{active,window}` `tfrs[]` payload (see
 * `tfrRowToWire` in proxy/db/queries.mjs).
 *
 * TFRs are dynamic: the proxy accretes a 5-day replay history in `tfr_events`,
 * so `/api/tfr/active` returns those active right now and
 * `/api/tfr/window?t=<ms|ISO>` returns those active at an arbitrary instant
 * (powering playback scrubbing).
 *
 * @property notam_id - FAA NOTAM id (stable key).
 * @property name - Human-readable TFR name, or null.
 * @property type - TFR category (e.g. `"SECURITY"`, `"HAZARDS"`, `"VIP"`), or null.
 * @property geometry - GeoJSON geometry (Polygon / MultiPolygon), or null when the
 *   FAA list entry carried no parsable shape (still counted, but not drawn).
 * @property effectiveTs - Activation time (epoch ms), or null.
 * @property expireTs - Expiry time (epoch ms), or null.
 * @property ingestedAt - First-seen time in the proxy store (epoch ms), or null.
 */
export interface TfrRecord {
  notam_id: string;
  name: string | null;
  type: string | null;
  geometry: TfrGeometry | null;
  effectiveTs: number | null;
  expireTs: number | null;
  ingestedAt: number | null;
}

/** GeoJSON geometry as carried by a TFR row — Polygon or MultiPolygon in practice. */
export interface TfrGeometry {
  type: string;
  coordinates: unknown;
}

// ─── Type → color ───────────────────────────────────────────────────────────────

/** Coarse TFR category used for polygon coloring. */
export type TfrCategory = 'security' | 'hazard' | 'vip' | 'sport' | 'other';

/** Hex color per TFR category — tuned for the dark globe basemap. */
export const TFR_COLORS: Record<TfrCategory, string> = {
  security: '#ef4444', // red — security / national-defense
  hazard: '#f97316', // orange — hazards / wildfire / disaster
  vip: '#a855f7', // purple — VIP movement
  sport: '#22d3ee', // cyan — sporting / airshow events
  other: '#eab308', // yellow — uncategorized
};

/** Human label per TFR category for the legend / inspector. */
export const TFR_CATEGORY_LABELS: Record<TfrCategory, string> = {
  security: 'Security',
  hazard: 'Hazard',
  vip: 'VIP Movement',
  sport: 'Sporting / Event',
  other: 'Other',
};

/**
 * Map a raw TFR `type` string to a coarse {@link TfrCategory} for coloring.
 * Empty / unknown values become `'other'`.
 *
 * @param type - Raw TFR type label (e.g. `"SECURITY"`, `"HAZARDS"`).
 * @returns The coarse category bucket.
 */
export function classifyTfr(type: string | null | undefined): TfrCategory {
  const t = (type ?? '').trim().toLowerCase();
  if (t === '') return 'other';
  if (t.includes('security') || t.includes('national') || t.includes('defense')) return 'security';
  if (t.includes('hazard') || t.includes('fire') || t.includes('disaster') || t.includes('emergency')) {
    return 'hazard';
  }
  if (t.includes('vip') || t.includes('presidential') || t.includes('dignitary')) return 'vip';
  if (t.includes('sport') || t.includes('airshow') || t.includes('event') || t.includes('aerial')) {
    return 'sport';
  }
  return 'other';
}

// ─── Raw schema (lenient — per-row validated, malformed rows dropped) ───────────

const tfrGeometrySchema = z
  .object({
    type: z.string(),
    coordinates: z.unknown(),
  })
  .nullish();

const tfrRecordSchema = z.object({
  notam_id: z.coerce.string(),
  name: z.string().nullish().transform((v) => v ?? null),
  type: z.string().nullish().transform((v) => v ?? null),
  geometry: tfrGeometrySchema,
  effectiveTs: z.coerce.number().finite().nullish().transform((v) => v ?? null),
  expireTs: z.coerce.number().finite().nullish().transform((v) => v ?? null),
  ingestedAt: z.coerce.number().finite().nullish().transform((v) => v ?? null),
});

/** Envelope schema — lenient: only `tfrs` (array) is required; rows validated individually. */
export const tfrResponseSchema = z.object({
  tfrs: z.array(z.unknown()),
  count: z.number().optional(),
  t: z.number().optional(),
  tIso: z.string().optional(),
  fetchedAt: z.union([z.string(), z.number()]).nullish(),
  error: z.string().optional(),
});

/**
 * Parse + validate a raw `/api/tfr/{active,window}` response into typed
 * {@link TfrRecord}s. Fail-safe: a malformed envelope yields `[]`, and malformed
 * individual rows are dropped. Rows lacking a usable `notam_id` are skipped.
 * De-duplicates by `notam_id`. Never throws.
 *
 * @param json - Unknown API response body.
 * @returns Validated TFR records (possibly empty).
 */
export function parseTfrResponse(json: unknown): TfrRecord[] {
  const parsed = tfrResponseSchema.safeParse(json);
  if (!parsed.success) return [];

  const out: TfrRecord[] = [];
  const seen = new Set<string>();
  for (const row of parsed.data.tfrs) {
    const r = tfrRecordSchema.safeParse(row);
    if (!r.success) continue;
    const rec = r.data as TfrRecord;
    if (rec.notam_id.trim() === '') continue;
    if (seen.has(rec.notam_id)) continue;
    seen.add(rec.notam_id);
    out.push(rec);
  }
  return out;
}

// ─── Pure active-at-time filter ─────────────────────────────────────────────────

/**
 * Is a TFR active at the instant `t` (epoch ms)? True only when BOTH bounds are
 * known and `effectiveTs <= t <= expireTs` (inclusive). A TFR with a null
 * `effectiveTs` or `expireTs` is treated as NOT active — matching the proxy's
 * replay query (`effective_ts <= t AND expire_ts >= t`, which excludes NULL
 * bounds).
 *
 * This mirrors the server-side `isTfrActiveAt` so a client-side re-filter (e.g.
 * a safety pass over a cached active set) agrees exactly with the window query.
 *
 * @param tfr - A TFR record.
 * @param t - Query instant, epoch ms.
 * @returns Whether the TFR is active at `t`.
 */
export function isTfrActiveAt(
  tfr: Pick<TfrRecord, 'effectiveTs' | 'expireTs'>,
  t: number,
): boolean {
  const { effectiveTs, expireTs } = tfr;
  if (effectiveTs == null || expireTs == null) return false;
  return effectiveTs <= t && t <= expireTs;
}

/**
 * Filter a list of TFRs to those active at the instant `t`. Pure — used as a
 * client-side safety re-filter over a fetched set.
 */
export function tfrsActiveAt(tfrs: TfrRecord[], t: number): TfrRecord[] {
  return tfrs.filter((tfr) => isTfrActiveAt(tfr, t));
}

// ─── Presentation helpers ───────────────────────────────────────────────────────

/** True when a TFR has a renderable (non-null) geometry. */
export function hasGeometry(tfr: TfrRecord): boolean {
  return tfr.geometry != null && tfr.geometry.coordinates != null;
}

/**
 * Format a TFR's effective→expire window as a compact UTC range string, e.g.
 * `"2026-06-01 14:00Z → 2026-06-02 02:00Z"`. Null bounds render as `"—"`.
 */
export function formatTfrWindow(tfr: Pick<TfrRecord, 'effectiveTs' | 'expireTs'>): string {
  return `${formatTfrTs(tfr.effectiveTs)} → ${formatTfrTs(tfr.expireTs)}`;
}

/** Format a single TFR timestamp (epoch ms) as `"YYYY-MM-DD HH:MMZ"`, or `"—"` for null. */
export function formatTfrTs(ts: number | null): string {
  if (ts == null || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const date = d.toISOString().slice(0, 10);
  const time = d.toISOString().slice(11, 16);
  return `${date} ${time}Z`;
}
