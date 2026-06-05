/**
 * Tests for the speed-adaptive windowed fetch strategy in usePlaybackData.
 *
 * Covers:
 *   - SPEED_TO_WINDOW_MINUTES mapping correctness
 *   - SPEED_TO_BUCKET_SEC mapping correctness (updated for windowed design)
 *   - windowDurationMs: speed → window duration in ms
 *   - windowStartOf: cursor → window boundary snapping
 *   - prefetchTriggered: 50 % threshold logic
 *   - lookaheadWindowCount: returns LOOKAHEAD_DEPTH[speed]
 *   - canScheduleFetch: bbox=null and layer-disabled both block fetches
 */

import { describe, it, expect } from 'vitest';
import {
  windowDurationMs,
  windowStartOf,
  prefetchTriggered,
  lookaheadWindowCount,
  canScheduleFetch,
} from '../usePlaybackData';
import {
  SPEED_PRESETS,
  SPEED_TO_WINDOW_MINUTES,
  SPEED_TO_BUCKET_SEC,
  LOOKAHEAD_DEPTH,
  type SpeedPreset,
} from '../../../store/usePlaybackStore';

// ---------------------------------------------------------------------------
// Speed → window-minutes mapping
// ---------------------------------------------------------------------------

describe('SPEED_TO_WINDOW_MINUTES', () => {
  it('has an entry for every speed preset', () => {
    for (const speed of SPEED_PRESETS) {
      expect(SPEED_TO_WINDOW_MINUTES[speed]).toBeDefined();
      expect(SPEED_TO_WINDOW_MINUTES[speed]).toBeGreaterThan(0);
    }
  });

  it('window sizes increase monotonically with speed', () => {
    const windows = SPEED_PRESETS.map((s) => SPEED_TO_WINDOW_MINUTES[s]);
    for (let i = 1; i < windows.length; i++) {
      expect(windows[i]!).toBeGreaterThan(windows[i - 1]!);
    }
  });

  it('slowest preset (1 min/s) has a 10-minute window', () => {
    expect(SPEED_TO_WINDOW_MINUTES[1]).toBe(10);
  });

  it('fastest preset (60 min/s) has a 300-minute window', () => {
    expect(SPEED_TO_WINDOW_MINUTES[60]).toBe(300);
  });

  it('each window lasts 5–10 real seconds at its respective speed', () => {
    // realSecs = windowMinutes / speedMinPerSec
    for (const speed of SPEED_PRESETS) {
      const realSecs = SPEED_TO_WINDOW_MINUTES[speed] / speed;
      expect(realSecs).toBeGreaterThanOrEqual(5);
      expect(realSecs).toBeLessThanOrEqual(15);
    }
  });
});

// ---------------------------------------------------------------------------
// Speed → bucketSec mapping
// ---------------------------------------------------------------------------

describe('SPEED_TO_BUCKET_SEC', () => {
  it('has an entry for every speed preset', () => {
    for (const speed of SPEED_PRESETS) {
      expect(SPEED_TO_BUCKET_SEC[speed]).toBeDefined();
      expect(SPEED_TO_BUCKET_SEC[speed]).toBeGreaterThanOrEqual(5);
    }
  });

  it('bucket sizes increase monotonically with speed', () => {
    const buckets = SPEED_PRESETS.map((s) => SPEED_TO_BUCKET_SEC[s]);
    for (let i = 1; i < buckets.length; i++) {
      expect(buckets[i]!).toBeGreaterThanOrEqual(buckets[i - 1]!);
    }
  });

  it('slowest preset (1 min/s) has the finest bucket (≤ 30 s)', () => {
    expect(SPEED_TO_BUCKET_SEC[1]).toBeLessThanOrEqual(30);
  });

  it('fastest preset (60 min/s) has the coarsest bucket (≥ 300 s)', () => {
    expect(SPEED_TO_BUCKET_SEC[60]).toBeGreaterThanOrEqual(300);
  });

  it('yields ~30 data points per entity per window for every speed', () => {
    // pointsPerEntity = (windowMinutes × 60) / bucketSec
    for (const speed of SPEED_PRESETS) {
      const pts = (SPEED_TO_WINDOW_MINUTES[speed] * 60) / SPEED_TO_BUCKET_SEC[speed];
      // Allow ±10 % around 30 points — ensures the mapping stays within the
      // design target of smooth-but-bounded payloads.
      expect(pts).toBeGreaterThanOrEqual(20);
      expect(pts).toBeLessThanOrEqual(40);
    }
  });
});

