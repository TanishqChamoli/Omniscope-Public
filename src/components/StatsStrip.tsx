/**
 * StatsStrip — live entity-count HUD strip rendered below the top bar.
 *
 * Shows counts for every enabled data layer that currently has entities.
 * For layers with active filters (flights, ships, satellites) both the
 * post-filter VISIBLE count and the raw TOTAL are shown:
 *   "✈ 247 / 1,247"  (visible bright, total muted)
 * When visible === total (no filter is reducing the set) only one number is
 * shown to avoid clutter.
 *
 * Numbers animate smoothly via Framer Motion's `animate()` with direct DOM
 * mutation so no React re-render fires per-frame.
 *
 * Hidden during playback mode (data is historical; strip is a live-signal).
 */
import { Fragment, useEffect, useRef } from 'react';
import { animate } from 'framer-motion';
import { Activity, Flame, Mountain, Plane, Satellite, Ship } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAppStore } from '@/store/useAppStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { useQuakesStore } from '@/store/useQuakesStore';
import { useWildfiresStore } from '@/store/useWildfiresStore';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useVisibleCountsStore } from '@/store/useVisibleCountsStore';

// ─── Animated number ──────────────────────────────────────────────────────────

/**
 * Renders a number that animates from its previous value to the new `value`
 * using a spring-eased counter. Direct DOM mutation avoids React re-renders
 * on every animation frame — the count only "touches" React when the prop
 * itself changes (store polling interval: 5–30 s).
 */
function AnimatedNumber({ value, className }: { value: number; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const prev = useRef(value);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = prev.current;
    prev.current = value;
    if (from === value) {
      el.textContent = value.toLocaleString();
      return;
    }
    const controls = animate(from, value, {
      duration: 0.7,
      ease: 'easeOut',
      onUpdate: (v) => {
        if (ref.current) ref.current.textContent = Math.round(v).toLocaleString();
      },
    });
    return () => controls.stop();
  }, [value]);

  return (
    <span ref={ref} className={className}>
      {value.toLocaleString()}
    </span>
  );
}

// ─── Single stat chip ─────────────────────────────────────────────────────────

interface StatItem {
  key: string;
  /** Human-readable entity name — surfaced as a screen-reader label so the
   *  chip is not distinguished by icon color/shape alone (WCAG 1.4.1). */
  label: string;
  icon: LucideIcon;
  /** Post-filter count — animated, rendered prominently. */
  visible: number;
  /** Raw store total — shown muted after a "/" only when visible < total. */
  total: number;
  /** Tailwind color utility, e.g. "text-[--accent-amber]" */
  colorClass: string;
}

interface StatChipProps extends Omit<StatItem, 'key'> {
  /**
   * When provided the chip renders as a focusable button and runs this on
   * click — turning the read-only count into a navigation affordance (I2).
   */
  onClick?: () => void;
}

/**
 * A single entity-count chip: layer icon + animated post-filter count (+ muted
 * total when filtered). Exported for headless render tests — the stateful
 * `StatsStrip` wrapper only wires store values into these props.
 *
 * With an `onClick` it becomes a keyboard- and pointer-accessible button;
 * without one it stays a plain, non-interactive chip (the headless tests render
 * it this way).
 */
export function StatChip({ icon: Icon, label, visible, total, colorClass, onClick }: StatChipProps) {
  const isFiltered = visible !== total;
  const countSummary = isFiltered
    ? `${visible.toLocaleString()} shown · ${total.toLocaleString()} total`
    : `${visible.toLocaleString()} total`;

  const body = (
    <>
      <Icon size={11} aria-hidden="true" />
      <span className="sr-only">{label}:</span>
      <AnimatedNumber
        value={visible}
        className="font-mono text-[11px] tabular-nums leading-none"
      />
      {isFiltered && (
        <span
          className="font-mono text-[11px] tabular-nums leading-none opacity-40"
          aria-hidden="true"
        >
          {`/ ${total.toLocaleString()}`}
        </span>
      )}
    </>
  );

  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-label={`Open ${label} layer (${countSummary})`}
        title={`Click to open ${label} layer`}
        className={cn(
          'pointer-events-auto flex items-center gap-1 rounded-sm px-1 py-0.5 transition-colors',
          'hover:bg-[--border-subtle]/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-cyan]/70',
          colorClass,
        )}
      >
        {body}
      </button>
    );
  }

  return (
    <div
      className={cn('flex items-center gap-1', colorClass)}
      title={isFiltered ? countSummary : undefined}
    >
      {body}
    </div>
  );
}

