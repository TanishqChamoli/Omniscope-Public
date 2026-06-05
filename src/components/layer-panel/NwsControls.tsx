import { CloudLightning } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Slider } from '@/components/ui/slider';
import { useNwsStore, type SeverityFilter } from '@/store/useNwsStore';
import { filterBySeverity } from '@/lib/nws/types';
import { LayerControlShell, LayerRowShell } from './shared';

const FILTER_OPTIONS: { value: SeverityFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'Minor', label: 'Min+' },
  { value: 'Moderate', label: 'Mod+' },
  { value: 'Severe', label: 'Sev+' },
  { value: 'Extreme', label: 'Ext' },
];

function NwsStatus() {
  const alerts = useNwsStore((s) => s.alerts);
  const severityFilter = useNwsStore((s) => s.severityFilter);
  const lastFetchAt = useNwsStore((s) => s.lastFetchAt);
  const lastError = useNwsStore((s) => s.lastError);

  if (lastError && alerts.length === 0) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        {lastError.length > 40 ? 'Error fetching alerts' : lastError}
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const filtered = filterBySeverity(alerts, severityFilter);
  const mapped = filtered.filter((a) => a.rings.length > 0).length;
  const total = filtered.length;

  return (
    <span className="flex items-center gap-1 font-mono text-xs tabular-nums text-[--text-muted]">
      {lastError && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500/70"
          title="Last refresh had an error — showing cached data"
        />
      )}
      {total.toLocaleString()} alerts{mapped < total ? ` · ${mapped.toLocaleString()} mapped` : ''}
    </span>
  );
}

/** Full "NWS Alerts" layer row with severity filter and opacity slider. */
export function NwsControls() {
  const nwsEnabled = useNwsStore((s) => s.nwsEnabled);
  const setNwsEnabled = useNwsStore((s) => s.setNwsEnabled);
  const opacity = useNwsStore((s) => s.opacity);
  const setOpacity = useNwsStore((s) => s.setOpacity);
  const isLoading = useNwsStore((s) => s.isLoading);
  const severityFilter = useNwsStore((s) => s.severityFilter);
  const setSeverityFilter = useNwsStore((s) => s.setSeverityFilter);
  const alertCount = useNwsStore((s) => s.alerts.length);

  return (
    <LayerRowShell
      label="NWS Alerts"
      icon={CloudLightning}
      enabled={nwsEnabled}
      onToggle={setNwsEnabled}
      loading={isLoading}
      loadingClassName="text-[--accent-red]"
      accentColor="var(--accent-red)"
      tooltip="Active US severe-weather alerts from the NOAA / National Weather Service. Rendered as severity-colored polygons (zone-only alerts without geometry are counted but not mapped). Updates every 5 minutes."
      badges={
        <>
          <span className="rounded-sm border border-red-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-red-400">
            NOAA
          </span>
          {nwsEnabled && alertCount > 0 && (
            <span
              className="rounded-sm bg-[--accent-red]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-red]"
              style={{ boxShadow: 'var(--shadow-glow-red)' }}
            >
              {alertCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={nwsEnabled ? <NwsStatus /> : null}
    >
      {nwsEnabled && (
        <LayerControlShell className="space-y-2.5">
          {/* Opacity slider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
              <span className="font-mono text-xs tabular-nums text-[--accent-red]">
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
              aria-label="NWS Alerts opacity"
            />
          </div>

          {/* Min-severity filter */}
          <div className="space-y-1.5 border-t border-[--border-subtle]/60 pt-2">
            <span className="block font-mono text-xs font-medium uppercase tracking-widest text-[--text-muted]">
              Min Severity
            </span>
            <div className="flex flex-wrap overflow-hidden rounded border border-[--border-subtle]">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  onClick={() => setSeverityFilter(opt.value)}
                  className={cn(
                    'flex-1 px-2 py-1 font-mono text-xs uppercase tracking-wider transition-colors',
                    severityFilter === opt.value
                      ? 'bg-[--accent-red]/20 text-[--accent-red]'
                      : 'text-[--text-muted] hover:text-[--text-primary]',
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
