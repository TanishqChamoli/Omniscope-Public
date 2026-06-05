import { Waypoints } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { usePipelinesStore } from '@/store/usePipelinesStore';
import { SUBSTANCE_COLORS } from '@/lib/pipelines/types';
import { LayerControlShell, LayerRowShell } from './shared';

const PIPELINES_TOOLTIP =
  'Major world oil & gas transmission pipelines, drawn as ground-clamped polylines colored by ' +
  'product — orange for oil, sky-blue for gas. Click a line to inspect its name, operator, ' +
  'substance, status and length. A curated static dataset (committed, cached locally for 90 days); ' +
  'renders in both live and playback.';

const PIPELINE_ACCENT = '#fb923c';

/** Status line: pipeline count + oil/gas legend, or loading / error indicator. */
function PipelinesStatus() {
  const loadingState = usePipelinesStore((s) => s.loadingState);
  const pipelines = usePipelinesStore((s) => s.pipelines);
  const lastError = usePipelinesStore((s) => s.lastError);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading pipelines
      </span>
    );
  }

  if (loadingState === 'loading') {
    return <span className="font-mono text-xs text-[--text-muted]">Loading pipelines…</span>;
  }

  if (loadingState !== 'loaded' || pipelines.length === 0) return null;

  const oil = pipelines.filter((p) => p.substance === 'oil').length;
  const gas = pipelines.length - oil;

  return (
    <span className="flex flex-wrap items-center gap-x-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{pipelines.length} pipelines</span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: SUBSTANCE_COLORS.oil }}
          aria-hidden="true"
        />
        {oil} oil
      </span>
      <span aria-hidden="true">·</span>
      <span className="flex items-center gap-1">
        <span
          className="inline-block h-1.5 w-1.5 rounded-full"
          style={{ background: SUBSTANCE_COLORS.gas }}
          aria-hidden="true"
        />
        {gas} gas
      </span>
      <span aria-hidden="true">·</span>
      <span>cached 90d</span>
    </span>
  );
}

/** "Oil & Gas Pipelines" layer row: master toggle, count badge, status, opacity slider. */
export function PipelinesControls() {
  const enabled = usePipelinesStore((s) => s.pipelinesEnabled);
  const setEnabled = usePipelinesStore((s) => s.setPipelinesEnabled);
  const opacity = usePipelinesStore((s) => s.opacity);
  const setOpacity = usePipelinesStore((s) => s.setOpacity);
  const isLoading = usePipelinesStore((s) => s.loadingState === 'loading');
  const count = usePipelinesStore((s) => s.pipelines.length);

  return (
    <LayerRowShell
      label="Oil & Gas Pipelines"
      icon={Waypoints}
      enabled={enabled}
      onToggle={setEnabled}
      loading={isLoading}
      accentColor={PIPELINE_ACCENT}
      tooltip={PIPELINES_TOOLTIP}
      badges={
        <>
          <span
            className="rounded-sm px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest"
            style={{ color: PIPELINE_ACCENT, border: `1px solid ${PIPELINE_ACCENT}66` }}
          >
            Static
          </span>
          {enabled && count > 0 && (
            <span
              className="rounded-sm px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
              style={{ color: PIPELINE_ACCENT, background: `${PIPELINE_ACCENT}1a` }}
            >
              {count.toLocaleString()}
            </span>
          )}
        </>
      }
      status={enabled ? <PipelinesStatus /> : null}
    >
      {enabled && (
        <LayerControlShell className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
            <span className="font-mono text-xs tabular-nums" style={{ color: PIPELINE_ACCENT }}>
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
            aria-label="Oil & Gas Pipelines opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
