/**
 * Shared building blocks used across all layer-panel sub-components:
 *   - LayerInfoTooltip / LayerRow  (common row chrome)
 *   - PresetStepper               (discrete-value +/- stepper)
 *   - CollapsibleSection          (animated collapsible section header)
 *   - formatTimeAgo / formatIntervalShort  (status string helpers)
 */
import { type ReactNode, useCallback, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ChevronDown, HelpCircle, Loader2, Minus, Plus } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

// ─── Panel layout constants ───────────────────────────────────────────────────

/**
 * Max-height for the floating layer-panel sidebar container.
 *
 * The panel is anchored at `top-16` (64px) and must leave clearance for the
 * bottom PlaybackHUD transport bar, so its scrollable list never collides with
 * either chrome element. Centralised here as the single source of truth instead
 * of an inline magic value in `HudShell`, so the offset only needs updating in
 * one place if the top bar / banner heights change (R4).
 *
 * The right-side `InspectorShell` and `AreaScanPanel` define their own offsets
 * in their respective modules; they can import this constant to fully unify the
 * panel heights once those files are touched.
 */
export const PANEL_MAX_HEIGHT_CLASS = 'max-h-[calc(100vh-200px)]';

// ─── Section collapse persistence ─────────────────────────────────────────────

/**
 * localStorage key under which every collapsible region's collapsed state is
 * persisted as a single `Record<id, boolean>` map. This is the canonical store
 * for *all* layer-panel collapse state — the top-level sections (terrain, data,
 * infrastructure, intelligence) AND the Events layer card's settings body — so
 * there is exactly one source of truth and one storage key (no per-component
 * duplicate state that could drift, see P4).
 */
export const COLLAPSED_KEY = 'omniscope-layer-sections-collapsed';

/** Reads the persisted collapsed-state map; returns `{}` on miss or parse error. */
export function loadCollapsedState(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    if (raw) return JSON.parse(raw) as Record<string, boolean>;
  } catch { /* ignore */ }
  return {};
}

/** Persists the collapsed-state map. Silently no-ops if storage is unavailable. */
export function saveCollapsedState(state: Record<string, boolean>): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(state));
  } catch { /* ignore */ }
}

/**
 * Pure reducer that flips the collapsed flag for a single region `id`, returning
 * a new map (never mutates the input). An unset id is treated as expanded
 * (`false`), so the first toggle collapses it. The result is purely a function
 * of the previous state and the id — it is never derived from active-layer
 * counts or enabled flags, which is what prevents a collapsed region from
 * auto-reopening when unrelated state changes.
 */
export function toggleCollapsed(
  state: Record<string, boolean>,
  id: string,
): Record<string, boolean> {
  return { ...state, [id]: !state[id] };
}

/**
 * Builds the LayerPanel's initial collapsed-state map: every section starts
 * **collapsed** so a first-time user (no persisted prefs) sees a clean panel,
 * then any `persisted` choices are layered on top so an explicit expand/collapse
 * survives reloads (persistence wins over the default).
 *
 * This only changes the *default* for sections the user has never toggled
 * (previously absent ⇒ expanded; now absent ⇒ collapsed). The persistence model
 * is otherwise unchanged: `toggleCollapsed` still flips a single key and
 * `saveCollapsedState` still writes the whole map, so once a section is toggled
 * its explicit `true`/`false` value is preserved across loads.
 *
 * @param sectionIds - all section ids to default-collapse (see LAYER_SECTIONS)
 * @param persisted  - previously saved map; defaults to {@link loadCollapsedState}
 */
export function initialCollapsedState(
  sectionIds: readonly string[],
  persisted: Record<string, boolean> = loadCollapsedState(),
): Record<string, boolean> {
  const seeded: Record<string, boolean> = {};
  for (const id of sectionIds) seeded[id] = true;
  return { ...seeded, ...persisted };
}

// ─── Section count formatter ──────────────────────────────────────────────────

/**
 * Formats a section's active/total count in the same phrasing as the top-level
 * panel summary: "<active> of <total> active" (e.g. "2 of 4 active").
 */
export function formatSectionCount(active: number, total: number): string {
  return `${active} of ${total} active`;
}

// ─── Status formatters ────────────────────────────────────────────────────────

