import { Rocket } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { isUpcoming } from '@/lib/launches/types';
import { LayerControlShell, LayerRowShell } from './shared';

function LaunchesStatus() {
  const launches = useLaunchesStore((s) => s.launches);
  const lastFetchAt = useLaunchesStore((s) => s.lastFetchAt);
  const lastError = useLaunchesStore((s) => s.lastError);

  if (lastError && launches.length === 0) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        {lastError.length > 40 ? 'Error fetching launches' : lastError}
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const now = Date.now();
  const upcoming = launches.filter((l) => isUpcoming(l.netMs, now)).length;
  return (
    <span className="flex items-center gap-1 font-mono text-xs tabular-nums text-[--text-muted]">
      {lastError && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500/70"
          title="Last refresh had an error — showing cached data"
        />
      )}
      {upcoming.toLocaleString()} upcoming · {launches.length.toLocaleString()} tracked
    </span>
  );
}

/** "Space Launches" layer row with master toggle, live count, and opacity slider. */
export function LaunchControls() {
  const launchesEnabled = useLaunchesStore((s) => s.launchesEnabled);
  const setLaunchesEnabled = useLaunchesStore((s) => s.setLaunchesEnabled);
  const opacity = useLaunchesStore((s) => s.opacity);
  const setOpacity = useLaunchesStore((s) => s.setOpacity);
  const isLoading = useLaunchesStore((s) => s.isLoading);
  const launches = useLaunchesStore((s) => s.launches);

  const totalCount = launches.length;

  return (
    <LayerRowShell
      label="Launches"
      icon={Rocket}
      enabled={launchesEnabled}
      onToggle={setLaunchesEnabled}
      loading={isLoading}
      loadingClassName="text-violet-400"
      accentColor="var(--accent-purple)"
      tooltip="Upcoming and recent orbital launches worldwide, plotted at their launch pads. Markers are coloured by status (green Go, amber TBD, cyan In-Flight, grey Success, red Failure). Click a rocket for mission details and a live T-minus countdown. Data from The Space Devs' Launch Library 2, refreshed every ~15 minutes."
      badges={
        <>
          <span className="rounded-sm border border-violet-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-violet-400">
            SPACE
          </span>
          {launchesEnabled && totalCount > 0 && (
            <span className="rounded-sm bg-violet-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-violet-300">
              {totalCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={launchesEnabled ? <LaunchesStatus /> : null}
    >
      {launchesEnabled && (
        <LayerControlShell className="space-y-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-violet-300">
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
              aria-label="Launches opacity"
            />
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
