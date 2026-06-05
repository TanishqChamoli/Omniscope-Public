import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  parseLightningResponse,
  advanceSince,
  computeBornAt,
  fadeAlpha,
  isExpired,
  LIGHTNING_FADE_MS,
  type LightningStrike,
} from './types';

// ─── parseLightningResponse (normalizer) ──────────────────────────────────────

describe('parseLightningResponse', () => {
  const now = 1_780_309_580_000;

  it('normalizes a valid { strikes, now } envelope and preserves the server clock', () => {
    const json = {
      now,
      strikes: [
        { ts: now - 100, lat: 39.31, lon: -84.52 },
        { ts: now - 50, lat: -12.4, lon: 130.8 },
      ],
    };
    const res = parseLightningResponse(json);
    expect(res.now).toBe(now);
    expect(res.strikes).toHaveLength(2);
    expect(res.strikes[0]).toEqual({
      id: `${now - 100}:39.31:-84.52`,
      ts: now - 100,
      lat: 39.31,
      lon: -84.52,
    });
  });

  it('synthesizes a stable id from ts:lat:lon', () => {
    const res = parseLightningResponse({ now, strikes: [{ ts: 42, lat: 1, lon: 2 }] });
    expect(res.strikes[0]!.id).toBe('42:1:2');
  });

  it('defaults missing strikes to an empty array', () => {
    const res = parseLightningResponse({ now });
    expect(res.strikes).toEqual([]);
    expect(res.now).toBe(now);
  });

  it('drops strikes with out-of-range coordinates', () => {
    const json = {
      now,
      strikes: [
        { ts: now, lat: 91, lon: 0 }, // lat > 90
        { ts: now, lat: 0, lon: 181 }, // lon > 180
        { ts: now, lat: -90.1, lon: 0 }, // lat < -90
        { ts: now, lat: 45, lon: 45 }, // valid
      ],
    };
    const res = parseLightningResponse(json);
    expect(res.strikes).toHaveLength(1);
    expect(res.strikes[0]!.lat).toBe(45);
  });

  it('drops strikes with non-positive or non-finite timestamps', () => {
    const json = {
      now,
      strikes: [
        { ts: 0, lat: 10, lon: 10 },
        { ts: -5, lat: 10, lon: 10 },
        { ts: now, lat: 10, lon: 10 }, // valid
      ],
    };
    const res = parseLightningResponse(json);
    expect(res.strikes).toHaveLength(1);
    expect(res.strikes[0]!.ts).toBe(now);
  });

  it('drops structurally malformed strike entries (missing/typed fields)', () => {
    const json = {
      now,
      strikes: [
        { ts: now, lat: 'x', lon: 10 }, // wrong type
        { ts: now, lon: 10 }, // missing lat
        null,
        { ts: now, lat: 10, lon: 10 }, // valid
      ],
    };
    const res = parseLightningResponse(json);
    expect(res.strikes).toHaveLength(1);
  });

  it('throws a ZodError when the envelope is invalid (missing now)', () => {
    expect(() => parseLightningResponse({ strikes: [] })).toThrow(ZodError);
  });
});

// ─── advanceSince (since-cursor advance logic) ────────────────────────────────

describe('advanceSince', () => {
  const strikesAt = (...ts: number[]): LightningStrike[] =>
    ts.map((t) => ({ id: `${t}`, ts: t, lat: 0, lon: 0 }));

  it('returns the max ts when starting from null', () => {
    expect(advanceSince(null, strikesAt(100, 300, 200))).toBe(300);
  });

  it('advances to the newest ts when the batch is newer than the cursor', () => {
    expect(advanceSince(1000, strikesAt(1100, 1500, 1200))).toBe(1500);
  });

  it('picks the maximum ts, not the last element in the array', () => {
    expect(advanceSince(null, strikesAt(900, 100, 500))).toBe(900);
  });

  it('keeps the previous cursor when all strikes are older (no rewind)', () => {
    expect(advanceSince(2000, strikesAt(500, 1999))).toBe(2000);
  });

  it('leaves the cursor unchanged for an empty batch', () => {
    expect(advanceSince(1234, [])).toBe(1234);
    expect(advanceSince(null, [])).toBeNull();
  });

  it('advances past a cursor equal to a strike ts (strict newer)', () => {
    // A strike exactly at the cursor does not advance it; a newer one does.
    expect(advanceSince(1000, strikesAt(1000))).toBe(1000);
    expect(advanceSince(1000, strikesAt(1000, 1001))).toBe(1001);
  });
});

// ─── computeBornAt (fade back-dating) ─────────────────────────────────────────

describe('computeBornAt', () => {
  it('back-dates the fade origin by the strike age at response time', () => {
    const serverNow = 10_000;
    const clientNow = 50_000;
    // strike was 3s old when the response was built → born 3s before clientNow
    expect(computeBornAt(serverNow - 3000, serverNow, clientNow)).toBe(clientNow - 3000);
  });

  it('uses clientNow exactly for a strike timed at serverNow', () => {
    expect(computeBornAt(10_000, 10_000, 50_000)).toBe(50_000);
  });

  it('clamps the age to ≥ 0 so a future-timestamped strike never births ahead of clientNow', () => {
    // ts ahead of serverNow → age clamped to 0 → bornAt == clientNow
    expect(computeBornAt(10_500, 10_000, 50_000)).toBe(50_000);
  });

  it('produces an already-expired bornAt for deep-window (first-poll) strikes', () => {
    const serverNow = 1_000_000;
    const clientNow = 1_000_000;
    // a strike 9 minutes old is far past the fade window
    const bornAt = computeBornAt(serverNow - 9 * 60_000, serverNow, clientNow);
    expect(isExpired(bornAt, clientNow)).toBe(true);
  });
});

// ─── fadeAlpha / isExpired (per-frame fade ramp) ──────────────────────────────

describe('fadeAlpha', () => {
  it('is fully bright at birth', () => {
    expect(fadeAlpha(1000, 1000)).toBe(1);
  });

  it('clamps to 1 before birth', () => {
    expect(fadeAlpha(1000, 900)).toBe(1);
  });

  it('is zero once the fade window has elapsed', () => {
    expect(fadeAlpha(1000, 1000 + LIGHTNING_FADE_MS)).toBe(0);
    expect(fadeAlpha(1000, 1000 + LIGHTNING_FADE_MS + 500)).toBe(0);
  });

  it('eases out quadratically — at the midpoint alpha is (1 − 0.5)² = 0.25', () => {
    const mid = 1000 + LIGHTNING_FADE_MS / 2;
    expect(fadeAlpha(1000, mid)).toBeCloseTo(0.25, 6);
  });

  it('decreases monotonically across the lifetime', () => {
    let prev = Infinity;
    for (let t = 0; t <= LIGHTNING_FADE_MS; t += 100) {
      const a = fadeAlpha(0, t);
      expect(a).toBeLessThanOrEqual(prev);
      prev = a;
    }
  });
});

describe('isExpired', () => {
  it('is false within the fade window', () => {
    expect(isExpired(1000, 1000)).toBe(false);
    expect(isExpired(1000, 1000 + LIGHTNING_FADE_MS - 1)).toBe(false);
  });

  it('is true at or past the fade window', () => {
    expect(isExpired(1000, 1000 + LIGHTNING_FADE_MS)).toBe(true);
    expect(isExpired(1000, 1000 + LIGHTNING_FADE_MS + 1)).toBe(true);
  });
});