export function formatTimeAgo(unixSeconds: number): string {
  const diffSec = Math.floor(Date.now() / 1000) - unixSeconds;
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  return `${Math.floor(diffSec / 3600)}h ago`;
}

export function formatIntervalShort(ms: number): string {
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  if (rem === 0) return `${min}m`;
  return `${min}m ${rem}s`;
}

// ─── LayerInfoTooltip ─────────────────────────────────────────────────────────

export function LayerInfoTooltip({ label, tooltip }: { label: string; tooltip: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={`About ${label}`}
          className="flex h-6 w-6 items-center justify-center rounded-full border border-transparent text-[--text-muted] opacity-60 transition-colors hover:border-[--accent-amber] hover:text-[--accent-amber] hover:opacity-100 focus-visible:outline-none focus-visible:border-[--accent-amber]"
        >
          <HelpCircle size={12} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

// ─── LayerControlShell ────────────────────────────────────────────────────────

/**
 * Shared bordered "inset card" that frames a layer's expanded sub-controls
 * (opacity sliders, sub-toggles, filters, source pickers, formatting options).
 *
 * Extracted so EVERY layer's expanded controls render inside the SAME framed
 * container. Previously each control component hand-rolled its own ad-hoc
 * spacing (`mt-2.5 space-y-2`) or bare `border-t` separators, so Terrain's rows
 * looked boxed while the data layers looked unframed — the inconsistency the
 * user reported. Routing all expanded controls through this one component
 * guarantees a uniform look and is reused by the recursive tree renderer, which
 * is what permanently prevents the inconsistency from creeping back in.
 *
 * @param className Extra classes applied to the inner layout (e.g. `space-y-2`,
 *   `flex flex-col gap-2`), merged after the shell's frame + padding so callers
 *   keep their original control spacing.
 */
export function LayerControlShell({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'mt-2.5 rounded-md border border-[--border-subtle] bg-[--bg-base]/40 px-2.5 py-2.5',
        className,
      )}
    >
      {children}
    </div>
  );
}

// ─── LayerRowShell ──────────────────────────────────────────────────────────

export interface LayerRowShellProps {
  /** Layer display name; also drives the default toggle aria-label. */
  label: string;
  /** Whether the layer is on. Drives the active left-accent + label/icon color. */
  enabled: boolean;
  /** Locked layers are always-on: shown with an "Enabled" pill instead of a Switch. */
  locked?: boolean;
  /** Shows a spinner before the toggle. */
  loading?: boolean;
  /** Tailwind color class for the loading spinner (default amber accent). */
  loadingClassName?: string;
  /** Disables the toggle (e.g. while a provider loads). Independent of `loading`. */
  toggleDisabled?: boolean;
  /** Toggle handler. Omitted for `locked` rows. */
  onToggle?: (enabled: boolean) => void;
  /** Override the toggle's aria-label (defaults to `Toggle ${label} layer`). */
  toggleAriaLabel?: string;
  /** Optional info tooltip rendered as a (?) button after the badges. */
  tooltip?: string;
  /**
   * Optional lucide-react icon at the leading edge of the label. Rendered at
   * 14px and tinted with `accentColor` when active, muted when inactive — so
   * every row (Terrain, Flights, data layers …) shares the same icon+label
   * header geometry.
   */
  icon?: LucideIcon;
  /** Standard amber entity-count badge (only shown when enabled and > 0). */
  count?: number;
  /** Persistent amber "QUOTA" badge warning about Ion API usage. */
  quota?: boolean;
  /** Extra badges (LIVE / source / custom count chips) rendered after the label. */
  badges?: ReactNode;
  /** Status / sublabel line rendered beneath the header row (left column). */
  status?: ReactNode;
  /**
   * CSS color for the active left-accent bar, leading icon, and toggle-on
   * flash. Defaults to the amber accent; per-layer rows pass their own
   * (e.g. `var(--accent-cyan)` for Ships, `var(--accent-purple)` for Satellites).
   */
  accentColor?: string;
  /** Set false to skip the amber toggle-on pulse (default true). */
  flash?: boolean;
  /**
   * Expanded sub-controls. The CALLER gates visibility (typically on `enabled`)
   * and wraps them in {@link LayerControlShell}, so this slot renders verbatim
   * below the header.
   */
  children?: ReactNode;
}

