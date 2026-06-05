import { useMemo } from 'react';
import { Globe2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Slider } from '@/components/ui/slider';
import { useEonetStore } from '@/store/useEonetStore';
import { EONET_CATEGORIES, categoryMeta, filterByCategories } from '@/lib/eonet/types';
import { LayerControlShell, LayerRowShell } from './shared';

function EonetStatus() {
  const events = useEonetStore((s) => s.events);
  const hiddenCategories = useEonetStore((s) => s.hiddenCategories);
  const lastFetchAt = useEonetStore((s) => s.lastFetchAt);
  const lastError = useEonetStore((s) => s.lastError);

  if (lastError && events.length === 0) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        {lastError.length > 40 ? 'Error fetching events' : lastError}
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const visibleCount = filterByCategories(events, hiddenCategories).length;
  return (
    <span className="flex items-center gap-1 font-mono text-xs tabular-nums text-[--text-muted]">
      {lastError && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500/70"
          title="Last refresh had an error — showing cached data"
        />
      )}
      {visibleCount.toLocaleString()} active events
    </span>
  );
}

/** Full "EONET" layer row with opacity slider and per-category chip filters. */
export function EonetControls() {
  const eonetEnabled = useEonetStore((s) => s.eonetEnabled);
  const setEonetEnabled = useEonetStore((s) => s.setEonetEnabled);
  const opacity = useEonetStore((s) => s.opacity);
  const setOpacity = useEonetStore((s) => s.setOpacity);
  const isLoading = useEonetStore((s) => s.isLoading);
  const events = useEonetStore((s) => s.events);
  const hiddenCategories = useEonetStore((s) => s.hiddenCategories);
  const toggleCategory = useEonetStore((s) => s.toggleCategory);

  // Only surface chips for categories actually present in the current data,
  // ordered by the canonical EONET_CATEGORIES list.
  const presentCategories = useMemo(() => {
    const ids = new Set(events.map((e) => e.categoryId));
    const ordered = EONET_CATEGORIES.filter((c) => ids.has(c.id)).map((c) => c.id);
    const extras = [...ids].filter((id) => !ordered.includes(id));
    return [...ordered, ...extras];
  }, [events]);

  const hidden = new Set(hiddenCategories);
  const totalCount = events.length;

  return (
    <LayerRowShell
      label="EONET"
      icon={Globe2}
      enabled={eonetEnabled}
      onToggle={setEonetEnabled}
      loading={isLoading}
      loadingClassName="text-[--accent-cyan]"
      accentColor="var(--accent-cyan)"
      tooltip="Natural events from NASA's Earth Observatory Natural Event Tracker (EONET): storms, wildfires, volcanoes, floods, ice, and more. Storms render as a track trail with a current-position marker. Updates every 10 minutes."
      badges={
        <>
          <span className="rounded-sm border border-cyan-500/40 px-2 py-0.5 font-mono text-xs font-medium uppercase tracking-widest text-cyan-400">
            NASA
          </span>
          {eonetEnabled && totalCount > 0 && (
            <span
              className="rounded-sm bg-[--accent-cyan]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-cyan]"
              style={{ boxShadow: 'var(--shadow-glow-cyan)' }}
            >
              {totalCount.toLocaleString()}
            </span>
          )}
        </>
      }
      status={eonetEnabled ? <EonetStatus /> : null}
    >
      {eonetEnabled && (
        <LayerControlShell className="space-y-2.5">
          {/* Opacity slider */}
          <div className="space-y-1.5">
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
              aria-label="EONET opacity"
            />
          </div>

          {/* Category chip filters — only for categories present in the data */}
          {presentCategories.length > 0 && (
            <div className="space-y-1.5 border-t border-[--border-subtle]/60 pt-2">
              <span className="block font-mono text-xs font-medium uppercase tracking-widest text-[--text-muted]">
                Categories
              </span>
              <div className="flex flex-wrap gap-1.5">
                {presentCategories.map((id) => {
                  const meta = categoryMeta(id);
                  const isActive = !hidden.has(id);
                  return (
                    <button
                      key={id}
                      onClick={() => toggleCategory(id)}
                      title={meta.label}
                      className={cn(
                        'flex items-center gap-1 rounded-sm border px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
                        isActive
                          ? 'border-[--border-subtle] text-[--text-primary]'
                          : 'border-transparent text-[--text-muted]/50 line-through',
                      )}
                      style={isActive ? { borderColor: `${meta.color}66`, color: meta.color } : undefined}
                    >
                      <span>{meta.emoji}</span>
                      <span>{meta.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
