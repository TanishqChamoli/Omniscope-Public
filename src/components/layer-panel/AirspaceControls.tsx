import { OctagonAlert } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useAirspaceStore, type AirspaceLoadingState } from '@/store/useAirspaceStore';
import { AIRSPACE_COLORS, type AirspaceCategory } from '@/lib/airspace/types';
import { CategoryChips, type CategoryChip } from './CategoryChips';
import { LayerControlShell, LayerRowShell } from './shared';

const AIRSPACE_TOOLTIP =
  'Restricted, prohibited, danger, and special-use airspace volumes from OpenAIP — rendered as ground-draped translucent polygons colored by category. Static dataset cached locally for 24 h; renders identically in live and playback. Empty when the proxy has no OPENAIP_API_KEY configured.';

/**
 * Category sub-filter chips for the airspace layer — label + legend colour per
 * {@link AirspaceCategory}. Toggling a chip filters which polygons render (the
 * filter is applied before the render cap). Prohibited / Restricted / Danger /
 * Military are ON by default; Controlled / Other are OFF.
 */
const AIRSPACE_CATEGORY_CHIPS: ReadonlyArray<CategoryChip<AirspaceCategory>> = [
  { key: 'prohibited', label: 'Prohibited', color: AIRSPACE_COLORS.prohibited },
  { key: 'restricted', label: 'Restricted', color: AIRSPACE_COLORS.restricted },
  { key: 'danger', label: 'Danger', color: AIRSPACE_COLORS.danger },
  { key: 'military', label: 'Military', color: AIRSPACE_COLORS.military },
  { key: 'control', label: 'Controlled', color: AIRSPACE_COLORS.control },
  { key: 'other', label: 'Other', color: AIRSPACE_COLORS.other },
];

/**
 * Inputs the airspace status line renders from. Kept store-independent (plain
 * props, no hooks) so every branch is deterministically renderable under SSR
 * for testing.
 *
 * @property loadingState - Fetch lifecycle of the airspace dataset.
 * @property total - Size of the whole dataset (`airspaces.length`) — the GLOBAL
 *   count, always surfaced once loaded so the user knows data exists even when
 *   nothing is currently drawn.
 * @property visibleCount - Polygons currently rendered (post viewport-cull + cap).
 * @property zoomedOut - True when the view is too far out to draw anything.
 * @property lastError - Last fetch error message, or null.
 * @property fetchedAt - Epoch ms of the proxy's last successful fetch, or null
 *   (distinguishes "empty list" from "no API key").
 */
export interface AirspaceStatusViewProps {
  loadingState: AirspaceLoadingState;
  total: number;
  visibleCount: number;
  zoomedOut: boolean;
  lastError: string | null;
  fetchedAt: number | null;
}

/**
 * Pure presentational status line for the Restricted Airspace layer.
 *
 * Once the dataset is loaded it ALWAYS surfaces the global total — including
 * when zoomed out (nothing drawn) or when no airspace falls in the current
 * viewport — so the count never disappears just because no geometry is painted.
 * Uses the unified "{n} in view · {total} total" phrasing across every
 * loaded-with-data branch.
 */
export function AirspaceStatusView({
  loadingState,
  total,
  visibleCount,
  zoomedOut,
  lastError,
  fetchedAt,
}: AirspaceStatusViewProps) {
  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading airspaces
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading airspaces…</span>;
  }

  if (loadingState !== 'loaded') return null;

  if (total === 0) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-yellow-500/70" />
        No airspaces — proxy returned an empty list
        {fetchedAt == null ? ' (no API key)' : ''}
      </span>
    );
  }

  // Loaded with data — ALWAYS show the global total. The full set is never built
  // at once: zoomed out draws nothing (hint to zoom in), zoomed in draws the
  // in-view subset (capped). Either way the total tells the user data exists.
  if (zoomedOut) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-sky-500/70" />
        <span className="tabular-nums">
          0 in view · {total.toLocaleString()} total — zoom in to see
        </span>
      </span>
    );
  }

  if (visibleCount === 0) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-yellow-500/70" />
        <span className="tabular-nums">
          0 in view · {total.toLocaleString()} total
        </span>
      </span>
    );
  }

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{visibleCount.toLocaleString()} in view</span>
      <span aria-hidden="true">·</span>
      <span>{total.toLocaleString()} total</span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: AIRSPACE_COLORS.prohibited }}
          aria-hidden="true"
        />
        prohibited
      </span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: AIRSPACE_COLORS.restricted }}
          aria-hidden="true"
        />
        restricted
      </span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: AIRSPACE_COLORS.danger }}
          aria-hidden="true"
        />
        danger
      </span>
      <span aria-hidden="true">·</span>
      <span>cached 24 h</span>
    </span>
  );
}

/** Status line: airspace count + cached note, error, loading, or empty-key hint. */
function AirspaceStatus() {
  const loadingState = useAirspaceStore((s) => s.loadingState);
  const total = useAirspaceStore((s) => s.airspaces.length);
  const visibleCount = useAirspaceStore((s) => s.visibleCount);
  const zoomedOut = useAirspaceStore((s) => s.zoomedOut);
  const lastError = useAirspaceStore((s) => s.lastError);
  const fetchedAt = useAirspaceStore((s) => s.fetchedAt);

  return (
    <AirspaceStatusView
      loadingState={loadingState}
      total={total}
      visibleCount={visibleCount}
      zoomedOut={zoomedOut}
      lastError={lastError}
      fetchedAt={fetchedAt}
    />
  );
}

/** "Restricted Airspace" layer row: master toggle, status, opacity slider. */
export function AirspaceControls() {
  const airspaceEnabled = useAirspaceStore((s) => s.airspaceEnabled);
  const setAirspaceEnabled = useAirspaceStore((s) => s.setAirspaceEnabled);
  const opacity = useAirspaceStore((s) => s.opacity);
  const setOpacity = useAirspaceStore((s) => s.setOpacity);
  const enabledCategories = useAirspaceStore((s) => s.enabledCategories);
  const setCategoryEnabled = useAirspaceStore((s) => s.setCategoryEnabled);
  const isLoading = useAirspaceStore((s) => s.loadingState === 'loading');
  const visibleCount = useAirspaceStore((s) => s.visibleCount);

  return (
    <LayerRowShell
      label="Restricted Airspace"
      icon={OctagonAlert}
      enabled={airspaceEnabled}
      onToggle={setAirspaceEnabled}
      loading={isLoading}
      accentColor="var(--accent-orange)"
      tooltip={AIRSPACE_TOOLTIP}
      badges={
        <>
          <span className="rounded-sm border border-orange-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-orange-400">
            Static
          </span>
          {airspaceEnabled && visibleCount > 0 && (
            <span
              className="rounded-sm bg-orange-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-orange-400"
              title="Polygons rendered (viewport-culled)"
            >
              {visibleCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={airspaceEnabled ? <AirspaceStatus /> : null}
    >
      {airspaceEnabled && (
        <LayerControlShell className="space-y-2.5">
          <div className="space-y-1.5">
            <span className="font-mono text-xs text-[--text-muted]">Categories</span>
            <CategoryChips
              categories={AIRSPACE_CATEGORY_CHIPS}
              enabled={enabledCategories}
              onToggle={setCategoryEnabled}
              ariaLabel="Airspace category filters"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-orange-400">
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
              aria-label="Restricted Airspace opacity"
            />
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
