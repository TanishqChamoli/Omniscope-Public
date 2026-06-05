import { Orbit } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useAuroraStore } from '@/store/useAuroraStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { LayerControlShell, LayerRowShell } from './shared';

const AURORA_TOOLTIP =
  'NOAA SWPC OVATION aurora nowcast — the modeled auroral oval for the next ~30 minutes. Each grid cell is a point colored by aurora probability (green → amber → red); very-low-probability cells are filtered out. Polls every ~30 minutes in live mode only.';

/** Status line: aurora probability point count + last-update / error indicator. */
function AuroraStatus() {
  const count = useAuroraStore((s) => s.points.length);
  const lastFetchAt = useAuroraStore((s) => s.lastFetchAt);
  const lastError = useAuroraStore((s) => s.lastError);

  if (lastError && !lastFetchAt) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        {lastError.length > 40 ? 'Error fetching aurora' : lastError}
      </span>
    );
  }

  if (!lastFetchAt) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400/70" />
        Fetching nowcast…
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
      {lastError && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500/70"
          title="Last poll had an error — last-good oval retained"
        />
      )}
      <span className="tabular-nums text-emerald-300">{count.toLocaleString()}</span> active cells
    </span>
  );
}

/** "Aurora Oval" layer row with master toggle, live nowcast status, and opacity slider. */
export function AuroraControls() {
  const auroraEnabled = useAuroraStore((s) => s.auroraEnabled);
  const setAuroraEnabled = useAuroraStore((s) => s.setAuroraEnabled);
  const opacity = useAuroraStore((s) => s.opacity);
  const setOpacity = useAuroraStore((s) => s.setOpacity);
  const isLoading = useAuroraStore((s) => s.isLoading);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  return (
    <LayerRowShell
      label="Aurora Oval"
      icon={Orbit}
      enabled={auroraEnabled}
      onToggle={setAuroraEnabled}
      loading={isLoading}
      loadingClassName="text-emerald-400"
      accentColor="var(--accent-green)"
      tooltip={AURORA_TOOLTIP}
      badges={
        <span className="rounded-sm border border-emerald-400/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-emerald-300">
          LIVE
        </span>
      }
      status={
        auroraEnabled
          ? isPlayback
            ? (
                <span className="font-mono text-xs text-[--accent-amber]/70">
                  Hidden in playback — live mode only
                </span>
              )
            : <AuroraStatus />
          : null
      }
    >
      {auroraEnabled && (
        <LayerControlShell className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
            <span className="font-mono text-xs tabular-nums text-emerald-300">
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
            aria-label="Aurora Oval opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
