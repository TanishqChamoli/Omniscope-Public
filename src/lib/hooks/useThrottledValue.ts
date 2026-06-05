import { useEffect, useRef, useState } from 'react';
import { createValueThrottle, type ValueThrottle } from '@/lib/throttle';

/**
 * Returns a throttled version of `value` that updates at most once every
 * `intervalMs`, always settling on the latest value (trailing edge).
 *
 * Use this — NOT {@link useDebouncedValue} — when the source value changes
 * continuously (e.g. an animation/playback clock that ticks every frame). A
 * debounce only fires after the value stops changing, so it stays frozen for
 * the entire duration of continuous updates; a throttle samples the value at a
 * steady cadence so downstream `useMemo`/`useEffect` consumers stay live while
 * still being shielded from per-frame thrash.
 *
 * @param value      - The rapidly-changing source value.
 * @param intervalMs - Minimum milliseconds between throttled updates.
 * @returns The throttled value (sampled at ≤ `1000 / intervalMs` Hz, plus a
 *          trailing update so the final value is always reflected).
 */
export function useThrottledValue<T>(value: T, intervalMs: number): T {
  const [throttled, setThrottled] = useState(value);

  // Recreate the throttle if the interval changes; cancel pending flush on unmount.
  const throttleRef = useRef<ValueThrottle<T> | null>(null);
  useEffect(() => {
    const handle = createValueThrottle<T>(intervalMs, setThrottled);
    throttleRef.current = handle;
    return () => {
      handle.cancel();
      throttleRef.current = null;
    };
  }, [intervalMs]);

  // Feed every new source value through the active throttle. `push` is O(1) and
  // allocation-free, so running this effect per frame is cheap; the expensive
  // re-render only happens when the throttle actually emits.
  useEffect(() => {
    throttleRef.current?.push(value);
  }, [value]);

  return throttled;
}
