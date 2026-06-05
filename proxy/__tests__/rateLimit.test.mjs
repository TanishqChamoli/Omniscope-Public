// @vitest-environment node
/**
 * Unit tests for the per-IP rate limiter and — critically — its SCOPE.
 *
 * The bug these tests lock down: a global limiter on all /api/* was throttling
 * the playback window endpoints (/api/ships/window, /api/flights/window) and
 * other cheap LOCAL reads, returning 429 to the legitimate prefetch burst.
 *
 *   - isRateLimitedPath — the scope decision. Internal DB/cache reads MUST be
 *     exempt (false); only external-upstream proxy routes are limited (true).
 *   - checkRateLimit    — fixed-window counter: allows up to RATE_LIMIT_RPM per
 *     IP per window, blocks the overflow, and is independent per IP.
 */
import { describe, expect, it, beforeEach } from 'vitest';
import {
  isRateLimitedPath,
  checkRateLimit,
  RATE_LIMIT_RPM,
  __resetRateLimitForTest,
} from '../rateLimit.mjs';

// ---------------------------------------------------------------------------
// isRateLimitedPath — EXEMPT (internal DB / in-memory reads must NEVER 429)
// ---------------------------------------------------------------------------

describe('isRateLimitedPath — internal LOCAL reads are EXEMPT', () => {
  // The exact endpoints called out in the bug report + every other internal read.
  const exempt = [
    // Playback window endpoints (the reported bug) — Postgres reads.
    '/api/ships/window',
    '/api/flights/window',
    '/api/events/window',
    // Live in-memory / DB snapshot reads.
    '/api/ships/global',
    '/api/ships/history',
    '/api/ships/at',
    '/api/ships/trails',
    '/api/ships/status',
    '/api/flights/global',
    '/api/flights/military',
    '/api/flights/viewport',
    '/api/flights/history',
    '/api/flights/at',
    '/api/flights/trails',
    '/api/flights/db-stats',
    // Events store — window/gdelt are Postgres; acled/gdacs are 5-min cached.
    '/api/events/gdelt',
    '/api/events/acled',
    '/api/events/gdacs',
    // gps-jamming LIVE is a Postgres read (shares the /api/gpsjam/ prefix).
    '/api/gpsjam/live',
    // Non-API paths are never limited.
    '/health',
    '/admin/',
    '/',
  ];

  for (const p of exempt) {
    it(`exempts ${p}`, () => {
      expect(isRateLimitedPath(p)).toBe(false);
    });
  }

  it('exempts window endpoints regardless of (already-stripped) trailing path', () => {
    expect(isRateLimitedPath('/api/ships/window')).toBe(false);
    expect(isRateLimitedPath('/api/flights/window')).toBe(false);
  });

  it('returns false for non-string input (defensive)', () => {
    // @ts-expect-error — exercising the runtime guard
    expect(isRateLimitedPath(undefined)).toBe(false);
    // @ts-expect-error
    expect(isRateLimitedPath(null)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// isRateLimitedPath — LIMITED (external / unofficial upstream proxy routes)
// ---------------------------------------------------------------------------

describe('isRateLimitedPath — external-upstream proxy routes are LIMITED', () => {
  const limited = [
    '/api/ships/vesselfinder',
    '/api/ships/vesselfinder/viewport',
    '/api/launches',
    '/api/cyclones',
    '/api/lightning/recent',
    '/api/gpsjam/2024-01-01',      // gpsjam.org tile proxy (NOT /live)
    '/api/faa/tfr',
    '/api/cables/cable-geo',
    '/api/mccants/classfd',
  ];

  for (const p of limited) {
    it(`limits ${p}`, () => {
      expect(isRateLimitedPath(p)).toBe(true);
    });
  }

  it('limits the gpsjam tile proxy but NOT the gpsjam/live DB read', () => {
    expect(isRateLimitedPath('/api/gpsjam/live')).toBe(false);
    expect(isRateLimitedPath('/api/gpsjam/2024-12-31')).toBe(true);
  });

  it('limits vesselfinder but NOT the sibling ships DB reads', () => {
    expect(isRateLimitedPath('/api/ships/vesselfinder')).toBe(true);
    expect(isRateLimitedPath('/api/ships/window')).toBe(false);
    expect(isRateLimitedPath('/api/ships/global')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// checkRateLimit — fixed-window counter behaviour
// ---------------------------------------------------------------------------

describe('checkRateLimit', () => {
  beforeEach(() => {
    __resetRateLimitForTest();
  });

  it('allows exactly RATE_LIMIT_RPM requests, then blocks the overflow', () => {
    const ip = '203.0.113.7';
    for (let i = 0; i < RATE_LIMIT_RPM; i++) {
      expect(checkRateLimit(ip).allowed).toBe(true);
    }
    const blocked = checkRateLimit(ip);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    expect(blocked.retryAfterSec).toBeLessThanOrEqual(60);
  });

  it('tracks each IP independently', () => {
    const a = '198.51.100.1';
    const b = '198.51.100.2';
    for (let i = 0; i < RATE_LIMIT_RPM; i++) checkRateLimit(a);
    expect(checkRateLimit(a).allowed).toBe(false); // a exhausted
    expect(checkRateLimit(b).allowed).toBe(true);  // b is fresh
  });

  it('reset clears all windows (fresh allowance afterwards)', () => {
    const ip = '192.0.2.50';
    for (let i = 0; i < RATE_LIMIT_RPM + 5; i++) checkRateLimit(ip);
    expect(checkRateLimit(ip).allowed).toBe(false);
    __resetRateLimitForTest();
    expect(checkRateLimit(ip).allowed).toBe(true);
  });
});
