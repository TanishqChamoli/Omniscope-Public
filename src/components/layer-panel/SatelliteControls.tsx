import { useMemo } from 'react';
import { Satellite } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { NumberStepper } from '@/components/NumberStepper';
import { LayerControlShell, LayerInfoTooltip, LayerRowShell } from './shared';
import { CategoryChips, type CategoryChip } from './CategoryChips';
import {
  classifySatellite,
  ALL_SATELLITE_TYPES,
  CATEGORY_LABEL,
  CATEGORY_COLOR,
  type SatelliteType,
} from '@/lib/satellites/category';

/**
 * Type sub-filter chips for the satellite layer — label + legend colour per
 * {@link SatelliteType}, derived from the shared CATEGORY_LABEL / CATEGORY_COLOR
 * maps so the chips, live globe, and playback stay colour-synced. Toggling a
 * chip filters which points render (applied before the viewport/LOD cap). All
 * categories are ON by default except Debris/R-B (declutter).
 */
const SATELLITE_CATEGORY_CHIPS: ReadonlyArray<CategoryChip<SatelliteType>> =
  ALL_SATELLITE_TYPES.map((key) => ({
    key,
    label: CATEGORY_LABEL[key],
    color: CATEGORY_COLOR[key],
  }));

function SatellitesStatus() {
  const positionCount    = useSatellitesStore((s) => s.positionCount);
  const isLoadingTles    = useSatellitesStore((s) => s.isLoadingTles);
  const loadError        = useSatellitesStore((s) => s.loadError);
  const lastPropagatedAt = useSatellitesStore((s) => s.lastPropagatedAt);

  if (loadError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={loadError} />
        {loadError}
      </span>
    );
  }

  if (isLoadingTles) {
    return (
      <span className="font-mono text-xs text-[--text-muted]">
        Loading TLEs...
      </span>
    );
  }

  if (!lastPropagatedAt) return null;

  return (
    <span className="font-mono text-xs tabular-nums text-[--text-muted]">
      {positionCount.toLocaleString()} satellites · propagating @ 1Hz
    </span>
  );
}

/** Full "Satellites" layer row including point-size stepper, labels, type filter, and legend. */
export function SatelliteControls() {
  const satellitesEnabled    = useSatellitesStore((s) => s.satellitesEnabled);
  const setSatellitesEnabled = useSatellitesStore((s) => s.setSatellitesEnabled);
  const satellitesLoading    = useSatellitesStore((s) => s.isLoadingTles);
  const satellitePointSize   = useSatellitesStore((s) => s.pointSize);
  const setSatellitePointSize = useSatellitesStore((s) => s.setPointSize);
  const satelliteLabelsEnabled = useSatellitesStore((s) => s.satelliteLabelsEnabled);
  const setSatelliteLabelsEnabled = useSatellitesStore((s) => s.setSatelliteLabelsEnabled);

  const categoryFilters   = useSatellitesStore((s) => s.categoryFilters);
  const setCategoryFilter = useSatellitesStore((s) => s.setCategoryFilter);

  const positionCount = useSatellitesStore((s) => s.positionCount);

  // Compute per-category counts once per TLE reload (memoized on tleRecords reference)
  const tleRecords = useSatellitesStore((s) => s.tleRecords);
  const categoryCounts = useMemo(() => {
    const counts = Object.fromEntries(
      ALL_SATELLITE_TYPES.map((t) => [t, 0]),
    ) as Record<SatelliteType, number>;
    for (const rec of tleRecords) {
      counts[classifySatellite(rec.OBJECT_NAME, rec.NORAD_CAT_ID)]++;
    }
    return counts;
  }, [tleRecords]);

  // Enabled-set for CategoryChips (Set form of the categoryFilters Record).
  const enabledSet = useMemo(
    () => new Set(ALL_SATELLITE_TYPES.filter((t) => categoryFilters[t])),
    [categoryFilters],
  );

  // Filtered totals so the summary line reflects exactly which categories are on.
  const { shownCount, classifiedTotal } = useMemo(() => {
    let shownCount = 0;
    let classifiedTotal = 0;
    for (const t of ALL_SATELLITE_TYPES) {
      classifiedTotal += categoryCounts[t];
      if (categoryFilters[t]) shownCount += categoryCounts[t];
    }
    return { shownCount, classifiedTotal };
  }, [categoryCounts, categoryFilters]);

  return (
    <LayerRowShell
      label="Satellites"
      icon={Satellite}
      enabled={satellitesEnabled}
      onToggle={setSatellitesEnabled}
      toggleDisabled={satellitesLoading}
      accentColor="var(--accent-purple)"
      loading={satellitesLoading}
      badges={
        <>
          {satellitesEnabled && positionCount > 0 && (
            <span className="rounded-sm bg-[--accent-purple]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-purple]">
              {positionCount.toLocaleString()}
            </span>
          )}
          <span className="rounded-sm border border-purple-400/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-purple-400">
            SGP4
          </span>
          <LayerInfoTooltip
            label="Satellites"
            tooltip="Active satellites from CelesTrak, propagated in real-time via SGP4."
          />
        </>
      }
      status={satellitesEnabled ? <SatellitesStatus /> : null}
    >
      {satellitesEnabled && (
        <LayerControlShell className="flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-[--text-muted]">Size</span>
            <NumberStepper
              value={satellitePointSize}
              onChange={setSatellitePointSize}
              min={1}
              max={12}
              step={1}
              ariaLabel="Satellite size"
              decrementLabel="Decrease satellite size"
              incrementLabel="Increase satellite size"
              renderValue={(size) => (
                <span
                  className="block rounded-full bg-[--accent-amber]"
                  style={{ width: `${4 + size}px`, height: `${4 + size}px` }}
                />
              )}
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Labels</span>
            <Switch
              checked={satelliteLabelsEnabled}
              onCheckedChange={setSatelliteLabelsEnabled}
            />
          </div>

          {/* ── Type filter & legend ──────────────────────────────────────── */}
          <div className="mt-0.5 space-y-1.5 border-t border-[--border-subtle]/60 pt-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Types
              </span>
              {classifiedTotal > 0 && (
                <span className="font-mono text-[10px] tabular-nums text-[--text-muted]">
                  {shownCount.toLocaleString()} / {classifiedTotal.toLocaleString()} shown
                </span>
              )}
            </div>
            <CategoryChips
              categories={SATELLITE_CATEGORY_CHIPS}
              enabled={enabledSet}
              onToggle={setCategoryFilter}
              ariaLabel="Satellite type filters"
            />
          </div>

        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
