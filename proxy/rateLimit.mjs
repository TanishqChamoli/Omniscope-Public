// proxy/rateLimit.mjs
// Per-IP fixed-window rate limiter, SCOPED to external-upstream routes only.
//
// Why this module exists / the scope rule (READ THIS before widening it):
//   Omniscope's data-serving endpoints are CHEAP LOCAL reads — Postgres
//   rollups (ship_snapshots / ship_snapshots_1m, flight snapshots, the unified
//   `events` table) and in-memory caches. The playback engine PREFETCHES
//   look-ahead windows, so it legitimately fires several /api/ships/window +
//   /api/flights/window (+ /api/events/window) requests in a short burst. That
//   burst is normal and MUST NOT be throttled — the DB handles it fine.
//
//   The ONLY routes that benefit from a per-IP limit are the ones that PROXY an
//   EXTERNAL / unofficial upstream on the request path; limiting those keeps us
//   a polite client and deters scraping THROUGH us. Everything else is exempt
//   by default (allowlist-by-default for internal reads), so no local DB/cache
//   read can ever return 429.
//
//   See isRateLimitedPath() for the exact (small) set of limited routes.

/**
 * Per-IP request ceiling within each fixed 60-second window. Generous on
 * purpose: the limiter only ever applies to the handful of external-proxy
 * routes (see {@link isRateLimitedPath}), never to internal reads. Override
 * with the RATE_LIMIT_RPM env var.
 *
 * @type {number}
 */
export const RATE_LIMIT_RPM = Number(process.env.RATE_LIMIT_RPM) || 120;

/** Fixed-window length in milliseconds. */
const WINDOW_MS = 60_000;

/** @type {Map<string, {count: number, resetAt: number}>} */
const rateLimitMap = new Map();

// Prune expired windows once per minute so the Map can't grow unbounded.
// Unref'd so it never keeps the process (or a test runner) alive on its own.
const pruneTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimitMap) {
    if (entry.resetAt <= now) rateLimitMap.delete(ip);
  }
}, WINDOW_MS);
pruneTimer.unref?.();

/**
 * Decide whether a request path should be per-IP rate-limited.
 *
 * ONLY routes that proxy an EXTERNAL / unofficial upstream on the request path
 * are limited (polite-client + anti-scrape):
 *   • /api/ships/vesselfinder[...]  — VesselFinder (unofficial)
 *   • /api/launches                 — thespacedevs LL2
 *   • /api/cyclones                 — NOAA NHC
 *   • /api/sanctions/vessels        — US Treasury OFAC SDN
 *   • /api/ports                    — NGA World Port Index
 *   • /api/military-bases           — OSM Overpass
 *   • /api/lightning/[...]          — Blitzortung relay
 *   • /api/gpsjam/<tile>            — gpsjam.org   (NOT /api/gpsjam/live)
 *   • /api/faa/[...]                — tfr.faa.gov
 *   • /api/cables/[...]             — submarinecablemap.com
 *   • /api/mccants/[...]            — mmccants.org TLE catalog
 *
 * Everything else is EXEMPT — these are cheap LOCAL reads (Postgres rollups /
 * in-memory caches) that the playback prefetch legitimately bursts and must
 * never be throttled:
 *   • /api/ships/{global,window,history,at,trails,status}
 *   • /api/flights/*  (global/military/viewport/window/history/at/trails/db-stats)
 *   • /api/events/*   (window + gdelt = Postgres; acled/gdacs = 5-min cached)
 *   • /api/gpsjam/live (Postgres jamming_windows)
 *   • /health, /admin, static assets, and any other non-listed path
 *
 * @param {string} pathname - Request path WITHOUT query string (e.g. "/api/ships/window").
 * @returns {boolean} true when the path should be rate-limited; false (exempt) otherwise.
 */
export function isRateLimitedPath(pathname) {
  if (typeof pathname !== 'string') return false;

  // /api/gpsjam/live is a LOCAL Postgres read that shares the /api/gpsjam/
  // prefix with the external tile proxy — exempt it explicitly, checked first.
  if (pathname === '/api/gpsjam/live') return false;

  return (
    pathname.startsWith('/api/ships/vesselfinder') ||
    pathname === '/api/launches' ||
    pathname === '/api/cyclones' ||
    pathname === '/api/sanctions/vessels' ||
    pathname === '/api/ports' ||
    pathname === '/api/military-bases' ||
    pathname.startsWith('/api/lightning/') ||
    pathname.startsWith('/api/gpsjam/') ||
    pathname.startsWith('/api/faa/') ||
    pathname.startsWith('/api/cables/') ||
    pathname.startsWith('/api/mccants/')
  );
}

/**
 * Check and increment the fixed-window rate-limit counter for `ip`.
 *
 * Call this ONLY for paths where {@link isRateLimitedPath} returned true.
 *
 * @param {string} ip - Client identifier (remote address).
 * @returns {{ allowed: boolean, retryAfterSec: number }}
 *   `allowed:false` once the IP exceeds {@link RATE_LIMIT_RPM} in the current
 *   window, with `retryAfterSec` = whole seconds until the window resets.
 */
export function checkRateLimit(ip) {
  const now = Date.now();
  let entry = rateLimitMap.get(ip);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + WINDOW_MS };
    rateLimitMap.set(ip, entry);
  }
  entry.count += 1;
  if (entry.count > RATE_LIMIT_RPM) {
    return { allowed: false, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  return { allowed: true, retryAfterSec: 0 };
}

/**
 * Clear all per-IP windows. Test-only helper so each test starts clean.
 *
 * @returns {void}
 */
export function __resetRateLimitForTest() {
  rateLimitMap.clear();
}
