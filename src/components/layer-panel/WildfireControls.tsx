import { Flame } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  useWildfiresStore,
  filterByConfidence,
  filterByTimeWindow,
  WILDFIRE_WINDOW_MIN_H,
  WILDFIRE_WINDOW_MAX_H,
} from '@/store/useWildfiresStore';
import { hasFirmsApiKey } from '@/lib/wildfires';
import { LayerControlShell, LayerRowShell } from './shared';

/** Human-readable label for the time-window slider value. */
function formatWindowHours(hours: number): string {
  if (hours >= WILDFIRE_WINDOW_MAX_H) return 'All (48h)';
  return `Last ${hours}h`;
}

function WildfiresStatus() {
  const wildfires = useWildfiresStore((s) => s.wildfires);
  const lastFetchAt = useWildfiresStore((s) => s.lastFetchAt);
  const lastError = useWildfiresStore((s) => s.lastError);
  const confidenceFilter = useWildfiresStore((s) => s.confidenceFilter);
  const wildfireWindowHours = useWildfiresStore((s) => s.wildfireWindowHours);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        {lastError.length > 40 ? 'Error fetching fires' : lastError}
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const byConfidence = filterByConfidence(wildfires, confidenceFilter);
  const filtered = filterByTimeWindow(byConfidence, wildfireWindowHours);
  const count = filtered.length.toLocaleString();
  const windowLabel = formatWindowHours(wildfireWindowHours);

  return (
    <span className="font-mono text-xs tabular-nums text-[--text-muted]">
      {count} active fires · {windowLabel}
    </span>
  );
}

/** Full "Wildfires" layer row including confidence filter and time-window slider. */
export function WildfireControls() {
  const wildfiresEnabled = useWildfiresStore((s) => s.wildfiresEnabled);
  const setWildfiresEnabled = useWildfiresStore((s) => s.setWildfiresEnabled);
  const wildfiresLoading = useWildfiresStore((s) => s.isLoading);
  const confidenceFilter = useWildfiresStore((s) => s.confidenceFilter);
  const setConfidenceFilter = useWildfiresStore((s) => s.setConfidenceFilter);
  const wildfireWindowHours = useWildfiresStore((s) => s.wildfireWindowHours);
  const setWildfireWindowHours = useWildfiresStore((s) => s.setWildfireWindowHours);
  const wildfireCount = useWildfiresStore((s) => s.wildfires.length);

  return (
    <LayerRowShell
      label="Wildfires"
      icon={Flame}
      enabled={wildfiresEnabled}
      onToggle={(next) => {
        if (import.meta.env.DEV) {
          console.info('[wildfires] FIRMS key detected:', hasFirmsApiKey() ? 'YES' : 'NO');
        }
        setWildfiresEnabled(next);
      }}
      loading={wildfiresLoading}
      toggleDisabled={!hasFirmsApiKey()}
      accentColor="var(--accent-orange)"
      tooltip={
        hasFirmsApiKey()
          ? 'Active fire/hotspot data from NASA FIRMS (MODIS). Updates hourly.'
          : 'Set VITE_FIRMS_API_KEY to enable. Free at firms.modaps.eosdis.nasa.gov'
      }
      badges={
        <>
          <span className="rounded-sm border border-orange-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-orange-400">
            FIRMS
          </span>
          {wildfiresEnabled && wildfireCount > 0 && (
            <span className="rounded-sm bg-[--accent-orange]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-orange]">
              {wildfireCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={wildfiresEnabled ? <WildfiresStatus /> : null}
    >
      {wildfiresEnabled && hasFirmsApiKey() && (
        <LayerControlShell className="space-y-2.5">
          {/* Confidence filter — caption above a full-width segmented control so
              the three options are equal-width, aligned, and legible (matches the
              time-window control in the same card). */}
          <div className="space-y-1.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="cursor-default font-mono text-xs text-[--text-muted]">Confidence</span>
              </TooltipTrigger>
              <TooltipContent>NASA FIRMS detection confidence. Nominal+ = nominal or high. High = confirmed hotspots only.</TooltipContent>
            </Tooltip>
            <div
              role="group"
              aria-label="Wildfire confidence filter"
              className="flex overflow-hidden rounded border border-[--border-subtle]"
            >
              <button
                type="button"
                onClick={() => setConfidenceFilter('all')}
                aria-pressed={confidenceFilter === 'all'}
                className={`flex-1 py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  confidenceFilter === 'all'
                    ? 'bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'text-[--text-muted] hover:text-[--text-primary]'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setConfidenceFilter('nominal')}
                aria-pressed={confidenceFilter === 'nominal'}
                className={`flex-1 border-l border-[--border-subtle] py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  confidenceFilter === 'nominal'
                    ? 'bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'text-[--text-muted] hover:text-[--text-primary]'
                }`}
              >
                Nominal+
              </button>
              <button
                type="button"
                onClick={() => setConfidenceFilter('high')}
                aria-pressed={confidenceFilter === 'high'}
                className={`flex-1 border-l border-[--border-subtle] py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  confidenceFilter === 'high'
                    ? 'bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'text-[--text-muted] hover:text-[--text-primary]'
                }`}
              >
                High
              </button>
            </div>
          </div>
          {/* Time-window slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="cursor-default font-mono text-xs text-[--text-muted]">Time window</span>
                </TooltipTrigger>
                <TooltipContent>Show only fire detections within this many hours of the most recent scan pass.</TooltipContent>
              </Tooltip>
              <span className="font-mono text-xs tabular-nums text-[--accent-amber]">
                {formatWindowHours(wildfireWindowHours)}
              </span>
            </div>
            <Slider
              min={WILDFIRE_WINDOW_MIN_H}
              max={WILDFIRE_WINDOW_MAX_H}
              step={1}
              value={[wildfireWindowHours]}
              onValueChange={([v]) => {
                if (v !== undefined) setWildfireWindowHours(v);
              }}
              aria-label="Wildfire time window"
            />
            <div className="flex justify-between font-mono text-[10px] text-[--text-muted]/60">
              <span>1h</span>
              <span>24h</span>
              <span>48h</span>
            </div>
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
