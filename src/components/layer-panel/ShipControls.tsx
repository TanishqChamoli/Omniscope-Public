import { useMemo } from 'react';
import { AlertTriangle, Ship } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useShipsStore } from '@/store/useShipsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { LayerOpacitySlider } from '@/components/LayerOpacitySlider';
import { hasAisStreamKey } from '@/lib/ships';
import { LayerControlShell, LayerInfoTooltip, LayerRowShell, PresetStepper } from './shared';
import { CategoryChips, type CategoryChip } from './CategoryChips';
import {
  ALL_SHIP_TYPES,
  SHIP_TYPE_LABEL,
  SHIP_TYPE_COLOR,
  type ShipType,
} from '@/lib/ships/types';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { ktsToKmh, kmhToKts, formatSpeed } from '@/lib/units';

/** Max min-speed slider value in km/h (40 kn × 1.852 = 74.08, rounded up). */
const SHIP_MAX_KMH = 74;

// Trail detail (bucket size) presets in seconds — smaller = finer trail detail.
const SHIP_TRAIL_BUCKET_SEC_PRESETS = [30, 60, 120] as const;

/** Format a bucket-seconds value for the Trail detail stepper. */
function formatBucketSec(sec: number): string {
  return `${sec}s`;
}

/**
 * Vessel-class sub-filter chips for the ship layer — label + legend colour per
 * {@link ShipType}, derived from the shared SHIP_TYPE_LABEL / SHIP_TYPE_COLOR
 * maps so the chips and globe markers stay colour-synced. Toggling a chip
 * filters which vessels render (applied before the cluster / LOD / viewport
 * path). All classes are ON by default.
 */
const SHIP_CATEGORY_CHIPS: ReadonlyArray<CategoryChip<ShipType>> =
  ALL_SHIP_TYPES.map((key) => ({
    key,
    label: SHIP_TYPE_LABEL[key],
    color: SHIP_TYPE_COLOR[key],
  }));

