import { Grid3x3 } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useHeatmapStore, HEATMAP_SOURCES, type HeatmapSource } from '@/store/useHeatmapStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { cn } from '@/lib/utils';
import { LayerControlShell, LayerRowShell } from './shared';

const HEATMAP_TOOLTIP =
  'Aggregate traffic-density heatmap of the CURRENT live entities. Ship and/or aircraft positions are binned into a lat/lon grid (cell size scales with zoom) and each occupied cell is shaded on a blue→cyan→amber→red ramp by its log-normalized count — revealing shipping lanes and flight corridors that individual markers obscure. An overlay: it composes on top of the marker layers without hiding them. Live mode only.';

/** How many live entities currently feed the grid, for the selected source. */
function useSourceCount(source: HeatmapSource): number {
  const ships = useShipsStore((s) => s.ships.size);
  const aircraft = useFlightsStore((s) => s.aircraft.size);
  if (source === 'ships') return ships;
  if (source === 'flights') return aircraft;
  return ships + aircraft;
}

/** Segmented control selecting which live entities the density grid aggregates. */
function HeatmapSourceToggle() {
  const source = useHeatmapStore((s) => s.source);
  const setSource = useHeatmapStore((s) => s.setSource);

  return (
    <div
      role="group"
      aria-label="Heatmap data source"
      className="inline-flex w-fit overflow-hidden rounded border border-[--border-subtle]"
    >
      {HEATMAP_SOURCES.map((opt, i) => (
        <button
          key={opt.value}
          type="button"
          aria-pressed={source === opt.value}
          onClick={() => setSource(opt.value)}
          className={cn(
            'px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
            i > 0 && 'border-l border-[--border-subtle]',
            source === opt.value
              ? 'bg-[--accent-amber]/20 text-[--accent-amber]'
              : 'text-[--text-muted] hover:text-[--text-primary]',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** "Traffic Heatmap" layer row: master toggle, source selector, and opacity slider. */
export function HeatmapControls() {
  const heatmapEnabled = useHeatmapStore((s) => s.heatmapEnabled);
  const setHeatmapEnabled = useHeatmapStore((s) => s.setHeatmapEnabled);
  const opacity = useHeatmapStore((s) => s.opacity);
  const setOpacity = useHeatmapStore((s) => s.setOpacity);
  const source = useHeatmapStore((s) => s.source);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');
  const entityCount = useSourceCount(source);

  return (
    <LayerRowShell
      label="Traffic Heatmap"
      icon={Grid3x3}
      enabled={heatmapEnabled}
      onToggle={setHeatmapEnabled}
      accentColor="var(--accent-cyan)"
      tooltip={HEATMAP_TOOLTIP}
      badges={
        <>
          <span className="rounded-sm border border-cyan-400/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-cyan-300">
            LIVE
          </span>
          {heatmapEnabled && !isPlayback && entityCount > 0 && (
            <span className="rounded-sm bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-cyan-300">
              {entityCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={
        heatmapEnabled ? (
          isPlayback ? (
            <span className="font-mono text-xs text-[--accent-amber]/70">
              Hidden in playback — live mode only
            </span>
          ) : (
            <span className="font-mono text-xs tabular-nums text-[--text-muted]">
              {entityCount > 0
                ? `Aggregating ${entityCount.toLocaleString()} live ${entityCount === 1 ? 'entity' : 'entities'}`
                : 'Enable Ships and/or Flights to populate the grid'}
            </span>
          )
        ) : null
      }
    >
      {heatmapEnabled && (
        <LayerControlShell className="space-y-2.5">
          <div className="space-y-1.5">
            <span className="font-mono text-xs text-[--text-muted]">Source</span>
            <HeatmapSourceToggle />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-cyan-300">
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
              aria-label="Traffic Heatmap opacity"
            />
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
