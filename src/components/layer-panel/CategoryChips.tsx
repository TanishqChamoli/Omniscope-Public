import { cn } from '@/lib/utils';

/**
 * One toggleable category in a {@link CategoryChips} row.
 *
 * @property key - Stable identity used in the `enabled` set and reported back by
 *   `onToggle`. Generic over `K` so callers can key on a string-literal union
 *   (e.g. an `AirspaceCategory`) and keep full type-safety.
 * @property label - Human label shown on the chip.
 * @property color - Optional swatch / accent colour (any CSS colour). When set,
 *   an active chip tints its border, text, and a leading dot with it; the dot is
 *   always rendered so the chip doubles as a colour legend.
 */
export interface CategoryChip<K extends string = string> {
  key: K;
  label: string;
  color?: string;
}

/**
 * Props for {@link CategoryChips}. Fully controlled + presentation-only: it owns
 * no state, reading the on/off status from `enabled` and reporting toggles via
 * `onToggle`, so the same component can drive any layer's category sub-filter
 * (airspace today; satellites / ships / events later).
 *
 * @property categories - The chips to render, in display order.
 * @property enabled - Set of currently-enabled keys (a chip is "on" when present).
 * @property onToggle - Called with the toggled key and its NEXT enabled state.
 * @property ariaLabel - Accessible label for the chip group (default "Category filters").
 * @property className - Extra classes merged onto the flex container.
 */
export interface CategoryChipsProps<K extends string = string> {
  categories: ReadonlyArray<CategoryChip<K>>;
  enabled: ReadonlySet<K>;
  onToggle: (key: K, next: boolean) => void;
  ariaLabel?: string;
  className?: string;
}

/**
 * A shared, reusable row of small toggle chips for enabling/disabling
 * categories — a sub-control for any layer that classifies its entities into
 * buckets and wants a compact, keyboard-accessible filter.
 *
 * Styling matches the unified layer-panel idiom (mono, uppercase, muted when
 * off; the per-chip accent colour when on) so it drops cleanly inside a
 * {@link LayerControlShell}. Each chip is a native `<button>` with
 * `aria-pressed`, so it is focusable and toggles with Enter/Space out of the box.
 *
 * @example
 * <CategoryChips
 *   categories={[{ key: 'prohibited', label: 'Prohibited', color: '#ef4444' }]}
 *   enabled={enabledSet}
 *   onToggle={(key, next) => store.setCategoryEnabled(key, next)}
 *   ariaLabel="Airspace category filters"
 * />
 */
export function CategoryChips<K extends string = string>({
  categories,
  enabled,
  onToggle,
  ariaLabel = 'Category filters',
  className,
}: CategoryChipsProps<K>) {
  return (
    <div role="group" aria-label={ariaLabel} className={cn('flex flex-wrap gap-1.5', className)}>
      {categories.map(({ key, label, color }) => {
        const on = enabled.has(key);
        return (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            aria-label={`${on ? 'Hide' : 'Show'} ${label}`}
            onClick={() => onToggle(key, !on)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
              'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-amber]',
              on
                ? 'border-current'
                : 'border-[--border-subtle] text-[--text-muted] opacity-60 hover:opacity-100 hover:text-[--text-primary]',
            )}
            style={
              on
                ? {
                    color: color ?? 'var(--text-primary)',
                    backgroundColor: color
                      ? `color-mix(in srgb, ${color} 16%, transparent)`
                      : 'color-mix(in srgb, var(--text-primary) 12%, transparent)',
                  }
                : undefined
            }
          >
            {color !== undefined && (
              <span
                className="inline-block h-1.5 w-1.5 flex-shrink-0 rounded-full"
                style={{ backgroundColor: on ? color : 'currentColor' }}
                aria-hidden="true"
              />
            )}
            {label}
          </button>
        );
      })}
    </div>
  );
}