/** Full "Ships" layer row. */
export function ShipControls() {
  const shipsEnabled        = useShipsStore((s) => s.shipsEnabled);
  const setShipsEnabled     = useShipsStore((s) => s.setShipsEnabled);
  const shipsConnectionState = useShipsStore((s) => s.connectionState);
  const shipsCount          = useShipsStore((s) => s.ships.size);
  const ships               = useShipsStore((s) => s.ships);
  const shipTypeFilters     = useShipsStore((s) => s.shipTypeFilters);
  const setShipTypeFilter   = useShipsStore((s) => s.setShipTypeFilter);
  const shipLabelsEnabled   = useShipsStore((s) => s.shipLabelsEnabled);
  const setShipLabelsEnabled = useShipsStore((s) => s.setShipLabelsEnabled);
  const globalShipTrailsEnabled  = useShipsStore((s) => s.globalShipTrailsEnabled);
  const setGlobalShipTrailsEnabled = useShipsStore((s) => s.setGlobalShipTrailsEnabled);
  const shipTrailBucketSec  = useShipsStore((s) => s.shipTrailBucketSec);
  const setShipTrailBucketSec = useShipsStore((s) => s.setShipTrailBucketSec);
  const minSpeedKnots       = useShipsStore((s) => s.minSpeedKnots);
  const setMinSpeedKnots    = useShipsStore((s) => s.setMinSpeedKnots);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');
  const speedUnit = useDisplaySettingsStore((s) => s.speedUnit);

  // Live per-type counts derived from the current ships Map
  const typeCounts = useMemo(() => {
    const counts = Object.fromEntries(
      ALL_SHIP_TYPES.map((t) => [t, 0]),
    ) as Record<ShipType, number>;
    ships.forEach((ship) => {
      counts[ship.shipType]++;
    });
    return counts;
  }, [ships]);

  // Enabled-set for CategoryChips (Set form of the shipTypeFilters Record).
  const enabledSet = useMemo(
    () => new Set(ALL_SHIP_TYPES.filter((t) => shipTypeFilters[t])),
    [shipTypeFilters],
  );

  // Filtered totals so the summary line reflects exactly which classes are on.
  const { shownCount, totalCount } = useMemo(() => {
    let shownCount = 0;
    let totalCount = 0;
    for (const t of ALL_SHIP_TYPES) {
      totalCount += typeCounts[t];
      if (shipTypeFilters[t]) shownCount += typeCounts[t];
    }
    return { shownCount, totalCount };
  }, [typeCounts, shipTypeFilters]);

  return (
    <LayerRowShell
      label="Ships"
      icon={Ship}
      enabled={shipsEnabled}
      onToggle={setShipsEnabled}
      accentColor="var(--accent-cyan)"
      loading={shipsEnabled && shipsConnectionState === 'connecting' && !isPlayback}
      badges={
        <>
          {shipsEnabled && shipsCount > 0 && (
            <span
              className="rounded-sm bg-[--accent-cyan]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-cyan]"
              style={{ boxShadow: 'var(--shadow-glow-cyan)' }}
            >
              {shipsCount.toLocaleString()}
            </span>
          )}
          <LayerInfoTooltip
            label="Ships"
            tooltip="Live vessel positions from AIS Stream WebSocket."
          />
          {!hasAisStreamKey() && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="flex items-center">
                  <AlertTriangle size={12} className="text-[--accent-amber]" />
                </span>
              </TooltipTrigger>
              <TooltipContent>Set VITE_AISSTREAM_API_KEY in .env to enable live ships</TooltipContent>
            </Tooltip>
          )}
        </>
      }
      status={
        <>
          {shipsEnabled && hasAisStreamKey() && !isPlayback && (
            <span className="font-mono text-xs tabular-nums text-[--text-muted]">
              {shipsCount.toLocaleString()} ships · {shipsConnectionState}
            </span>
          )}
          {shipsEnabled && !hasAisStreamKey() && !isPlayback && (
            <span className="font-mono text-xs text-[--accent-amber]">
              No API key configured
            </span>
          )}
        </>
      }
    >
      {shipsEnabled && (
        <LayerControlShell>
          <LayerOpacitySlider layerId="ships" disabled={!shipsEnabled} />
          {/* ── Type filter & legend ─────────────────────────────────────────── */}
          <div className="mt-2 border-t border-[--border-subtle]/60 pt-2">
          <div className="mb-1.5 flex items-center justify-between">
            <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
              Types
            </span>
            {totalCount > 0 && (
              <span className="font-mono text-[10px] tabular-nums text-[--text-muted]">
                {shownCount.toLocaleString()} / {totalCount.toLocaleString()} shown
              </span>
            )}
          </div>
          <CategoryChips
            categories={SHIP_CATEGORY_CHIPS}
            enabled={enabledSet}
            onToggle={setShipTypeFilter}
            ariaLabel="Ship type filters"
          />

          {/* ── Labels toggle ───────────────────────────────────────────── */}
          <div className="mt-2 border-t border-[--border-subtle]/60 pt-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Labels</span>
              <Switch
                checked={shipLabelsEnabled}
                onCheckedChange={setShipLabelsEnabled}
              />
            </div>
          </div>

          {/* ── Global ship trails ──────────────────────────────────────── */}
          <div className="mt-2 border-t border-[--border-subtle]/60 pt-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Global ship trails</span>
              <Switch
                checked={globalShipTrailsEnabled}
                onCheckedChange={setGlobalShipTrailsEnabled}
              />
            </div>
            {globalShipTrailsEnabled && (
              <div className="mt-1.5 flex items-center gap-2">
                <span className="font-mono text-xs text-[--text-muted]">Trail detail</span>
                <PresetStepper
                  value={shipTrailBucketSec}
                  presets={SHIP_TRAIL_BUCKET_SEC_PRESETS}
                  onChange={setShipTrailBucketSec}
                  format={formatBucketSec}
                  ariaLabel="Ship trail bucket size"
                  decrementLabel="Finer ship trail detail"
                  incrementLabel="Coarser ship trail detail"
                />
              </div>
            )}
          </div>

          {/* ── Minimum speed (SOG) filter ──────────────────────────────── */}
          {/* Visible in both live and playback — hides anchored / slow     */}
          {/* vessels (sog ≈ 0). Applies to billboard visibility immediately. */}
          <div className="mt-2 space-y-1.5 border-t border-[--border-subtle]/60 pt-2">
            <div className="flex items-center justify-between">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="cursor-default font-mono text-xs text-[--text-muted]">Min speed</span>
                </TooltipTrigger>
                <TooltipContent>
                  {speedUnit === 'kmh'
                    ? 'Hide vessels slower than this speed (SOG). Set ≥ 2 km/h to filter anchored ships.'
                    : 'Hide vessels slower than this speed (SOG). Set ≥ 1 kn to filter anchored ships.'}
                </TooltipContent>
              </Tooltip>
              <span className="font-mono text-xs tabular-nums text-[--accent-amber]">
                {minSpeedKnots === 0
                  ? `≥ 0 ${speedUnit === 'kmh' ? 'km/h' : 'kn'} (show all)`
                  : `≥ ${formatSpeed(minSpeedKnots, speedUnit)}`}
              </span>
            </div>
            <Slider
              min={0}
              max={speedUnit === 'kmh' ? SHIP_MAX_KMH : 40}
              step={1}
              value={[speedUnit === 'kmh' ? Math.round(ktsToKmh(minSpeedKnots)) : minSpeedKnots]}
              onValueChange={([v]) => {
                if (v !== undefined) {
                  setMinSpeedKnots(speedUnit === 'kmh' ? kmhToKts(v) : v);
                }
              }}
              aria-label="Minimum speed (SOG) filter"
            />
            <div className="flex justify-between font-mono text-[10px] text-[--text-muted]/60">
              {speedUnit === 'kmh' ? (
                <>
                  <span>0 km/h</span>
                  <span>37 km/h</span>
                  <span>74 km/h</span>
                </>
              ) : (
                <>
                  <span>0 kn</span>
                  <span>20 kn</span>
                  <span>40 kn</span>
                </>
              )}
            </div>
          </div>
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
