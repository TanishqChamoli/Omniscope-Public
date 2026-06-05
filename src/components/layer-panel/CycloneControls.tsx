import { Tornado } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useCyclonesStore } from '@/store/useCyclonesStore';
import { LayerControlShell, LayerRowShell } from './shared';

function CyclonesStatus() {
  const storms = useCyclonesStore((s) => s.storms);
  const lastFetchAt = useCyclonesStore((s) => s.lastFetchAt);
  const lastError = useCyclonesStore((s) => s.lastError);

  if (lastError && storms.length === 0) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        {lastError.length > 40 ? 'Error fetching storms' : lastError}
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const count = storms.length;
  return (
    <span className="flex items-center gap-1 font-mono text-xs tabular-nums text-[--text-muted]">
      {lastError && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500/70"
          title="Last refresh had an error — showing cached data"
        />
      )}
      {count === 0
        ? 'No active storms'
        : `${count.toLocaleString()} active storm${count === 1 ? '' : 's'}`}
    </span>
  );
}

/** "Cyclones" layer row with master toggle, live storm count, and opacity slider. */
export function CycloneControls() {
  const cyclonesEnabled = useCyclonesStore((s) => s.cyclonesEnabled);
  const setCyclonesEnabled = useCyclonesStore((s) => s.setCyclonesEnabled);
  const opacity = useCyclonesStore((s) => s.opacity);
  const setOpacity = useCyclonesStore((s) => s.setOpacity);
  const isLoading = useCyclonesStore((s) => s.isLoading);
  const storms = useCyclonesStore((s) => s.storms);

  const totalCount = storms.length;

  return (
    <LayerRowShell
      label="Cyclones"
      icon={Tornado}
      enabled={cyclonesEnabled}
      onToggle={setCyclonesEnabled}
      loading={isLoading}
      loadingClassName="text-amber-400"
      tooltip="Active tropical cyclones from NOAA's National Hurricane Center: authoritative current position, Saffir–Simpson category (marker colour/size), forecast track (dashed line) and the cone of uncertainty (amber). Click a storm for intensity, pressure, motion and the latest advisory. Often empty off-season. Refreshed every ~15 minutes."
      badges={
        <>
          <span className="rounded-sm border border-amber-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-amber-400">
            STORM
          </span>
          {cyclonesEnabled && totalCount > 0 && (
            <span className="rounded-sm bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-amber-300">
              {totalCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={cyclonesEnabled ? <CyclonesStatus /> : null}
    >
      {cyclonesEnabled && (
        <LayerControlShell className="space-y-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-amber-300">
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
              aria-label="Cyclones opacity"
            />
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
