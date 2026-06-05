import { Spline } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useTectonicStore } from '@/store/useTectonicStore';
import { BOUNDARY_COLORS } from '@/lib/tectonic/types';
import { LayerControlShell, LayerRowShell } from './shared';

const TECTONIC_TOOLTIP =
  'Tectonic plate boundaries (PB2002, Bird 2003) — the global plate-boundary network rendered as ground-clamped polylines. Subduction zones are highlighted in red; the remaining boundary network is drawn in sky-blue. A static dataset fetched once and cached for 30 days; renders in both live and playback.';

/** Status line: boundary count + cached note, or loading / error indicator. */
function TectonicStatus() {
  const loadingState = useTectonicStore((s) => s.loadingState);
  const count = useTectonicStore((s) => s.boundaries.length);
  const lastError = useTectonicStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading boundaries
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading boundaries…</span>;
  }

  if (loadingState !== 'loaded' || count === 0) return null;

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{count.toLocaleString()} segments</span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: BOUNDARY_COLORS.subduction }}
          aria-hidden="true"
        />
        subduction
      </span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: BOUNDARY_COLORS.other }}
          aria-hidden="true"
        />
        boundary
      </span>
      <span aria-hidden="true">·</span>
      <span>cached 30d</span>
    </span>
  );
}

/** "Tectonic Plates" layer row: master toggle, status, and opacity slider. */
export function TectonicControls() {
  const tectonicEnabled = useTectonicStore((s) => s.tectonicEnabled);
  const setTectonicEnabled = useTectonicStore((s) => s.setTectonicEnabled);
  const opacity = useTectonicStore((s) => s.opacity);
  const setOpacity = useTectonicStore((s) => s.setOpacity);
  const isLoading = useTectonicStore((s) => s.loadingState === 'loading');

  return (
    <LayerRowShell
      label="Tectonic Plates"
      icon={Spline}
      enabled={tectonicEnabled}
      onToggle={setTectonicEnabled}
      loading={isLoading}
      loadingClassName="text-[--accent-cyan]"
      accentColor="var(--accent-cyan)"
      tooltip={TECTONIC_TOOLTIP}
      badges={
        <span className="rounded-sm border border-[--accent-cyan]/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-[--accent-cyan]">
          Static
        </span>
      }
      status={tectonicEnabled ? <TectonicStatus /> : null}
    >
      {tectonicEnabled && (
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
            aria-label="Tectonic Plates opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
