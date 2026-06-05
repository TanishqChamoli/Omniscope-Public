import type { TfrRecord } from './types';
import { parseTfrResponse } from './types';

/**
 * TFR (Temporary Flight Restriction) endpoints, served by the local proxy from
 * the `tfr_events` Postgres replay store (see proxy/tfr.mjs + proxy/server.mjs):
 *
 *   GET /api/tfr/active            → TFRs active right now (LIVE mode).
 *   GET /api/tfr/window?t=<ms|ISO> → TFRs active at instant t (PLAYBACK mode).
 *
 * Both return `{ tfrs, count, t, tIso, fetchedAt }`. Empty/stale-safe upstream
 * (always 200, never 500); a malformed `t` returns 400.
 */
const TFR_ACTIVE_URL = '/api/tfr/active';
const TFR_WINDOW_URL = '/api/tfr/window';

/**
 * Fetch currently-active TFRs (`GET /api/tfr/active`) for LIVE mode.
 *
 * FAIL-SAFE: any network error, non-OK status, or malformed body resolves to
 * `[]` (never throws) — a dynamic overlay must degrade quietly. Abort (via
 * `signal`) also resolves to `[]`.
 *
 * @param signal - Optional AbortSignal for cancellation.
 * @returns Validated active TFRs, or `[]` on any failure.
 */
export async function fetchActiveTfrs(signal?: AbortSignal): Promise<TfrRecord[]> {
  try {
    const res = await fetch(TFR_ACTIVE_URL, { signal });
    if (!res.ok) return [];
    const json: unknown = await res.json();
    return parseTfrResponse(json);
  } catch {
    return [];
  }
}

/**
 * Fetch TFRs active at the instant `t` (`GET /api/tfr/window?t=<ms>`) for
 * PLAYBACK scrubbing. The server applies the active-at filter, so the result is
 * exactly the set visible at the scrubbed time.
 *
 * FAIL-SAFE: any network error, non-OK status (incl. a 400 on a malformed `t`),
 * or malformed body resolves to `[]` (never throws). Abort also resolves to `[]`.
 *
 * @param t - Query instant, epoch ms.
 * @param signal - Optional AbortSignal for cancellation.
 * @returns Validated TFRs active at `t`, or `[]` on any failure.
 */
export async function fetchTfrWindow(t: number, signal?: AbortSignal): Promise<TfrRecord[]> {
  try {
    const params = new URLSearchParams({ t: String(Math.floor(t)) });
    const res = await fetch(`${TFR_WINDOW_URL}?${params.toString()}`, { signal });
    if (!res.ok) return [];
    const json: unknown = await res.json();
    return parseTfrResponse(json);
  } catch {
    return [];
  }
}