/**
 * Canonical chrome for a single layer row: the bordered "card" wrapper (left
 * accent bar + consistent indent), the icon+label+badges header, the status
 * line, and the right-aligned toggle/loading spinner.
 *
 * This is the SINGLE source of truth for a row's outer structure. Both the
 * declarative {@link LayerRow} (Terrain, Lighting, Imagery …) and every bespoke
 * control component (Flights, Ships, Earthquakes, GPS Jamming …) render through
 * it, so all rows share identical border / padding / spacing / header layout
 * and font sizing. Previously each bespoke control hand-rolled its own wrapper
 * (`px-4` with no accent, `text-sm` label, no icon) which made the panel look
 * inconsistent and cramped next to Terrain — routing everything through this
 * shell is what permanently removes that drift.
 */
export function LayerRowShell({
  label,
  enabled,
  locked,
  loading,
  loadingClassName,
  toggleDisabled,
  onToggle,
  toggleAriaLabel,
  tooltip,
  icon: Icon,
  count,
  quota,
  badges,
  status,
  accentColor = 'var(--accent-amber)',
  flash = true,
  children,
}: LayerRowShellProps) {
  // Locked layers are always on; treat them as active for visual styling.
  const isActive = enabled || !!locked;
  const prefersReducedMotion = useReducedMotion();
  const [flashing, setFlashing] = useState(false);

  const handleToggle = useCallback(
    (newEnabled: boolean) => {
      if (newEnabled && flash && !prefersReducedMotion) {
        setFlashing(true);
      }
      onToggle?.(newEnabled);
    },
    [onToggle, prefersReducedMotion, flash],
  );

  return (
    <div
      className={cn(
        'relative overflow-hidden rounded-md transition-colors',
        // Full box border so EVERY row reads as a self-contained card (the fix
        // for "rows have no border"). The 2-px left edge carries the per-layer
        // accent colour when active; when inactive it stays the subtle border
        // colour so the card is evenly framed. Rows are separated by the
        // parent container's `space-y-2` gap, so no per-row divider is needed.
        'border border-[--border-subtle] border-l-2',
        'py-3 pl-3 pr-3',
      )}
      style={isActive ? { borderLeftColor: accentColor } : undefined}
    >
      {/* Brief accent pulse on toggle-on; skipped when prefers-reduced-motion */}
      <AnimatePresence>
        {flashing && (
          <motion.div
            key="layer-flash"
            className="pointer-events-none absolute inset-0"
            initial={{ opacity: 0.22 }}
            animate={{ opacity: 0 }}
            transition={{ duration: 0.38, ease: 'easeOut' }}
            style={{ backgroundColor: accentColor }}
            onAnimationComplete={() => setFlashing(false)}
          />
        )}
      </AnimatePresence>
      <div className="flex items-center justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            {/* Leading icon — accent when active, muted when inactive */}
            {Icon && (
              <Icon
                size={14}
                aria-hidden="true"
                className="shrink-0 transition-colors"
                style={{ color: isActive ? accentColor : 'var(--text-muted)' }}
              />
            )}
            <span
              className={cn(
                'font-mono text-xs font-medium uppercase tracking-wider transition-colors',
                isActive ? 'text-[--text-primary]' : 'text-[--text-muted]',
              )}
            >
              {label}
            </span>
            {/* Entity count badge — only when layer is enabled and count > 0 */}
            {enabled && count !== undefined && count > 0 && (
              <span
                className="rounded-sm bg-[--accent-amber]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-amber]"
                style={{ boxShadow: 'var(--shadow-glow-amber)' }}
              >
                {count.toLocaleString()}
              </span>
            )}
            {quota && (
              <span
                className="rounded-sm border border-[--accent-amber]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-amber]"
                title="Consumes Cesium Ion API quota"
              >
                Quota
              </span>
            )}
            {badges}
            {tooltip && <LayerInfoTooltip label={label} tooltip={tooltip} />}
          </div>
          {status}
        </div>
        <div className="flex items-center gap-2">
          {loading && (
            <Loader2 size={14} className={cn('animate-spin', loadingClassName ?? 'text-[--accent-amber]')} />
          )}
          {locked ? (
            <span className="font-mono text-xs uppercase tracking-widest text-[--accent-cyan]/60">
              Enabled
            </span>
          ) : (
            <Switch
              checked={enabled}
              onCheckedChange={handleToggle}
              disabled={toggleDisabled}
              aria-label={toggleAriaLabel ?? `Toggle ${label} layer`}
            />
          )}
        </div>
      </div>
      {children}
    </div>
  );
}

