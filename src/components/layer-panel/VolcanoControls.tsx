import { Mountain } from 'lucide-react';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { formatTimeAgo, LayerControlShell, LayerRowShell } from './shared';

function VolcanoesStatus() {
  const volcanoes = useVolcanoesStore((s) => s.volcanoes);
  const lastFetchAt = useVolcanoesStore((s) => s.lastFetchAt);
  const lastError = useVolcanoesStore((s) => s.lastError);
  const isFallback = useVolcanoesStore((s) => s.isFallback);
  const failReasons = useVolcanoesStore((s) => s.failReasons);
  const filterMode = useVolcanoesStore((s) => s.filterMode);

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error fetching volcanoes
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const visibleCount = volcanoes.filter((v) => {
    if (filterMode === 'active') return v.status === 'erupting';
    if (filterMode === 'unrest') return v.status === 'erupting' || v.status === 'unrest';
    return true;
  }).length;
  const eruptingCount = volcanoes.filter((v) => v.status === 'erupting').length;
  const ago = formatTimeAgo(Math.floor(lastFetchAt / 1000));

  const isLive = !isFallback;
  const sourceLabel = isLive ? 'live' : 'offline data';
  const dotClass = isLive ? 'bg-[--accent-cyan]/70' : 'bg-[--text-muted]/50';
  const fallbackTitle = isFallback && failReasons.length > 0
    ? `Live data unavailable:\n${failReasons.join('\n')}`
    : undefined;

  return (
    <span className="flex items-center gap-1.5 font-mono text-xs tabular-nums text-[--text-muted]">
      <span>{visibleCount} shown · {eruptingCount} erupting · {ago}</span>
      <span className="flex items-center gap-1" title={fallbackTitle}>
        <span className={`inline-block h-1.5 w-1.5 rounded-full ${dotClass}`} />
        {volcanoes.length} volcanoes · {sourceLabel}
        {isFallback && <span className="ml-0.5 cursor-help text-[--text-muted]" title={fallbackTitle}>⚠</span>}
      </span>
    </span>
  );
}

/** Full "Volcanoes" layer row including filter mode selector. */
export function VolcanoControls() {
  const volcanoesEnabled = useVolcanoesStore((s) => s.volcanoesEnabled);
  const setVolcanoesEnabled = useVolcanoesStore((s) => s.setVolcanoesEnabled);
  const volcanoesLoading = useVolcanoesStore((s) => s.isLoading);
  const volcanoFilterMode = useVolcanoesStore((s) => s.filterMode);
  const setVolcanoFilterMode = useVolcanoesStore((s) => s.setFilterMode);
  const volcanoCount = useVolcanoesStore((s) => s.volcanoes.length);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');

  return (
    <LayerRowShell
      label="Volcanoes"
      icon={Mountain}
      enabled={volcanoesEnabled}
      onToggle={setVolcanoesEnabled}
      loading={volcanoesLoading}
      accentColor="var(--accent-orange)"
      tooltip="Active and recently active volcanoes from NASA EONET and USGS."
      badges={
        <>
          <span className="rounded-sm border border-orange-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-orange-400">
            GVP
          </span>
          {volcanoesEnabled && volcanoCount > 0 && (
            <span className="rounded-sm bg-[--accent-orange]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-orange]">
              {volcanoCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={!isPlayback ? <VolcanoesStatus /> : null}
    >
      {volcanoesEnabled && (
        <LayerControlShell className="space-y-2">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-[--text-muted]">Filter</span>
            <div className="flex overflow-hidden rounded border border-[--border-subtle]">
              <button
                onClick={() => setVolcanoFilterMode('active')}
                className={`px-2.5 py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  volcanoFilterMode === 'active'
                    ? 'bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'text-[--text-muted] hover:text-[--text-primary]'
                }`}
              >
                Active
              </button>
              <button
                onClick={() => setVolcanoFilterMode('unrest')}
                className={`px-2.5 py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  volcanoFilterMode === 'unrest'
                    ? 'bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'text-[--text-muted] hover:text-[--text-primary]'
                }`}
              >
                + Unrest
              </button>
              <button
                onClick={() => setVolcanoFilterMode('all')}
                className={`px-2.5 py-1 font-mono text-xs uppercase tracking-wider transition-colors ${
                  volcanoFilterMode === 'all'
                    ? 'bg-[--accent-cyan]/20 text-[--accent-cyan]'
                    : 'text-[--text-muted] hover:text-[--text-primary]'
                }`}
              >
                All
              </button>
            </div>
          </div>
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