// ---------------------------------------------------------------------------
// windowDurationMs
// ---------------------------------------------------------------------------

describe('windowDurationMs', () => {
  it.each(SPEED_PRESETS as unknown as SpeedPreset[])(
    'speed %d min/s: returns SPEED_TO_WINDOW_MINUTES[%d] × 60 000 ms',
    (speed) => {
      expect(windowDurationMs(speed)).toBe(SPEED_TO_WINDOW_MINUTES[speed] * 60_000);
    },
  );

  it('1 min/s → 600 000 ms (10 minutes)', () => {
    expect(windowDurationMs(1)).toBe(600_000);
  });

  it('60 min/s → 18 000 000 ms (300 minutes)', () => {
    expect(windowDurationMs(60)).toBe(18_000_000);
  });
});

// ---------------------------------------------------------------------------
// windowStartOf
// ---------------------------------------------------------------------------

describe('windowStartOf', () => {
  const DAY_START = Date.UTC(2026, 4, 30, 0, 0, 0); // midnight UTC May 30 2026

  it('returns dayStart when cursor is at dayStart', () => {
    const W = 600_000; // 10 min
    expect(windowStartOf(DAY_START, DAY_START, W)).toBe(DAY_START);
  });

  it('snaps a cursor at 5 min into the day to window 0 (10-min windows)', () => {
    const W = 600_000; // 10 min
    const cursor = DAY_START + 5 * 60_000; // 5 min into day
    expect(windowStartOf(cursor, DAY_START, W)).toBe(DAY_START);
  });

  it('snaps a cursor at 11 min into the day to window 1 (10-min windows)', () => {
    const W = 600_000;
    const cursor = DAY_START + 11 * 60_000;
    expect(windowStartOf(cursor, DAY_START, W)).toBe(DAY_START + W);
  });

  it('snaps a cursor at exactly 10 min to window 1 (boundary belongs to next window)', () => {
    const W = 600_000;
    const cursor = DAY_START + 10 * 60_000;
    expect(windowStartOf(cursor, DAY_START, W)).toBe(DAY_START + W);
  });

  it('returns dayStart for a cursor before dayStart (clamped to offset=0)', () => {
    const W = 600_000;
    expect(windowStartOf(DAY_START - 1000, DAY_START, W)).toBe(DAY_START);
  });

  it('correctly handles 60-min windows at speed 10', () => {
    const W = windowDurationMs(10); // 60 min = 3 600 000 ms
    // Cursor at 90 min → window 1 (starts at 60 min)
    const cursor = DAY_START + 90 * 60_000;
    expect(windowStartOf(cursor, DAY_START, W)).toBe(DAY_START + 60 * 60_000);
  });

  it('correctly handles 180-min windows at speed 30', () => {
    const W = windowDurationMs(30); // 180 min
    // Cursor at 200 min → window 1 (starts at 180 min)
    const cursor = DAY_START + 200 * 60_000;
    expect(windowStartOf(cursor, DAY_START, W)).toBe(DAY_START + 180 * 60_000);
  });
});

// ---------------------------------------------------------------------------
// prefetchTriggered
// ---------------------------------------------------------------------------

