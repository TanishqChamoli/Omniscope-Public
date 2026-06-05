import { Factory } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { usePowerPlantsStore } from '@/store/usePowerPlantsStore';
import { FUEL_ORDER, fuelColor, fuelLabel } from '@/lib/power-plants/types';
import { LayerControlShell, LayerRowShell } from './shared';

const POWER_PLANTS_TOOLTIP =
  'Power plants from the WRI Global Power Plant Database — ~34,000 facilities worldwide, plotted as ' +
  'discs coloured by primary fuel (coal, gas, hydro, nuclear, solar, wind, …). Click a marker to inspect ' +
  'its fuel, capacity, owner and commissioning year. A static dataset fetched once and cached for 30 ' +
  'days; renders in both live and playback. For performance only the highest-capacity plants are drawn ' +
  'at global zoom; the rest appear as you zoom in.';

/** Fuel-color legend: a swatch + label for every fuel category. */
function FuelLegend() {
  return (
    <div className="mt-1">
      <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
        Fuel
      </span>
      <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1">
        {FUEL_ORDER.map((fuel) => (
          <span
            key={fuel}
            className="flex items-center gap-1.5 font-mono text-[10px] text-[--text-muted]"
          >
            <span
              className="inline-block h-2 w-2 shrink-0 rounded-full"
              style={{ background: fuelColor(fuel) }}
              aria-hidden="true"
            />
            {fuelLabel(fuel)}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Status line: plant count + cached note, or loading / error indicator. */
function PowerPlantsStatus() {
  const loadingState = usePowerPlantsStore((s) => s.loadingState);
  const count = usePowerPlantsStore((s) => s.plants.length);
  const lastError = usePowerPlantsStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading power plants
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading power plants…</span>;
  }

  if (loadingState !== 'loaded' || count === 0) return null;

  return (
    <span className="font-mono text-xs tabular-nums text-[--text-muted]">
      {count.toLocaleString()} plants · cached 30d
    </span>
  );
}

/** "Power Plants" layer row: master toggle, status, opacity slider + fuel legend. */
export function PowerPlantsControls() {
  const enabled = usePowerPlantsStore((s) => s.powerPlantsEnabled);
  const setEnabled = usePowerPlantsStore((s) => s.setPowerPlantsEnabled);
  const opacity = usePowerPlantsStore((s) => s.opacity);
  const setOpacity = usePowerPlantsStore((s) => s.setOpacity);
  const isLoading = usePowerPlantsStore((s) => s.loadingState === 'loading');

  return (
    <LayerRowShell
      label="Power Plants"
      icon={Factory}
      enabled={enabled}
      onToggle={setEnabled}
      loading={isLoading}
      tooltip={POWER_PLANTS_TOOLTIP}
      badges={
        <span className="rounded-sm border border-[--accent-amber]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-amber]">
          Static
        </span>
      }
      status={enabled ? <PowerPlantsStatus /> : null}
    >
      {enabled && (
        <LayerControlShell className="space-y-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-[--accent-amber]">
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
              aria-label="Power Plants opacity"
            />
          </div>
          <FuelLegend />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