// ─── StatsStrip ───────────────────────────────────────────────────────────────

/**
 * Top HUD strip. Mounts between the header and PlaybackBanner in HudShell.
 * Each stat chip shows a layer icon + animated post-filter count, with a muted
 * total when a filter is reducing the visible set.
 * Only renders when at least one chip is visible.
 */
export function StatsStrip() {
  const mode = usePlaybackStore((s) => s.mode);

  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);

  const flightsEnabled    = useFlightsStore((s) => s.flightsEnabled);
  const flightTotal       = useFlightsStore((s) => s.aircraft.size);
  const visibleFlights    = useVisibleCountsStore((s) => s.visibleFlights);

  const satellitesEnabled = useSatellitesStore((s) => s.satellitesEnabled);
  const satelliteTotal    = useSatellitesStore((s) => s.positionCount);
  const visibleSatellites = useVisibleCountsStore((s) => s.visibleSatellites);

  const shipsEnabled      = useShipsStore((s) => s.shipsEnabled);
  const shipTotal         = useShipsStore((s) => s.ships.size);
  const visibleShips      = useVisibleCountsStore((s) => s.visibleShips);

  const quakesEnabled     = useQuakesStore((s) => s.quakesEnabled);
  const quakeCount        = useQuakesStore((s) => s.quakes.length);

  const wildfiresEnabled  = useWildfiresStore((s) => s.wildfiresEnabled);
  const wildfireCount     = useWildfiresStore((s) => s.wildfires.length);

  const volcanoesEnabled  = useVolcanoesStore((s) => s.volcanoesEnabled);
  const volcanoCount      = useVolcanoesStore((s) => s.volcanoes.length);

  if (mode !== 'live') return null;

  const chips: StatItem[] = (
    [
      flightsEnabled && flightTotal > 0 && {
        key: 'flights',
        label: 'Flights',
        icon: Plane,
        visible: visibleFlights,
        total: flightTotal,
        colorClass: 'text-[--accent-amber]',
      },
      satellitesEnabled && satelliteTotal > 0 && {
        key: 'satellites',
        label: 'Satellites',
        icon: Satellite,
        visible: visibleSatellites,
        total: satelliteTotal,
        colorClass: 'text-[--accent-purple]',
      },
      shipsEnabled && shipTotal > 0 && {
        key: 'ships',
        label: 'Ships',
        icon: Ship,
        visible: visibleShips,
        total: shipTotal,
        colorClass: 'text-[--accent-cyan]',
      },
      quakesEnabled && quakeCount > 0 && {
        key: 'quakes',
        label: 'Earthquakes',
        icon: Activity,
        visible: quakeCount,
        total: quakeCount,
        colorClass: 'text-[--accent-red]',
      },
      wildfiresEnabled && wildfireCount > 0 && {
        key: 'wildfires',
        label: 'Wildfires',
        icon: Flame,
        visible: wildfireCount,
        total: wildfireCount,
        colorClass: 'text-[--accent-orange]',
      },
      volcanoesEnabled && volcanoCount > 0 && {
        key: 'volcanoes',
        label: 'Volcanoes',
        icon: Mountain,
        visible: volcanoCount,
        total: volcanoCount,
        colorClass: 'text-[--accent-orange]',
      },
    ] as (StatItem | false)[]
  ).filter((x): x is StatItem => Boolean(x));

  if (chips.length === 0) return null;

  // Clicking a chip surfaces the layer panel — a discoverable nav affordance.
  // It only ever opens the panel (never collapses it) so the action is
  // non-destructive (I2).
  const openLayerPanel = () => {
    if (!sidebarOpen) toggleSidebar();
  };

  return (
    // Strip stays pointer-events-none so empty gaps pass clicks through to the
    // globe; each chip re-enables pointer events to act as a nav affordance (I2).
    <div
      aria-label="Live entity counts"
      className="pointer-events-none relative flex h-7 items-center justify-center gap-4 border-b border-[--border-subtle]/40 bg-[--bg-base]/50 px-5 backdrop-blur-sm"
    >
      {chips.map((chip, i) => (
        <Fragment key={chip.key}>
          {i > 0 && (
            <span
              className="font-mono text-[10px] text-[--border-subtle]"
              aria-hidden="true"
            >
              ·
            </span>
          )}
          <StatChip {...chip} onClick={openLayerPanel} />
        </Fragment>
      ))}
    </div>
  );
}
