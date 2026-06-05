import { useCallback, type ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';

export interface NumberStepperProps {
  /** Current value. */
  value: number;
  /** Called with the next value when the user steps up or down (already clamped). */
  onChange: (value: number) => void;
  /** Minimum allowed value (inclusive). */
  min: number;
  /** Maximum allowed value (inclusive). */
  max: number;
  /** Amount added/subtracted per step. Defaults to 1. */
  step?: number;
  /**
   * Renders the visual representation shown between the −/+ buttons.
   * The raw number is intentionally NOT displayed by default — callers supply a
   * friendly visual (a preview dot, a bar, words, …) so end-users never see
   * implementation units like pixels.
   */
  renderValue: (value: number) => ReactNode;
  /** Accessible label for the decrement button (e.g. "Decrease satellite size"). */
  decrementLabel?: string;
  /** Accessible label for the increment button (e.g. "Increase satellite size"). */
  incrementLabel?: string;
  /** Accessible label for the whole control group. */
  ariaLabel?: string;
}

/**
 * Generic −/+ stepper for a clamped numeric value.
 *
 * Mechanics (clamping, keyboard stepping, disabled-at-bounds, ARIA) are reusable
 * across layers — point size today, opacity / density tomorrow. The numeric value
 * is never rendered directly; callers pass `renderValue` to draw a friendly visual.
 *
 * Keyboard: focus the group and use Arrow keys (Up/Right increment, Down/Left
 * decrement).
 *
 * @example
 * <NumberStepper
 *   value={size}
 *   onChange={setSize}
 *   min={1}
 *   max={12}
 *   ariaLabel="Satellite size"
 *   incrementLabel="Increase satellite size"
 *   decrementLabel="Decrease satellite size"
 *   renderValue={(v) => <span style={{ width: v, height: v }} className="rounded-full bg-[--accent-amber]" />}
 * />
 */
export function NumberStepper({
  value,
  onChange,
  min,
  max,
  step = 1,
  renderValue,
  decrementLabel = 'Decrease',
  incrementLabel = 'Increase',
  ariaLabel = 'Value',
}: NumberStepperProps) {
  const atMin = value <= min;
  const atMax = value >= max;

  const clamp = useCallback((v: number) => Math.max(min, Math.min(max, v)), [min, max]);

  const handleIncrement = useCallback(() => {
    if (!atMax) onChange(clamp(value + step));
  }, [value, step, atMax, onChange, clamp]);

  const handleDecrement = useCallback(() => {
    if (!atMin) onChange(clamp(value - step));
  }, [value, step, atMin, onChange, clamp]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        handleIncrement();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        handleDecrement();
      }
    },
    [handleIncrement, handleDecrement]
  );

  return (
    <div
      className="inline-flex items-center gap-0"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      role="group"
      aria-label={ariaLabel}
    >
      {/* Decrement button */}
      <button
        type="button"
        onClick={handleDecrement}
        disabled={atMin}
        className="flex h-7 w-7 items-center justify-center rounded-l border border-[--border-subtle] bg-[--bg-panel] text-[--text-muted] transition-colors hover:border-[--accent-amber]/60 hover:text-[--accent-amber] disabled:opacity-30 disabled:pointer-events-none"
        aria-label={decrementLabel}
      >
        <Minus size={12} />
      </button>

      {/* Visual preview — decorative; the buttons carry the accessible labels */}
      <div
        className="flex h-7 w-[44px] items-center justify-center border-y border-[--border-subtle] bg-[--bg-panel]"
        aria-hidden="true"
      >
        {renderValue(value)}
      </div>

      {/* Increment button */}
      <button
        type="button"
        onClick={handleIncrement}
        disabled={atMax}
        className="flex h-7 w-7 items-center justify-center rounded-r border border-[--border-subtle] bg-[--bg-panel] text-[--text-muted] transition-colors hover:border-[--accent-amber]/60 hover:text-[--accent-amber] disabled:opacity-30 disabled:pointer-events-none"
        aria-label={incrementLabel}
      >
        <Plus size={12} />
      </button>
    </div>
  );
}
