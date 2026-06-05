import { Zap } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useLightningStore } from '@/store/useLightningStore';
import { LayerControlShell, LayerRowShell } from './shared';

/** Live status line: strikes/min rate + a stale/error indicator dot. */
function LightningStatus() {
  const rateCount = useLightningStore((s) => s.rateTimestamps.length);
  const lastFetchAt = useLightningStore((s) => s.lastFetchAt);
  const lastError = useLightningStore((s) => s.lastError);

  if (lastError && !lastFetchAt) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        {lastError.length > 40 ? 'Error fetching strikes' : lastError}
      </span>
    );
  }

  if (!lastFetchAt) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-400/70" />
        Listening for strikes…
      </span>
    );
  }

  return (
    <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
      {lastError && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500/70"
          title="Last poll had an error — flashes continue fading"
        />
      )}
      <span className="tabular-nums text-cyan-300">{rateCount.toLocaleString()}</span> strikes/min
    </span>
  );
}

/** "Lightning" layer row with master toggle, live strikes/min, and opacity slider. */
export function LightningControls() {
  const lightningEnabled = useLightningStore((s) => s.lightningEnabled);
  const setLightningEnabled = useLightningStore((s) => s.setLightningEnabled);
  const opacity = useLightningStore((s) => s.opacity);
  const setOpacity = useLightningStore((s) => s.setOpacity);
  const isLoading = useLightningStore((s) => s.isLoading);
  const activeFlashes = useLightningStore((s) => s.strikes.length);

  return (
    <LayerRowShell
      label="Lightning"
      icon={Zap}
      enabled={lightningEnabled}
      onToggle={setLightningEnabled}
      loading={isLoading}
      loadingClassName="text-cyan-400"
      accentColor="var(--accent-cyan)"
      tooltip="Real-time global lightning strikes from the Blitzortung.org community network. Each strike appears as a brief electric-cyan flash that fades over ~2 seconds — only new strikes stream in (live mode only). Non-commercial data courtesy of Blitzortung.org and its volunteer station operators."
      badges={
        <>
          <span className="rounded-sm border border-cyan-400/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-cyan-300">
            LIVE
          </span>
          {lightningEnabled && activeFlashes > 0 && (
            <span className="rounded-sm bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-cyan-300">
              {activeFlashes.toLocaleString()}
            </span>
          )}
        </>
      }
      status={lightningEnabled ? <LightningStatus /> : null}
    >
      {lightningEnabled && (
        <LayerControlShell className="space-y-2.5">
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
              aria-label="Lightning opacity"
            />
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