// ─── LayerRow ─────────────────────────────────────────────────────────────────

export interface LayerRowProps {
  label: string;
  sublabel?: string;
  enabled: boolean;
  locked?: boolean;
  loading?: boolean;
  onToggle?: (enabled: boolean) => void;
  tooltip?: string;
  /** Renders a persistent amber "QUOTA" badge to warn about Ion API usage */
  quota?: boolean;
  /**
   * Optional lucide-react icon displayed at the leading edge of the row label.
   * Rendered at 14px; colored with the amber accent when the layer is active,
   * muted when inactive. Supplied via `LAYER_DEFS[n].icon` in Wave 2.
   */
  icon?: LucideIcon;
  /**
   * When provided and > 0, shows a live entity-count badge next to the label
   * (only visible when the layer is enabled). Wave 2 wires the real counts from
   * each store; pass `undefined` to hide the badge entirely.
   */
  count?: number;
  /** Optional content rendered below the toggle (e.g. opacity slider) */
  children?: ReactNode;
}

export function LayerRow({ label, sublabel, enabled, locked, loading, onToggle, tooltip, quota, icon, count, children }: LayerRowProps) {
  // Locked layers are always on; treat them as active for the children gate.
  const isActive = enabled || !!locked;
  return (
    <LayerRowShell
      label={label}
      enabled={enabled}
      locked={locked}
      loading={loading}
      toggleDisabled={loading}
      onToggle={onToggle}
      tooltip={tooltip}
      icon={icon}
      count={count}
      quota={quota}
      status={sublabel ? <span className="font-mono text-xs text-[--text-muted]">{sublabel}</span> : null}
    >
      {/* Expanded sub-controls share the same framed shell as every other layer.
          Only shown while the row is active so an inactive layer never leaves an
          empty box (its children — e.g. an opacity slider — gate on enabled). */}
      {isActive && children ? <LayerControlShell>{children}</LayerControlShell> : null}
    </LayerRowShell>
  );
}

// ─── PresetStepper ────────────────────────────────────────────────────────────

export const TRAIL_LENGTH_PRESETS = [10, 30, 60, 120, 300] as const; // seconds
export const TRAIL_MIN_SPEED_PRESETS = [1, 25, 50, 100, 200] as const; // knots

/** Trail length label: "10s" / "30s" / "60s" / "2min" / "5min". */
export function formatTrailLength(sec: number): string {
  return sec <= 60 ? `${sec}s` : `${sec / 60}min`;
}

/** Min-speed label: "1 kt" / "25 kts" / "200 kts". */
export function formatTrailSpeed(kts: number): string {
  return `${kts} ${kts === 1 ? 'kt' : 'kts'}`;
}

