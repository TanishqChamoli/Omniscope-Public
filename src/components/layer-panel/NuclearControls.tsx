import { Radiation } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useNuclearStore } from '@/store/useNuclearStore';
import { NUCLEAR_COLOR } from '@/lib/marker/pinIcon';
import { LayerControlShell, LayerRowShell } from './shared';

const NUCLEAR_TOOLTIP =
  'Nuclear facilities — the WRI Global Power Plant Database filtered to plants whose primary fuel is ' +
  'nuclear (~200 worldwide), plotted as hazard-yellow triangle markers. Click a marker to inspect its ' +
  'capacity, owner and commissioning year. Shares the same cached dataset as the Power Plants layer; ' +
  'renders in both live and playback.';

/** Status line: facility count + cached note, or loading / error indicator. */
function NuclearStatus() {
  const loadingState = useNuclearStore((s) => s.loadingState);
  const count = useNuclearStore((s) => s.plants.length);
  const lastError = useNuclearStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading nuclear facilities
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading nuclear facilities…</span>;
  }

  if (loadingState !== 'loaded' || count === 0) return null;

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{count.toLocaleString()} facilities</span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: NUCLEAR_COLOR }}
          aria-hidden="true"
        />
        nuclear
      </span>
      <span aria-hidden="true">·</span>
      <span>cached 30d</span>
    </span>
  );
}

/** "Nuclear Facilities" layer row: master toggle, status, and opacity slider. */
export function NuclearControls() {
  const enabled = useNuclearStore((s) => s.nuclearEnabled);
  const setEnabled = useNuclearStore((s) => s.setNuclearEnabled);
  const opacity = useNuclearStore((s) => s.opacity);
  const setOpacity = useNuclearStore((s) => s.setOpacity);
  const isLoading = useNuclearStore((s) => s.loadingState === 'loading');

  return (
    <LayerRowShell
      label="Nuclear Facilities"
      icon={Radiation}
      enabled={enabled}
      onToggle={setEnabled}
      loading={isLoading}
      accentColor="var(--accent-yellow)"
      tooltip={NUCLEAR_TOOLTIP}
      badges={
        <span className="rounded-sm border border-[--accent-yellow]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-yellow]">
          Static
        </span>
      }
      status={enabled ? <NuclearStatus /> : null}
    >
      {enabled && (
        <LayerControlShell className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
            <span className="font-mono text-xs tabular-nums text-[--accent-yellow]">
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
            aria-label="Nuclear Facilities opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
