import { PlaneTakeoff } from 'lucide-react';
import { Slider } from '@/components/ui/slider';
import { useTfrStore } from '@/store/useTfrStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { TFR_COLORS, hasGeometry } from '@/lib/tfr/types';
import { LayerControlShell, LayerRowShell } from './shared';

const TFR_TOOLTIP =
  'Active Temporary Flight Restrictions (FAA TFRs / NOTAMs) — rendered as ground-draped translucent polygons colored by type (security / hazard / VIP / sport). Live mode polls active TFRs every 5 minutes; playback mode replays the past 5 days, refetching the active set as you scrub the cursor.';

/**
 * Inputs the TFR status line renders from. Kept store-independent (plain props,
 * no hooks) so every branch is deterministically renderable under SSR for
 * testing.
 *
 * @property total - Count of ACTIVE TFRs (`tfrs.length`). Always surfaced —
 *   many TFRs carry null geometry and so are counted but never drawn, so the
 *   active total and the on-map count legitimately differ.
 * @property drawn - TFRs with renderable geometry actually painted on the globe.
 * @property lastError - Last fetch error message, or null.
 * @property isPlayback - True in playback mode (set reflects the scrubbed instant).
 */
export interface TfrStatusViewProps {
  total: number;
  drawn: number;
  lastError: string | null;
  isPlayback: boolean;
}

/**
 * Pure presentational status line for the Active TFRs layer.
 *
 * ALWAYS leads with the total active count — even when some or all TFRs carry
 * null geometry and so paint nothing — so the user always knows how many are
 * active. The trailing "{drawn} on map" makes the counted-vs-rendered gap
 * explicit.
 */
export function TfrStatusView({ total, drawn, lastError, isPlayback }: TfrStatusViewProps) {
  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error loading TFRs
      </span>
    );
  }

  if (total === 0) {
    return (
      <span className="font-mono text-xs text-[--text-muted]">
        {isPlayback ? 'No TFRs active at this time' : 'No active TFRs'}
      </span>
    );
  }

  return (
    <span className="flex flex-wrap items-center gap-2 font-mono text-xs text-[--text-muted]">
      <span className="tabular-nums">
        {total.toLocaleString()} active · {drawn.toLocaleString()} on map
      </span>
      {isPlayback && (
        <span className="rounded-sm border border-[--accent-amber]/40 bg-[--accent-amber]/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-[--accent-amber]">
          playback
        </span>
      )}
    </span>
  );
}

/** Status line: # active TFRs + # on map, or error indicator. */
function TfrStatus() {
  const tfrs = useTfrStore((s) => s.tfrs);
  const lastError = useTfrStore((s) => s.lastError);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  const total = tfrs.length;
  const drawn = tfrs.filter(hasGeometry).length;

  return <TfrStatusView total={total} drawn={drawn} lastError={lastError} isPlayback={isPlayback} />;
}

/** "Active TFRs" layer row: master toggle, status, opacity slider. */
export function TfrControls() {
  const tfrEnabled = useTfrStore((s) => s.tfrEnabled);
  const setTfrEnabled = useTfrStore((s) => s.setTfrEnabled);
  const opacity = useTfrStore((s) => s.opacity);
  const setOpacity = useTfrStore((s) => s.setOpacity);
  const isLoading = useTfrStore((s) => s.isLoading);
  const activeCount = useTfrStore((s) => s.tfrs.length);

  return (
    <LayerRowShell
      label="Active TFRs"
      icon={PlaneTakeoff}
      enabled={tfrEnabled}
      onToggle={setTfrEnabled}
      loading={isLoading}
      accentColor="var(--accent-red)"
      tooltip={TFR_TOOLTIP}
      badges={
        <>
          <span className="rounded-sm border border-red-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-red-400">
            Live
          </span>
          {tfrEnabled && activeCount > 0 && (
            <span
              className="rounded-sm bg-red-500/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-red-400"
              title="Active TFRs (some may carry no geometry and not be drawn)"
            >
              {activeCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={tfrEnabled ? <TfrStatus /> : null}
    >
      {tfrEnabled && (
        <LayerControlShell className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
            <span
              className="font-mono text-xs tabular-nums"
              style={{ color: TFR_COLORS.security }}
            >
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
            aria-label="Active TFRs opacity"
          />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