/** Index of the preset equal to — or, defensively, closest to — `value`. */
export function nearestPresetIndex(presets: readonly number[], value: number): number {
  let bestIdx = 0;
  let bestDelta = Infinity;
  for (let i = 0; i < presets.length; i++) {
    const delta = Math.abs(presets[i]! - value);
    if (delta < bestDelta) {
      bestDelta = delta;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export interface PresetStepperProps {
  value: number;
  presets: readonly number[];
  onChange: (value: number) => void;
  format: (value: number) => string;
  ariaLabel: string;
  decrementLabel: string;
  incrementLabel: string;
}

/**
 * −/+ stepper that cycles through a fixed list of preset values (no free-form
 * entry). Styled to match {@link NumberStepper} / {@link PollIntervalStepper}.
 * Keyboard: focus the group and use Arrow keys.
 */
export function PresetStepper({
  value,
  presets,
  onChange,
  format,
  ariaLabel,
  decrementLabel,
  incrementLabel,
}: PresetStepperProps) {
  const idx = nearestPresetIndex(presets, value);
  const atMin = idx <= 0;
  const atMax = idx >= presets.length - 1;

  const decrement = useCallback(() => {
    if (idx > 0) onChange(presets[idx - 1]!);
  }, [idx, presets, onChange]);

  const increment = useCallback(() => {
    if (idx < presets.length - 1) onChange(presets[idx + 1]!);
  }, [idx, presets, onChange]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        increment();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        decrement();
      }
    },
    [increment, decrement]
  );

  return (
    <div
      className="inline-flex items-center gap-0"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      role="group"
      aria-label={ariaLabel}
    >
      <button
        type="button"
        onClick={decrement}
        disabled={atMin}
        className="flex h-7 w-7 items-center justify-center rounded-l border border-[--border-subtle] bg-[--bg-panel] text-[--text-muted] transition-colors hover:border-[--accent-amber]/60 hover:text-[--accent-amber] disabled:opacity-30 disabled:pointer-events-none"
        aria-label={decrementLabel}
      >
        <Minus size={12} />
      </button>
      <div
        className="flex h-7 min-w-[56px] items-center justify-center border-y border-[--border-subtle] bg-[--bg-panel] px-2 font-mono text-xs tabular-nums text-[--accent-amber]"
        aria-hidden="true"
      >
        {format(value)}
      </div>
      <button
        type="button"
        onClick={increment}
        disabled={atMax}
        className="flex h-7 w-7 items-center justify-center rounded-r border border-[--border-subtle] bg-[--bg-panel] text-[--text-muted] transition-colors hover:border-[--accent-amber]/60 hover:text-[--accent-amber] disabled:opacity-30 disabled:pointer-events-none"
        aria-label={incrementLabel}
      >
        <Plus size={12} />
      </button>
    </div>
  );
}

// ─── CollapsibleSection ───────────────────────────────────────────────────────

export interface CollapsibleSectionProps {
  id: string;
  title: string;
  totalLayers: number;
  activeLayers: number;
  collapsed: boolean;
  onToggle: () => void;
  children: ReactNode;
}

export function CollapsibleSection({
  id,
  title,
  totalLayers,
  activeLayers,
  collapsed,
  onToggle,
  children,
}: CollapsibleSectionProps) {
  // Fully controlled: the parent (LayerPanel) owns the canonical collapsed
  // state and persists it. We render from the `collapsed` prop and report user
  // toggles via `onToggle` — no internal state that could drift from it (P4).
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-controls={`section-${id}`}
        className="flex w-full items-center justify-between border-b border-[--border-subtle] border-l-4 border-l-[--accent-amber]/50 bg-[--bg-panel]/40 pr-4 pl-3 py-2.5 transition-colors hover:bg-[--bg-panel]/70"
      >
        {/* L1 header: larger, semibold, amber-tinted — visually above L2 layer rows */}
        <span className="font-mono text-[13px] font-semibold uppercase tracking-widest text-[--accent-amber]">
          {title}
        </span>
        <div className="flex items-center gap-2">
          {/* Count badge: amber-tinted when ≥1 active, grey/muted when empty */}
          <span
            className={cn(
              'rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums ring-1',
              activeLayers > 0
                ? 'bg-[--accent-amber]/10 text-[--accent-amber] ring-[--accent-amber]/30'
                : 'bg-[--border-subtle]/40 text-[--text-muted]/50 ring-[--border-subtle]/60',
            )}
          >
            {formatSectionCount(activeLayers, totalLayers)}
          </span>
          <motion.span
            animate={{ rotate: collapsed ? -90 : 0 }}
            transition={{ duration: 0.2 }}
            className="text-[--accent-amber]/60"
          >
            <ChevronDown size={14} />
          </motion.span>
        </div>
      </button>
      <AnimatePresence initial={false}>
        {!collapsed && (
          <motion.div
            id={`section-${id}`}
            key={`section-${id}`}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: 'easeInOut' }}
            className="overflow-hidden"
          >
            {/* space-y-2 inserts a clear vertical gap between the bordered layer
                cards; py-2 lifts the first card off the header's bottom border
                and the last card off the section edge; px-2 insets the rounded
                cards from the panel edges so they read as discrete framed cards
                rather than full-bleed strips. */}
            <div className="space-y-2 px-2 py-2">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
