import { Anchor } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { usePortsStore } from '@/store/usePortsStore';
import { PORT_COLOR } from '@/lib/marker/pinIcon';
import { LayerControlShell, LayerRowShell } from './shared';

const PORTS_TOOLTIP =
  'Seaports from the NGA World Port Index (Pub 150) — ~3,700 commercial ports and harbors worldwide, ' +
  'plotted as cyan disc markers. Click a marker to inspect its harbor size, type and country. A static ' +
  'dataset fetched once and cached for 30 days; renders in both live and playback. For performance only ' +
  'the most significant ports are drawn at global zoom; the rest appear as you zoom in.';

/** Status line: port count + cached note, or loading / error indicator. */
function PortsStatus() {
  const loadingState = usePortsStore((s) => s.loadingState);
  const count = usePortsStore((s) => s.ports.length);
  const lastError = usePortsStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading ports
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading seaports…</span>;
  }

  if (loadingState !== 'loaded' || count === 0) return null;

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{count.toLocaleString()} ports</span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: PORT_COLOR }}
          aria-hidden="true"
        />
        seaport
      </span>
      <span aria-hidden="true">·</span>
      <span>cached 30d</span>
    </span>
  );
}

/** "Seaports" layer row: master toggle, status, and opacity slider. */
export function PortsControls() {
  const portsEnabled = usePortsStore((s) => s.portsEnabled);
  const setPortsEnabled = usePortsStore((s) => s.setPortsEnabled);
  const opacity = usePortsStore((s) => s.opacity);
  const setOpacity = usePortsStore((s) => s.setOpacity);
  const isLoading = usePortsStore((s) => s.loadingState === 'loading');

  return (
    <LayerRowShell
      label="Seaports"
      icon={Anchor}
      enabled={portsEnabled}
      onToggle={setPortsEnabled}
      loading={isLoading}
      accentColor="var(--accent-cyan)"
      tooltip={PORTS_TOOLTIP}
      badges={
        <span className="rounded-sm border border-[--accent-cyan]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-cyan]">
          Static
        </span>
      }
      status={portsEnabled ? <PortsStatus /> : null}
    >
      {portsEnabled && (
        <LayerControlShell className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
            <span className="font-mono text-xs tabular-nums text-[--accent-cyan]">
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
            aria-label="Seaports opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
