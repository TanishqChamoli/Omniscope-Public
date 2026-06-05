/**
 * Unit tests for src/store/usePlaybackStore.ts
 *
 * Tests cover:
 *   - dayStartMs / dayEndMs helpers
 *   - SPEED_TO_BUCKET_SEC mapping
 *   - Store actions: setMode, setSelectedDay, setCurrentTime, _tick, etc.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  usePlaybackStore,
  dayStartMs,
  dayEndMs,
  SPEED_PRESETS,
  SPEED_TO_BUCKET_SEC,
  MAX_RETENTION_DAYS,
} from '../../../store/usePlaybackStore';

// ---------------------------------------------------------------------------
// Day helper functions
// ---------------------------------------------------------------------------

describe('dayStartMs', () => {
  it('returns UTC midnight for a timestamp in the middle of the day', () => {
    const noon = Date.UTC(2026, 4, 30, 12, 0, 0); // 2026-05-30 12:00:00 UTC
    const start = dayStartMs(noon);
    expect(start).toBe(Date.UTC(2026, 4, 30, 0, 0, 0));
  });

  it('returns the same value for UTC midnight itself', () => {
    const midnight = Date.UTC(2026, 4, 30, 0, 0, 0);
    expect(dayStartMs(midnight)).toBe(midnight);
  });

  it('returns the correct day for 23:59:59 UTC', () => {
    const lateNight = Date.UTC(2026, 4, 30, 23, 59, 59, 999);
    expect(dayStartMs(lateNight)).toBe(Date.UTC(2026, 4, 30, 0, 0, 0));
  });

  it('handles month/year boundaries (Dec 31 → Jan 1)', () => {
    const dec31 = Date.UTC(2025, 11, 31, 23, 59, 59);
    expect(dayStartMs(dec31)).toBe(Date.UTC(2025, 11, 31, 0, 0, 0));
  });
});

describe('dayEndMs', () => {
  it('returns 24 h after dayStartMs for the same ms', () => {
    const noon = Date.UTC(2026, 4, 30, 12, 0, 0);
    expect(dayEndMs(noon)).toBe(dayStartMs(noon) + 24 * 60 * 60 * 1000);
  });

  it('is exactly UTC midnight of the next day', () => {
    const t = Date.UTC(2026, 4, 30, 6, 0, 0);
    expect(dayEndMs(t)).toBe(Date.UTC(2026, 4, 31, 0, 0, 0));
  });

  it('dayEndMs(t) - dayStartMs(t) is always exactly 86 400 000 ms', () => {
    const samples = [
      Date.UTC(2026, 0, 1),     // New Year
      Date.UTC(2026, 1, 28),    // Feb 28
      Date.UTC(2024, 1, 28),    // Feb 28 in leap year
      Date.UTC(2026, 11, 31),   // Dec 31
    ];
    for (const t of samples) {
      expect(dayEndMs(t) - dayStartMs(t)).toBe(86_400_000);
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
      expect(SPEED_TO_BUCKET_SEC[speed]).toBeGreaterThanOrEqual(5); // server minimum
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
});

// ---------------------------------------------------------------------------
// Store state + actions
// ---------------------------------------------------------------------------

// Reset store to a deterministic state before each test
const MS_PER_DAY = 24 * 60 * 60 * 1_000;
function yesterdayStart(): number {
  return dayStartMs(Date.now() - MS_PER_DAY);
}

beforeEach(() => {
  usePlaybackStore.setState({
    mode:           'live',
    selectedDay:    yesterdayStart(),
    currentTime:    yesterdayStart(),
    playing:        false,
    speedMinPerSec: 10,
    bbox:           null,
  });
});

describe('usePlaybackStore — initial defaults', () => {
  it('defaults to live mode', () => {
    expect(usePlaybackStore.getState().mode).toBe('live');
  });

  it('defaults to not playing', () => {
    expect(usePlaybackStore.getState().playing).toBe(false);
  });

  it('defaults speed to 10 min/s', () => {
    expect(usePlaybackStore.getState().speedMinPerSec).toBe(10);
  });

  it('defaults bbox to null', () => {
    expect(usePlaybackStore.getState().bbox).toBeNull();
  });
});

describe('setMode', () => {
  it('switching to playback resets cursor to start of selected day', () => {
    const { setMode, selectedDay } = usePlaybackStore.getState();
    setMode('playback');
    expect(usePlaybackStore.getState().currentTime).toBe(dayStartMs(selectedDay));
  });

  it('switching back to live stops playback', () => {
    const s = usePlaybackStore.getState();
    s.setMode('playback');
    s.play();
    s.setMode('live');
    expect(usePlaybackStore.getState().playing).toBe(false);
  });

  it('switching to live preserves the currentTime', () => {
    const s = usePlaybackStore.getState();
    const t = s.selectedDay + 3600_000;
    s.setCurrentTime(t);
    s.setMode('live');
    // currentTime is preserved when going to live
    expect(usePlaybackStore.getState().currentTime).toBe(t);
  });
});

describe('setSelectedDay', () => {
  it('resets currentTime to the new day start', () => {
    const newDay = dayStartMs(Date.now() - 2 * MS_PER_DAY);
    usePlaybackStore.getState().setSelectedDay(newDay);
    expect(usePlaybackStore.getState().currentTime).toBe(newDay);
  });

  it('pauses playback when day changes', () => {
    usePlaybackStore.getState().play();
    usePlaybackStore.getState().setSelectedDay(dayStartMs(Date.now() - 2 * MS_PER_DAY));
    expect(usePlaybackStore.getState().playing).toBe(false);
  });

  it('clamps day to the oldest retention boundary', () => {
    const tooOld = dayStartMs(Date.now() - (MAX_RETENTION_DAYS + 10) * MS_PER_DAY);
    usePlaybackStore.getState().setSelectedDay(tooOld);
    const { selectedDay } = usePlaybackStore.getState();
    const oldest = dayStartMs(Date.now() - MAX_RETENTION_DAYS * MS_PER_DAY);
    expect(selectedDay).toBeGreaterThanOrEqual(oldest);
  });

  it('clamps day to today (not future)', () => {
    const future = dayStartMs(Date.now() + 7 * MS_PER_DAY);
    usePlaybackStore.getState().setSelectedDay(future);
    const { selectedDay } = usePlaybackStore.getState();
    expect(selectedDay).toBeLessThanOrEqual(dayStartMs(Date.now()));
  });
});

describe('setCurrentTime', () => {
  it('clamps to day start when given a value before the day', () => {
    usePlaybackStore.getState().setMode('playback');
    const { selectedDay } = usePlaybackStore.getState();
    usePlaybackStore.getState().setCurrentTime(0);
    expect(usePlaybackStore.getState().currentTime).toBe(dayStartMs(selectedDay));
  });

  it('clamps to day end − 1 ms when given a value after the day', () => {
    usePlaybackStore.getState().setMode('playback');
    const { selectedDay } = usePlaybackStore.getState();
    usePlaybackStore.getState().setCurrentTime(dayEndMs(selectedDay) + 9999);
    expect(usePlaybackStore.getState().currentTime).toBe(dayEndMs(selectedDay) - 1);
  });

  it('stores an exact in-range value unchanged', () => {
    usePlaybackStore.getState().setMode('playback');
    const { selectedDay } = usePlaybackStore.getState();
    const t = dayStartMs(selectedDay) + 3 * 3600_000; // +3 h
    usePlaybackStore.getState().setCurrentTime(t);
    expect(usePlaybackStore.getState().currentTime).toBe(t);
  });
});

describe('play / pause / toggle', () => {
  it('play sets playing to true', () => {
    usePlaybackStore.getState().play();
    expect(usePlaybackStore.getState().playing).toBe(true);
  });

  it('pause sets playing to false', () => {
    usePlaybackStore.getState().play();
    usePlaybackStore.getState().pause();
    expect(usePlaybackStore.getState().playing).toBe(false);
  });

  it('toggle flips the playing state', () => {
    expect(usePlaybackStore.getState().playing).toBe(false);
    usePlaybackStore.getState().toggle();
    expect(usePlaybackStore.getState().playing).toBe(true);
    usePlaybackStore.getState().toggle();
    expect(usePlaybackStore.getState().playing).toBe(false);
  });
});

describe('_tick', () => {
  beforeEach(() => {
    // Put store in a playing playback state at day start
    const s = usePlaybackStore.getState();
    s.setMode('playback');
    s.play();
  });

  it('advances currentTime by speed × 60 × deltaRealMs simulated ms', () => {
    const before = usePlaybackStore.getState().currentTime;
    const speed  = usePlaybackStore.getState().speedMinPerSec; // 10 min/s
    usePlaybackStore.getState()._tick(1000); // 1 real second
    const after = usePlaybackStore.getState().currentTime;
    // 10 min/s × 60 s/min × 1000 ms = 600 000 simulated ms = 10 min
    expect(after - before).toBeCloseTo(speed * 60 * 1000);
  });

  it('is a no-op when not playing', () => {
    usePlaybackStore.getState().pause();
    const before = usePlaybackStore.getState().currentTime;
    usePlaybackStore.getState()._tick(5000);
    expect(usePlaybackStore.getState().currentTime).toBe(before);
  });

  it('is a no-op when mode is live', () => {
    usePlaybackStore.getState().setMode('live');
    const before = usePlaybackStore.getState().currentTime;
    usePlaybackStore.getState()._tick(5000);
    expect(usePlaybackStore.getState().currentTime).toBe(before);
  });

  it('pauses and clamps to day end − 1 when cursor overshoots', () => {
    const { selectedDay } = usePlaybackStore.getState();
    // Jump near end of day (23 h in)
    usePlaybackStore.getState().setCurrentTime(dayStartMs(selectedDay) + 23 * 3600_000);
    // A large tick that would overshoot midnight
    usePlaybackStore.getState()._tick(10 * 60 * 1000); // 10 real min = huge simulated jump
    const { currentTime, playing } = usePlaybackStore.getState();
    expect(playing).toBe(false);
    expect(currentTime).toBe(dayEndMs(selectedDay) - 1);
  });

  it('advances correctly with speed 1 min/s over 1 real second', () => {
    usePlaybackStore.getState().setSpeed(1);
    const before = usePlaybackStore.getState().currentTime;
    usePlaybackStore.getState()._tick(1000);
    // 1 min/s × 60 s/min × 1000 ms = 60 000 simulated ms = 1 min
    expect(usePlaybackStore.getState().currentTime - before).toBeCloseTo(60_000);
  });

  it('advances correctly with speed 60 min/s over 1 real second', () => {
    usePlaybackStore.getState().setSpeed(60);
    const before = usePlaybackStore.getState().currentTime;
    usePlaybackStore.getState()._tick(1000);
    // 60 min/s × 60 × 1000 = 3 600 000 ms = 1 hour
    expect(usePlaybackStore.getState().currentTime - before).toBeCloseTo(3_600_000);
  });
});

describe('getBucketSec', () => {
  it('returns the correct bucket for each speed preset', () => {
    for (const speed of SPEED_PRESETS) {
      usePlaybackStore.getState().setSpeed(speed);
      expect(usePlaybackStore.getState().getBucketSec()).toBe(SPEED_TO_BUCKET_SEC[speed]);
    }
  });
});

describe('getDayRange', () => {
  it('returns [dayStart, dayEnd] for the selected day', () => {
    const { selectedDay, getDayRange } = usePlaybackStore.getState();
    const [start, end] = getDayRange();
    expect(start).toBe(dayStartMs(selectedDay));
    expect(end).toBe(dayEndMs(selectedDay));
    expect(end - start).toBe(86_400_000);
  });
});

describe('setBbox', () => {
  it('stores the bbox', () => {
    const bbox = { minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 };
    usePlaybackStore.getState().setBbox(bbox);
    expect(usePlaybackStore.getState().bbox).toEqual(bbox);
  });

  it('clears the bbox when set to null', () => {
    usePlaybackStore.getState().setBbox({ minLat: 0, maxLat: 10, minLon: 0, maxLon: 10 });
    usePlaybackStore.getState().setBbox(null);
    expect(usePlaybackStore.getState().bbox).toBeNull();
  });

  // --- Reference-stability guard (playback "blink" fix) ----------------------
  // computeAndSetBbox() in PlaybackLayer builds a fresh object literal on every
  // camera.moveEnd. The full cache-invalidation effect in usePlaybackData keys
  // off the bbox *reference*, so an equal-valued object must not replace the
  // stored reference — otherwise every camera nudge clears all caches and blanks
  // every playback billboard for a frame (the blink).

  it('preserves the bbox reference when set to an equal-valued object', () => {
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
    const storedRef = usePlaybackStore.getState().bbox;
    // Fresh literal, identical values (mirrors computeAndSetBbox on moveEnd):
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
    expect(usePlaybackStore.getState().bbox).toBe(storedRef);
  });

  it('updates the bbox reference when any single edge changes', () => {
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
    const storedRef = usePlaybackStore.getState().bbox;
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 59 });
    expect(usePlaybackStore.getState().bbox).not.toBe(storedRef);
    expect(usePlaybackStore.getState().bbox).toEqual({
      minLat: 24, maxLat: 28, minLon: 54, maxLon: 59,
    });
  });

  it('does not notify subscribers when set to an equal-valued bbox', () => {
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
    let notifications = 0;
    const unsub = usePlaybackStore.subscribe(() => { notifications += 1; });
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
    unsub();
    expect(notifications).toBe(0);
  });

  it('treats null → null as a no-op (no subscriber notification)', () => {
    usePlaybackStore.getState().setBbox(null);
    let notifications = 0;
    const unsub = usePlaybackStore.subscribe(() => { notifications += 1; });
    usePlaybackStore.getState().setBbox(null);
    unsub();
    expect(notifications).toBe(0);
  });

  it('notifies subscribers exactly once when the bbox genuinely changes', () => {
    usePlaybackStore.getState().setBbox({ minLat: 0, maxLat: 10, minLon: 0, maxLon: 10 });
    let notifications = 0;
    const unsub = usePlaybackStore.subscribe(() => { notifications += 1; });
    usePlaybackStore.getState().setBbox({ minLat: 0, maxLat: 10, minLon: 0, maxLon: 20 });
    unsub();
    expect(notifications).toBe(1);
  });
});
