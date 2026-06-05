// @vitest-environment node
/**
 * Unit tests for the pure value throttle (src/lib/throttle.ts).
 *
 * Uses vitest fake timers (which also mock Date.now) so the leading/trailing
 * timing behaviour is fully deterministic.
 *
 * The headline test is `emits repeatedly during continuous change` — it pins
 * the exact bug this primitive was created to fix: a debounce stays frozen
 * while a value updates every frame (the Area Scan playback membership bug),
 * whereas this throttle samples at a steady cadence and never drops the final
 * value.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createValueThrottle } from './throttle';

describe('createValueThrottle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits the first value synchronously (leading edge)', () => {
    const emitted: number[] = [];
    const t = createValueThrottle<number>(200, (v) => emitted.push(v));

    t.push(1);

    expect(emitted).toEqual([1]);
  });

  it('coalesces pushes within the interval into a single trailing emit', () => {
    const emitted: number[] = [];
    const t = createValueThrottle<number>(200, (v) => emitted.push(v));

    t.push(1); // leading → [1]
    vi.advanceTimersByTime(50);
    t.push(2); // within window → schedules trailing flush at t=200
    vi.advanceTimersByTime(50);
    t.push(3); // within window → pending = 3
    vi.advanceTimersByTime(50);
    t.push(4); // within window → pending = 4

    // Before the interval elapses, only the leading emit has happened.
    expect(emitted).toEqual([1]);

    // Advance past the 200ms boundary → trailing flush of the latest value.
    vi.advanceTimersByTime(100);
    expect(emitted).toEqual([1, 4]);
  });

  it('emits repeatedly during continuous change (throttle, not debounce)', () => {
    // Simulate a 60fps clock incrementing every ~16ms for ~1 second.
    const emitted: number[] = [];
    const t = createValueThrottle<number>(200, (v) => emitted.push(v));

    const FRAME_MS = 16;
    const FRAMES = 63; // ~1008ms of continuous updates
    for (let i = 0; i < FRAMES; i++) {
      t.push(i);
      vi.advanceTimersByTime(FRAME_MS);
    }

    // A DEBOUNCE would have emitted exactly once here (only the leading value,
    // frozen for the whole burst). The throttle must emit several times.
    expect(emitted.length).toBeGreaterThanOrEqual(5);
    // Leading edge captured the very first value.
    expect(emitted[0]).toBe(0);
    // Emits are spaced by at least the interval — every value is distinct and
    // strictly increasing (no duplicate/no-op emits).
    for (let i = 1; i < emitted.length; i++) {
      expect(emitted[i]!).toBeGreaterThan(emitted[i - 1]!);
    }

    // Flush the trailing edge after updates stop → final value is reflected.
    vi.advanceTimersByTime(200);
    expect(emitted[emitted.length - 1]).toBe(FRAMES - 1);
  });

  it('always flushes the final value after pushes stop (trailing edge)', () => {
    const emitted: number[] = [];
    const t = createValueThrottle<number>(200, (v) => emitted.push(v));

    t.push(10); // leading → [10]
    vi.advanceTimersByTime(20);
    t.push(20); // schedules trailing flush
    vi.advanceTimersByTime(20);
    t.push(30); // pending = 30, then updates stop

    vi.advanceTimersByTime(500); // well past the interval
    expect(emitted).toEqual([10, 30]);
  });

  it('treats a push after a quiet gap as a fresh leading edge', () => {
    const emitted: number[] = [];
    const t = createValueThrottle<number>(200, (v) => emitted.push(v));

    t.push(1); // leading → [1] at t=0
    vi.advanceTimersByTime(300); // quiet period longer than the interval
    t.push(2); // elapsed ≥ interval → immediate leading emit

    expect(emitted).toEqual([1, 2]);
  });

  it('cancel() prevents a pending trailing emit', () => {
    const emitted: number[] = [];
    const t = createValueThrottle<number>(200, (v) => emitted.push(v));

    t.push(1); // leading → [1]
    vi.advanceTimersByTime(50);
    t.push(2); // schedules trailing flush
    t.cancel(); // cancel before it fires

    vi.advanceTimersByTime(500);
    expect(emitted).toEqual([1]);
  });

  it('coalesces to the most recent value across multiple interval windows', () => {
    const emitted: number[] = [];
    const t = createValueThrottle<number>(100, (v) => emitted.push(v));

    // Window 1
    t.push(1); // leading → [1] at t=0
    vi.advanceTimersByTime(40);
    t.push(2);
    vi.advanceTimersByTime(60); // t=100 → flush 2 → [1,2]
    // Window 2
    t.push(3);
    vi.advanceTimersByTime(40);
    t.push(4);
    vi.advanceTimersByTime(60); // t=200 → flush 4 → [1,2,4]

    expect(emitted).toEqual([1, 2, 4]);
  });
});