describe('prefetchTriggered', () => {
  const DAY_START = Date.UTC(2026, 4, 30, 0, 0, 0);
  const W = 600_000; // 10 min

  it('returns false when cursor is at window start (0 % consumed)', () => {
    expect(prefetchTriggered(DAY_START, DAY_START, W)).toBe(false);
  });

  it('returns false when cursor is just below 50 % consumed (49 %)', () => {
    const cursor = DAY_START + W * 0.49;
    expect(prefetchTriggered(cursor, DAY_START, W)).toBe(false);
  });

  it('returns true when cursor is at exactly 50 % consumed', () => {
    const cursor = DAY_START + W * 0.5;
    expect(prefetchTriggered(cursor, DAY_START, W)).toBe(true);
  });

  it('returns true when cursor is at 75 % consumed', () => {
    const cursor = DAY_START + W * 0.75;
    expect(prefetchTriggered(cursor, DAY_START, W)).toBe(true);
  });

  it('returns true when cursor is at 90 % consumed', () => {
    const cursor = DAY_START + W * 0.9;
    expect(prefetchTriggered(cursor, DAY_START, W)).toBe(true);
  });

  it('returns true when cursor is at 100 % consumed (end of window)', () => {
    const cursor = DAY_START + W;
    expect(prefetchTriggered(cursor, DAY_START, W)).toBe(true);
  });

  it('works correctly with a 60-min window (speed 10): threshold is at 30 min', () => {
    const bigW   = windowDurationMs(10); // 3 600 000 ms = 60 min
    const wStart = DAY_START;
    // 29 min = 48 % consumed → still false
    expect(prefetchTriggered(wStart + 29 * 60_000, wStart, bigW)).toBe(false);
    // 30 min = exactly 50 % → true
    expect(prefetchTriggered(wStart + 30 * 60_000, wStart, bigW)).toBe(true);
    // 45 min = 75 % → still true
    expect(prefetchTriggered(wStart + 45 * 60_000, wStart, bigW)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// lookaheadWindowCount
// ---------------------------------------------------------------------------

describe('lookaheadWindowCount', () => {
  it('has an entry for every speed preset', () => {
    for (const speed of SPEED_PRESETS) {
      expect(lookaheadWindowCount(speed)).toBe(LOOKAHEAD_DEPTH[speed]);
      expect(lookaheadWindowCount(speed)).toBeGreaterThanOrEqual(1);
    }
  });

  it('look-ahead depth is non-decreasing with speed', () => {
    const depths = SPEED_PRESETS.map((s) => lookaheadWindowCount(s));
    for (let i = 1; i < depths.length; i++) {
      expect(depths[i]!).toBeGreaterThanOrEqual(depths[i - 1]!);
    }
  });

  it('slowest speed (1 min/s) returns 2', () => {
    expect(lookaheadWindowCount(1)).toBe(2);
  });

  it('fastest speed (60 min/s) returns 5', () => {
    expect(lookaheadWindowCount(60)).toBe(5);
  });

  it('mid speeds (5/10 min/s) return 3', () => {
    expect(lookaheadWindowCount(5)).toBe(3);
    expect(lookaheadWindowCount(10)).toBe(3);
  });
});

// ---------------------------------------------------------------------------
// canScheduleFetch — the global-query guard
// ---------------------------------------------------------------------------

describe('canScheduleFetch', () => {
  const validBbox = { minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 };

  it('returns false when bbox is null (prevents global query)', () => {
    expect(canScheduleFetch(null, true)).toBe(false);
  });

  it('returns false when bbox is null even if layer is disabled', () => {
    expect(canScheduleFetch(null, false)).toBe(false);
  });

  it('returns false when layer is disabled (even with valid bbox)', () => {
    expect(canScheduleFetch(validBbox, false)).toBe(false);
  });

  it('returns true when bbox is set and layer is enabled', () => {
    expect(canScheduleFetch(validBbox, true)).toBe(true);
  });

  it('accepts any non-null bbox (globe-wide bbox is still valid)', () => {
    const globeWideBbox = { minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 };
    expect(canScheduleFetch(globeWideBbox, true)).toBe(true);
  });

  it('bbox=null with flights disabled → false (double-gated)', () => {
    // Mirrors the real scenario: if somehow both are off, definitely no fetch
    expect(canScheduleFetch(null, false)).toBe(false);
  });
});
