/**
 * Pure, framework-agnostic value throttle.
 *
 * Unlike a *debounce* — which waits for a quiet period and therefore NEVER
 * fires while a value changes continuously — a *throttle* publishes the latest
 * value at most once per `intervalMs` AND always flushes the final value on a
 * trailing edge. This makes it the correct primitive for sampling a value that
 * updates every animation frame (e.g. the playback clock) at a fixed, sane
 * cadence without dropping the last update.
 *
 * The implementation has no React / DOM / Cesium dependencies and relies only
 * on the ambient `Date.now` and `setTimeout`, so it is trivially unit-testable
 * with fake timers and reusable from any context.
 */

/**
 * A live throttle handle returned by {@link createValueThrottle}.
 */
export interface ValueThrottle<T> {
  /**
   * Feed a new source value through the throttle.
   *
   * Behaviour:
   * - **Leading edge**: the very first `push` (and any `push` made at least
   *   `intervalMs` after the previous emit) is published synchronously.
   * - **Coalescing**: pushes that arrive within the current interval window
   *   only update the pending value; they do not emit.
   * - **Trailing edge**: a pending value is always published when the interval
   *   elapses, so the final value of a rapid burst is never dropped.
   */
  push: (value: T) => void;
  /**
   * Cancel any scheduled trailing emit and clear pending state.
   * Does NOT emit. Call this on teardown (e.g. React effect cleanup).
   */
  cancel: () => void;
}

/**
 * Create a leading + trailing value throttle.
 *
 * @param intervalMs - Minimum milliseconds between two emits. Values pushed
 *                     more frequently are coalesced to the most recent one.
 *                     Must be a positive, finite number.
 * @param emit       - Sink invoked with the throttled value. Called on the
 *                     leading edge and on each trailing flush.
 * @returns A {@link ValueThrottle} handle with `push` and `cancel`.
 *
 * @example
 * const t = createValueThrottle<number>(200, (v) => console.log(v));
 * t.push(1); // emits 1 immediately (leading edge)
 * t.push(2); // within 200ms → coalesced, schedules trailing flush
 * t.push(3); // pending becomes 3
 * // ...200ms after the leading emit → emits 3 (trailing edge)
 */
export function createValueThrottle<T>(
  intervalMs: number,
  emit: (value: T) => void,
): ValueThrottle<T> {
  // `-Infinity` guarantees the first push satisfies the leading-edge condition
  // regardless of the clock's epoch (incl. fake-timer clocks that start at 0).
  let lastEmitMs = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: T;
  let hasPending = false;

  const fire = (value: T): void => {
    lastEmitMs = Date.now();
    hasPending = false;
    emit(value);
  };

  return {
    push(value: T): void {
      pending = value;
      hasPending = true;

      const elapsed = Date.now() - lastEmitMs;
      if (elapsed >= intervalMs) {
        // Leading edge — enough time has passed, publish immediately.
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        fire(value);
        return;
      }

      // Inside the interval window — ensure a single trailing flush is queued.
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          if (hasPending) fire(pending);
        }, intervalMs - elapsed);
      }
    },

    cancel(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      hasPending = false;
    },
  };
}
