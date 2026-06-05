import { useState, useEffect } from 'react';

/**
 * Returns a debounced version of `value` that only updates after `delayMs`
 * of inactivity. Useful for avoiding rapid re-renders or effect re-runs
 * when a value changes frequently (e.g., stepper adjustments).
 *
 * @param value - The rapidly-changing source value
 * @param delayMs - Milliseconds to wait after the last change before updating
 * @returns The debounced value (lags behind `value` by up to `delayMs`)
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(id);
  }, [value, delayMs]);

  return debounced;
}
