import { Shield } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useMilitaryBasesStore } from '@/store/useMilitaryBasesStore';
import { MILITARY_BASE_COLOR } from '@/lib/marker/pinIcon';
import { LayerControlShell, LayerRowShell } from './shared';

const MILITARY_BASES_TOOLTIP =
  'Military installations from OpenStreetMap (features tagged military=* or landuse=military) — bases, ' +
  'airfields, naval bases and barracks, plotted as green diamond markers. Click a marker to inspect its ' +
  'type and location. A static, community-mapped dataset fetched once and cached for 30 days; renders in ' +
  'both live and playback. For performance only the most significant installations are drawn at global ' +
  'zoom; the rest appear as you zoom in.';

/** Status line: base count + cached note, or loading / error indicator. */
function MilitaryBasesStatus() {
  const loadingState = useMilitaryBasesStore((s) => s.loadingState);
  const count = useMilitaryBasesStore((s) => s.bases.length);
  const lastError = useMilitaryBasesStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading bases
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading installations…</span>;
  }

  if (loadingState !== 'loaded' || count === 0) return null;

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{count.toLocaleString()} bases</span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: MILITARY_BASE_COLOR }}
          aria-hidden="true"
        />
        installation
      </span>
      <span aria-hidden="true">·</span>
      <span>cached 30d</span>
    </span>
  );
}

/** "Military Bases" layer row: master toggle, status, and opacity slider. */
export function MilitaryBasesControls() {
  const enabled = useMilitaryBasesStore((s) => s.militaryBasesEnabled);
  const setEnabled = useMilitaryBasesStore((s) => s.setMilitaryBasesEnabled);
  const opacity = useMilitaryBasesStore((s) => s.opacity);
  const setOpacity = useMilitaryBasesStore((s) => s.setOpacity);
  const isLoading = useMilitaryBasesStore((s) => s.loadingState === 'loading');

  return (
    <LayerRowShell
      label="Military Bases"
      icon={Shield}
      enabled={enabled}
      onToggle={setEnabled}
      loading={isLoading}
      accentColor="var(--accent-green)"
      tooltip={MILITARY_BASES_TOOLTIP}
      badges={
        <span className="rounded-sm border border-[--accent-green]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-green]">
          Static
        </span>
      }
      status={enabled ? <MilitaryBasesStatus /> : null}
    >
      {enabled && (
        <LayerControlShell className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
            <span className="font-mono text-xs tabular-nums text-[--accent-green]">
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
            aria-label="Military Bases opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
