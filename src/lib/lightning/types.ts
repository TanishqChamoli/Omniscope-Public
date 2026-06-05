import { z } from 'zod';

/**
 * Lifetime (ms) of a single lightning flash on the globe. Each strike appears
 * as a bright point that fades to fully transparent over this window and is
 * then removed. ~2 s reads as an ephemeral flash without lingering. Centralised
 * here so the store (rolling-list cap), the render layer (per-frame alpha ramp),
 * and the bornAt back-dating all agree on one value.
 */
export const LIGHTNING_FADE_MS = 2000;

/** Rolling window (ms) over which the LayerPanel computes a live strikes/min rate. */
export const LIGHTNING_RATE_WINDOW_MS = 60_000;

/**
 * Core flash colour (RGB, electric cyan-white). Alpha is driven per-frame by the
 * fade ramp — see {@link fadeAlpha} — so it is intentionally omitted here.
 */
export const LIGHTNING_CORE_RGB = { red: 0.78, green: 0.95, blue: 1.0 } as const;

/** Outline/halo colour (RGB, saturated cyan) drawn around the bright core. */
export const LIGHTNING_OUTLINE_RGB = { red: 0.3, green: 0.85, blue: 1.0 } as const;

/** Pixel size of a freshly-born flash (shrinks toward {@link LIGHTNING_MIN_PX} as it fades). */
export const LIGHTNING_MAX_PX = 16;
/** Pixel size of a flash at the very end of its life. */
export const LIGHTNING_MIN_PX = 5;

// ─── Normalized model ────────────────────────────────────────────────────────

/**
 * A normalized lightning strike as consumed by the Lightning layer.
 *
 * Mirrors the compact `{ ts, lat, lon }` shape emitted by the proxy's
 * `GET /api/lightning/recent` route (a pure read of the server-side Blitzortung
 * relay's in-memory ring buffer), plus a frontend-only stable `id` derived
 * during {@link parseLightningResponse} for render/dedup keying.
 */
export interface LightningStrike {
  /** Stable render/dedup key, synthesized from `ts:lat:lon`. */
  id: string;
  /** Strike time as epoch milliseconds (server clock). */
  ts: number;
  /** Latitude in decimal degrees (finite, −90…90). */
  lat: number;
  /** Longitude in decimal degrees (finite, −180…180). */
  lon: number;
}

/**
 * A strike enriched with its client-clock fade origin. `bornAt` is the epoch ms
 * at which the flash should be treated as fully bright (alpha 1.0); the flash
 * fades to 0 over {@link LIGHTNING_FADE_MS} after it. Held by the store and read
 * by the render layer so the fade survives store/render boundaries.
 */
export interface ActiveStrike extends LightningStrike {
  /** Client epoch ms marking the start of this flash's fade (see {@link computeBornAt}). */
  bornAt: number;
}

// ─── Raw API schema ──────────────────────────────────────────────────────────

const strikeSchema = z.object({
  ts: z.number(),
  lat: z.number(),
  lon: z.number(),
});

/** Schema for the `GET /api/lightning/recent` response envelope. */
export const lightningResponseSchema = z.object({
  strikes: z.array(z.unknown()).default([]),
  now: z.number(),
});

export type LightningResponseRaw = z.infer<typeof lightningResponseSchema>;
type RawStrike = z.infer<typeof strikeSchema>;

/** Parsed + normalized lightning response: validated strikes plus the server clock. */
export interface LightningResponse {
  /** Validated, normalized strikes (server-ordered). */
  strikes: LightningStrike[];
  /** Server epoch ms at response time — the basis for fade back-dating. */
  now: number;
}

// ─── Normalizer ──────────────────────────────────────────────────────────────

function normalizeStrike(input: unknown): LightningStrike | null {
  const parsed = strikeSchema.safeParse(input);
  if (!parsed.success) return null;
  const raw: RawStrike = parsed.data;

  // Coordinate + timestamp guards (the relay already validates, but the route is
  // network-sourced so re-validate before placing a flash on the globe).
  if (!Number.isFinite(raw.lat) || !Number.isFinite(raw.lon) || !Number.isFinite(raw.ts)) {
    return null;
  }
  if (raw.lat < -90 || raw.lat > 90 || raw.lon < -180 || raw.lon > 180) return null;
  if (raw.ts <= 0) return null;

  return {
    id: `${raw.ts}:${raw.lat}:${raw.lon}`,
    ts: raw.ts,
    lat: raw.lat,
    lon: raw.lon,
  };
}

