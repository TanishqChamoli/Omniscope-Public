import { useEffect, useState } from 'react';
import { Activity } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useQuakesStore } from '@/store/useQuakesStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { formatTimeAgo, LayerControlShell, LayerRowShell } from './shared';

function QuakesStatus() {
  const quakes = useQuakesStore((s) => s.quakes);
  const lastFetchAt = useQuakesStore((s) => s.lastFetchAt);
  const lastError = useQuakesStore((s) => s.lastError);
  const windowMode = useQuakesStore((s) => s.windowMode);
  const minMagnitude = useQuakesStore((s) => s.minMagnitude);
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    const id = setInterval(() => forceUpdate((n) => n + 1), 5_000);
    return () => clearInterval(id);
  }, []);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error fetching quakes
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const visibleCount = quakes.filter((q) => q.magnitude >= minMagnitude).length;
  const windowLabel = windowMode === 'hour' ? 'last 1h' : 'last 24h';
  const ago = formatTimeAgo(Math.floor(lastFetchAt / 1000));

  return (
    <span className="font-mono text-xs tabular-nums text-[--text-muted]">
      {visibleCount} quakes · {windowLabel} · {ago}
    </span>
  );
}

/** Full "Earthquakes" layer row including window picker and magnitude slider. */
export function QuakeControls() {
  const quakesEnabled = useQuakesStore((s) => s.quakesEnabled);
  const setQuakesEnabled = useQuakesStore((s) => s.setQuakesEnabled);
  const quakesLoading = useQuakesStore((s) => s.isLoading);
  const windowMode = useQuakesStore((s) => s.windowMode);
  const setWindowMode = useQuakesStore((s) => s.setWindowMode);
  const minMagnitude = useQuakesStore((s) => s.minMagnitude);
  const setMinMagnitude = useQuakesStore((s) => s.setMinMagnitude);
  const quakesCount = useQuakesStore((s) => s.quakes.length);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  return (
    <LayerRowShell
      label="Earthquakes"
      icon={Activity}
      enabled={quakesEnabled}
      onToggle={setQuakesEnabled}
      loading={quakesLoading}
      accentColor="var(--accent-red)"
      tooltip="Recent seismic events from USGS."
      badges={
        <>
          {!isPlayback && (
            <span className="rounded-sm border border-red-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-red-400">
              Live
            </span>
          )}
          {quakesEnabled && quakesCount > 0 && (
            <span className="rounded-sm bg-[--accent-red]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-red]">
              {quakesCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={!isPlayback ? <QuakesStatus /> : null}
    >
      {quakesEnabled && (
        <LayerControlShell className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-[--text-muted]">Window</span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setWindowMode('hour')}
                className={`rounded-md border px-2.5 py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  windowMode === 'hour'
                    ? 'border-[--accent-cyan]/60 bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]'
                }`}
              >
                1H
              </button>
              <button
                onClick={() => setWindowMode('day')}
                className={`rounded-md border px-2.5 py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  windowMode === 'day'
                    ? 'border-[--accent-cyan]/60 bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]'
                }`}
              >
                24H
              </button>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="cursor-default font-mono text-xs text-[--text-muted]">Min M</span>
              </TooltipTrigger>
              <TooltipContent>Minimum earthquake magnitude to display. M2.5+ felt by many; M5+ causes damage.</TooltipContent>
            </Tooltip>
            <input
              type="range"
              min={0}
              max={7}
              step={0.5}
              value={minMagnitude}
              onChange={(e) => setMinMagnitude(parseFloat(e.target.value))}
              className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-[--border-subtle] accent-[--accent-cyan]"
            />
            <span className="w-6 text-right font-mono text-xs text-[--text-muted]">
              {minMagnitude.toFixed(1)}
            </span>
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
