import { TowerControl } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useAirportsStore, type AirportsLoadingState } from '@/store/useAirportsStore';
import {
  AIRPORT_CATEGORY_ORDER,
  AIRPORT_CATEGORY_COLORS,
  AIRPORT_CATEGORY_LABELS,
  type AirportCategory,
} from '@/lib/airports/types';
import { CategoryChips, type CategoryChip } from './CategoryChips';
import { LayerControlShell, LayerRowShell } from './shared';

const AIRPORTS_TOOLTIP =
  'Airports & airfields from OurAirports — ~80,000 places aircraft take off and land worldwide, from major ' +
  'international hubs down to small airstrips, heliports and seaplane bases, plotted as category-coloured ring ' +
  'markers. Click a marker to inspect its ICAO/IATA codes, type, elevation and location. A static public-domain ' +
  'dataset fetched once and cached for 30 days; renders in both live and playback. Use the category chips to ' +
  'tame the ~80k count — Large + Medium airports are on by default. For performance only the most prominent ' +
  'airfields are drawn at global zoom; the rest appear as you zoom in.';

/** The airport accent (sky-blue) used for the row + opacity affordances. */
const AIRPORT_ACCENT = '#38bdf8';

/**
 * Category sub-filter chips for the airports layer — label + legend colour per
 * {@link AirportCategory}. Toggling a chip filters which markers render (the
 * filter is applied before the LOD/viewport cap). Large + Medium are ON by
 * default; Small / Heliport / Seaplane are OFF to tame the ~80k long tail.
 */
const AIRPORT_CATEGORY_CHIPS: ReadonlyArray<CategoryChip<AirportCategory>> =
  AIRPORT_CATEGORY_ORDER.map((key) => ({
    key,
    label: AIRPORT_CATEGORY_LABELS[key],
    color: AIRPORT_CATEGORY_COLORS[key],
  }));

/**
 * Inputs the airports status line renders from. Kept store-independent (plain
 * props, no hooks) so every branch is deterministically renderable for testing.
 *
 * @property loadingState - Fetch lifecycle of the airports dataset.
 * @property total - Size of the whole loaded dataset (`airports.length`) — the
 *   GLOBAL count, surfaced once loaded so the user knows data exists even when
 *   the category filter / LOD cap means little is currently drawn.
 * @property visibleCount - Markers currently rendered (post category-filter +
 *   viewport-cull + cap).
 * @property lastError - Last fetch error message, or null.
 */
export interface AirportsStatusViewProps {
  loadingState: AirportsLoadingState;
  total: number;
  visibleCount: number;
  lastError: string | null;
}

/**
 * Pure presentational status line for the Airports layer. Once loaded it always
 * surfaces the global total alongside the in-view count, using the unified
 * "{n} in view · {total} total" phrasing.
 */
export function AirportsStatusView({
  loadingState,
  total,
  visibleCount,
  lastError,
}: AirportsStatusViewProps) {
  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading airports
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading airfields…</span>;
  }

  if (loadingState !== 'loaded' || total === 0) return null;

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{visibleCount.toLocaleString()} in view</span>
      <span aria-hidden="true">·</span>
      <span>{total.toLocaleString()} total</span>
      <span aria-hidden="true">·</span>
      <span>cached 30d</span>
    </span>
  );
}

/** Connected status line for the Airports layer. */
function AirportsStatus() {
  const loadingState = useAirportsStore((s) => s.loadingState);
  const total = useAirportsStore((s) => s.airports.length);
  const visibleCount = useAirportsStore((s) => s.visibleCount);
  const lastError = useAirportsStore((s) => s.lastError);

  return (
    <AirportsStatusView
      loadingState={loadingState}
      total={total}
      visibleCount={visibleCount}
      lastError={lastError}
    />
  );
}

/** "Airports / Airfields" layer row: master toggle, category chips, status, opacity slider. */
export function AirportsControls() {
  const airportsEnabled = useAirportsStore((s) => s.airportsEnabled);
  const setAirportsEnabled = useAirportsStore((s) => s.setAirportsEnabled);
  const opacity = useAirportsStore((s) => s.opacity);
  const setOpacity = useAirportsStore((s) => s.setOpacity);
  const enabledCategories = useAirportsStore((s) => s.enabledCategories);
  const setCategoryEnabled = useAirportsStore((s) => s.setCategoryEnabled);
  const isLoading = useAirportsStore((s) => s.loadingState === 'loading');
  const visibleCount = useAirportsStore((s) => s.visibleCount);

  return (
    <LayerRowShell
      label="Airports / Airfields"
      icon={TowerControl}
      enabled={airportsEnabled}
      onToggle={setAirportsEnabled}
      loading={isLoading}
      accentColor={AIRPORT_ACCENT}
      tooltip={AIRPORTS_TOOLTIP}
      badges={
        <>
          <span className="rounded-sm border border-sky-400/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-sky-400">
            Static
          </span>
          {airportsEnabled && visibleCount > 0 && (
            <span
              className="rounded-sm bg-sky-400/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-sky-400"
              title="Markers rendered (viewport-culled)"
            >
              {visibleCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={airportsEnabled ? <AirportsStatus /> : null}
    >
      {airportsEnabled && (
        <LayerControlShell className="space-y-2.5">
          <div className="space-y-1.5">
            <span className="font-mono text-xs text-[--text-muted]">Categories</span>
            <CategoryChips
              categories={AIRPORT_CATEGORY_CHIPS}
              enabled={enabledCategories}
              onToggle={setCategoryEnabled}
              ariaLabel="Airport category filters"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-sky-400">
                {Math.round(opacity * 100)}%
              </span>
            </div>
            <Slider
              min={0}
              max={1}
              step={0.05}
              value={[opacity]}
              onValueChange={([v]) => {
                if (v !== undefined) setOpacity(v);
              }}
              aria-label="Airports opacity"
            />
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
