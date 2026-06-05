import { Server } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { usePeeringDbStore } from '@/store/usePeeringDbStore';
import { PEERINGDB_COLOR } from '@/lib/marker/pinIcon';
import { LayerControlShell, LayerRowShell } from './shared';

const PEERINGDB_TOOLTIP =
  'Internet-infrastructure facilities from PeeringDB — data centers, colocation and interconnection ' +
  'sites worldwide, plotted as indigo square markers. Click a marker to inspect its operator, location ' +
  'and the number of networks, internet exchanges and carriers present. A static dataset fetched once ' +
  '(browser-direct, no auth) and cached for 30 days; renders in both live and playback. For performance ' +
  'only the most densely interconnected facilities are drawn at global zoom; the rest appear as you zoom in.';

/** Status line: facility count + cached note, or loading / error indicator. */
function PeeringDbStatus() {
  const loadingState = usePeeringDbStore((s) => s.loadingState);
  const count = usePeeringDbStore((s) => s.facilities.length);
  const lastError = usePeeringDbStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading facilities
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading facilities…</span>;
  }

  if (loadingState !== 'loaded' || count === 0) return null;

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{count.toLocaleString()} facilities</span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: PEERINGDB_COLOR }}
          aria-hidden="true"
        />
        data center
      </span>
      <span aria-hidden="true">·</span>
      <span>cached 30d</span>
    </span>
  );
}

/** "Internet Infrastructure" layer row: master toggle, status, and opacity slider. */
export function PeeringDbControls() {
  const enabled = usePeeringDbStore((s) => s.peeringDbEnabled);
  const setEnabled = usePeeringDbStore((s) => s.setPeeringDbEnabled);
  const opacity = usePeeringDbStore((s) => s.opacity);
  const setOpacity = usePeeringDbStore((s) => s.setOpacity);
  const isLoading = usePeeringDbStore((s) => s.loadingState === 'loading');

  return (
    <LayerRowShell
      label="Internet Infrastructure"
      icon={Server}
      enabled={enabled}
      onToggle={setEnabled}
      loading={isLoading}
      accentColor="var(--accent-cyan)"
      tooltip={PEERINGDB_TOOLTIP}
      badges={
        <span className="rounded-sm border border-[--accent-cyan]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-cyan]">
          Static
        </span>
      }
      status={enabled ? <PeeringDbStatus /> : null}
    >
      {enabled && (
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
            aria-label="Internet Infrastructure opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