/**
 * Parse and normalize a raw `GET /api/lightning/recent` response.
 *
 * Validates the `{ strikes, now }` envelope with Zod, then maps each entry into
 * the {@link LightningStrike} shape — synthesizing a stable `id` and dropping any
 * entry that fails validation or has an out-of-range coordinate/timestamp.
 *
 * @param json - Unknown JSON body from `/api/lightning/recent`
 * @returns The server clock (`now`) and the validated, normalized strikes
 * @throws {z.ZodError} If the response envelope is structurally invalid
 */
export function parseLightningResponse(json: unknown): LightningResponse {
  const parsed = lightningResponseSchema.parse(json);
  const strikes = parsed.strikes
    .map(normalizeStrike)
    .filter((s): s is LightningStrike => s !== null);
  return { strikes, now: parsed.now };
}

// ─── Since-cursor advance ─────────────────────────────────────────────────────

/**
 * Compute the next `since` cursor from the previous cursor and a freshly-received
 * batch of strikes.
 *
 * The cursor advances to the newest strike `ts` seen so the next poll requests
 * only strictly-newer strikes (the server filters `ts > since`). Using the max
 * received `ts` — rather than the server `now` — minimises the chance of missing
 * a strike that lands in the buffer just after the response was assembled, while
 * the server's strict `>` comparison guarantees no duplicates.
 *
 * When the batch is empty the cursor is left unchanged: a quiet poll never
 * rewinds it, and the very first polls (before any strike, while the relay is
 * connecting) keep `since` null so each one re-requests the whole window. A stale
 * cursor self-heals because the server clamps `since` to the retention window.
 *
 * @param prev - The previous cursor (epoch ms), or null on the first poll.
 * @param strikes - Strikes received in the latest response.
 * @returns The next cursor (epoch ms), or null if still none seen.
 */
export function advanceSince(
  prev: number | null,
  strikes: ReadonlyArray<{ ts: number }>,
): number | null {
  let next = prev;
  for (const s of strikes) {
    if (next === null || s.ts > next) next = s.ts;
  }
  return next;
}

// ─── Fade math ────────────────────────────────────────────────────────────────

/**
 * Compute a flash's client-clock fade origin (`bornAt`).
 *
 * A strike's age at the moment the response was built is `serverNow - ts` (both
 * server-clock, so any client/server clock skew cancels). We back-date the flash
 * by that age in client time so a strike that was already 1.5 s old when received
 * only has ~0.5 s of flash left, and a strike from deep in the 10-min window
 * (first poll) is born far enough in the past that it is already expired and
 * never flashes. The age is clamped to ≥ 0 so a strike timestamped slightly ahead
 * of the server clock never births in the future.
 *
 * @param ts - Strike epoch ms (server clock).
 * @param serverNow - Server epoch ms from the response envelope.
 * @param clientNow - Client epoch ms at ingest (defaults to `Date.now()`).
 * @returns The client epoch ms at which this flash is fully bright.
 */
export function computeBornAt(ts: number, serverNow: number, clientNow: number = Date.now()): number {
  const ageAtResponse = Math.max(0, serverNow - ts);
  return clientNow - ageAtResponse;
}

/**
 * Fade alpha (0…1) for a flash at `now`, given its `bornAt`.
 *
 * 1.0 at birth, easing to 0 at `bornAt + fadeMs` via a quadratic ease-out
 * (`(1 − t)²`) so the flash decays fast then tapers — the snappy look of a real
 * strike. Returns 0 once fully expired.
 *
 * @param bornAt - Client epoch ms when the flash was fully bright.
 * @param now - Current client epoch ms.
 * @param fadeMs - Flash lifetime (defaults to {@link LIGHTNING_FADE_MS}).
 */
export function fadeAlpha(bornAt: number, now: number, fadeMs: number = LIGHTNING_FADE_MS): number {
  const t = (now - bornAt) / fadeMs;
  if (t <= 0) return 1;
  if (t >= 1) return 0;
  const inv = 1 - t;
  return inv * inv;
}

/**
 * Whether a flash born at `bornAt` has fully faded (and should be removed) by `now`.
 *
 * @param bornAt - Client epoch ms when the flash was fully bright.
 * @param now - Current client epoch ms.
 * @param fadeMs - Flash lifetime (defaults to {@link LIGHTNING_FADE_MS}).
 */
export function isExpired(bornAt: number, now: number, fadeMs: number = LIGHTNING_FADE_MS): boolean {
  return now - bornAt >= fadeMs;
}
