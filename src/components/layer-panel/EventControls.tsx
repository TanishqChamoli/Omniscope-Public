import { AlertTriangle } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { useEventsStore } from '@/store/useEventsStore';
import { LayerControlShell, LayerRowShell } from './shared';

function EventsStatus() {
  const acledEvents  = useEventsStore((s) => s.acledEvents);
  const gdacsEvents  = useEventsStore((s) => s.gdacsEvents);
  const gdeltEvents  = useEventsStore((s) => s.gdeltEvents);
  const asamEvents   = useEventsStore((s) => s.asamEvents);
  const liveuamapEvents = useEventsStore((s) => s.liveuamapEvents);
  const acledEnabled = useEventsStore((s) => s.acledEnabled);
  const gdacsEnabled = useEventsStore((s) => s.gdacsEnabled);
  const gdeltEnabled = useEventsStore((s) => s.gdeltEnabled);
  const asamEnabled  = useEventsStore((s) => s.asamEnabled);
  const liveuamapEnabled = useEventsStore((s) => s.liveuamapEnabled);
  const acledError   = useEventsStore((s) => s.acledError);
  const gdacsError   = useEventsStore((s) => s.gdacsError);
  const gdeltError   = useEventsStore((s) => s.gdeltError);

  const conflictCount = acledEnabled ? acledEvents.length : 0;
  const disasterCount = gdacsEnabled ? gdacsEvents.length : 0;
  const newsCount     = gdeltEnabled ? gdeltEvents.length : 0;
  const piracyCount   = asamEnabled  ? asamEvents.length  : 0;
  const liveNewsCount = liveuamapEnabled ? liveuamapEvents.length : 0;

  // Hard error: source is enabled, had an error, AND has no cached data to show.
  const acledHardError = acledEnabled && acledError !== null && acledEvents.length === 0;
  const gdacsHardError = gdacsEnabled && gdacsError !== null && gdacsEvents.length === 0;
  const gdeltHardError = gdeltEnabled && gdeltError !== null && gdeltEvents.length === 0;

  // Stale: source errored on last poll but we still have cached data — keep
  // showing the data with a subtle amber dot, not a red "Error" banner.
  const acledStale = acledEnabled && acledError !== null && acledEvents.length > 0;
  const gdacsStale = gdacsEnabled && gdacsError !== null && gdacsEvents.length > 0;
  const gdeltStale = gdeltEnabled && gdeltError !== null && gdeltEvents.length > 0;

  const hasHardError = acledHardError || gdacsHardError || gdeltHardError;
  const isStale      = acledStale || gdacsStale || gdeltStale;

  if (hasHardError) {
    const parts = [
      acledHardError ? acledError : null,
      gdacsHardError ? gdacsError : null,
      gdeltHardError ? gdeltError : null,
    ].filter(Boolean).join(' · ');
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={parts} />
        {parts.length > 50 ? 'Error fetching events' : parts}
      </span>
    );
  }

  const countParts: string[] = [];
  if (acledEnabled && conflictCount > 0) countParts.push(`${conflictCount.toLocaleString()} conflicts`);
  if (gdacsEnabled && disasterCount > 0) countParts.push(`${disasterCount.toLocaleString()} disasters`);
  if (gdeltEnabled && newsCount > 0) countParts.push(`${newsCount.toLocaleString()} news`);
  if (asamEnabled && piracyCount > 0) countParts.push(`${piracyCount.toLocaleString()} piracy`);
  if (liveuamapEnabled && liveNewsCount > 0) countParts.push(`${liveNewsCount.toLocaleString()} live news`);

  const statusText = countParts.length > 0 ? countParts.join(' · ') : null;
  if (!statusText && !isStale) return null;

  return (
    <span className="flex items-center gap-1 font-mono text-xs tabular-nums text-[--text-muted]">
      {isStale && (
        <span
          className="inline-block h-1.5 w-1.5 rounded-full bg-amber-500/70"
          title="Last refresh had an error — showing cached data"
        />
      )}
      {statusText}
    </span>
  );
}

/**
 * Settings body for the Events layer: opacity slider + ACLED / GDACS / GDELT /
 * ASAM source sub-toggles.
 *
 * Rendered ONLY while the Events layer is enabled — when `eventsEnabled` is
 * `false` this returns `null`, so the sub-controls are hidden entirely (not
 * merely dimmed), exactly like a normal layer's nested controls. There is no
 * separate collapse state: enabling the layer reveals the controls, disabling
 * it hides them.
 *
 * `eventsEnabled` is supplied by the parent (which already subscribes to it for
 * the header) rather than read from the store here, so the single source of
 * truth lives in one place and the gate is explicit and unit-testable. The
 * source flags + opacity are read from the store directly; persisted values are
 * untouched while hidden, so they are remembered when Events is re-enabled.
 *
 * @param eventsEnabled Whether the parent Events layer is currently on.
 */
export function EventControlsBody({ eventsEnabled }: { eventsEnabled: boolean }) {
  const acledEnabled    = useEventsStore((s) => s.acledEnabled);
  const setAcledEnabled = useEventsStore((s) => s.setAcledEnabled);
  const gdacsEnabled    = useEventsStore((s) => s.gdacsEnabled);
  const setGdacsEnabled = useEventsStore((s) => s.setGdacsEnabled);
  const gdeltEnabled    = useEventsStore((s) => s.gdeltEnabled);
  const setGdeltEnabled = useEventsStore((s) => s.setGdeltEnabled);
  const asamEnabled     = useEventsStore((s) => s.asamEnabled);
  const setAsamEnabled  = useEventsStore((s) => s.setAsamEnabled);
  const liveuamapEnabled    = useEventsStore((s) => s.liveuamapEnabled);
  const setLiveuamapEnabled = useEventsStore((s) => s.setLiveuamapEnabled);
  const opacity         = useEventsStore((s) => s.opacity);
  const setOpacity      = useEventsStore((s) => s.setOpacity);

  if (!eventsEnabled) return null;

  return (
    <LayerControlShell className="space-y-2.5">
      {/* Opacity slider */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="font-mono text-xs text-[--text-muted]">Opacity</span>
          <span className="font-mono text-xs tabular-nums text-[--accent-amber]">
            {Math.round(opacity * 100)}%
          </span>
        </div>
        <Slider
          min={0}
          max={1}
          step={0.05}
          value={[opacity]}
          onValueChange={([v]) => { if (v !== undefined) setOpacity(v); }}
          aria-label="Events opacity"
        />
      </div>

      {/* Sub-source toggles */}
      <div className="border-t border-[--border-subtle]/60 pt-2 space-y-2">
        <span className="block font-mono text-xs font-medium uppercase tracking-widest text-[--text-muted]">
          Sources
        </span>

        {/* ACLED sub-toggle */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-red-500" />
            <span className="font-mono text-xs text-[--text-primary]">Conflict (ACLED)</span>
          </div>
          <Switch checked={acledEnabled} onCheckedChange={setAcledEnabled} aria-label="Toggle ACLED conflict events" />
        </div>

        {/* GDACS sub-toggle */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-amber-400" />
            <span className="font-mono text-xs text-[--text-primary]">Disasters (GDACS)</span>
          </div>
          <Switch checked={gdacsEnabled} onCheckedChange={setGdacsEnabled} aria-label="Toggle GDACS disaster events" />
        </div>

        {/* GDELT sub-toggle */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-sky-400" />
            <span className="font-mono text-xs text-[--text-primary]">News (GDELT)</span>
          </div>
          <Switch checked={gdeltEnabled} onCheckedChange={setGdeltEnabled} aria-label="Toggle GDELT news events" />
        </div>

        {/* ASAM sub-toggle (playback-window only) */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-violet-400" />
            <span className="font-mono text-xs text-[--text-primary]">Piracy (ASAM)</span>
          </div>
          <Switch checked={asamEnabled} onCheckedChange={setAsamEnabled} aria-label="Toggle ASAM piracy events" />
        </div>

        {/* Liveuamap sub-toggle (playback-window only) — live open-source conflict news */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 flex-shrink-0 rounded-full bg-amber-500" />
            <span className="font-mono text-xs text-[--text-primary]">Conflict News (Liveuamap)</span>
          </div>
          <Switch checked={liveuamapEnabled} onCheckedChange={setLiveuamapEnabled} aria-label="Toggle Liveuamap conflict news events" />
        </div>
      </div>
    </LayerControlShell>
  );
}

/** Full "Events" layer row with ACLED + GDACS + GDELT + ASAM sub-toggles and opacity slider. */
export function EventControls() {
  const eventsEnabled    = useEventsStore((s) => s.eventsEnabled);
  const setEventsEnabled = useEventsStore((s) => s.setEventsEnabled);
  const isLoading        = useEventsStore((s) => s.isLoading);
  const eventsTotalCount = useEventsStore(
    (s) => s.acledEvents.length + s.gdacsEvents.length + s.gdeltEvents.length + s.asamEvents.length + s.liveuamapEvents.length,
  );

  return (
    <LayerRowShell
      label="Events"
      icon={AlertTriangle}
      enabled={eventsEnabled}
      onToggle={setEventsEnabled}
      loading={isLoading}
      tooltip="Conflict events from ACLED (Armed Conflict Location & Event Data), disaster events from GDACS, geocoded news/conflict events from GDELT, and maritime piracy incidents from ASAM (shown during playback only). Updates every 5 minutes."
      badges={
        eventsEnabled && eventsTotalCount > 0 ? (
          <span className="rounded-sm bg-[--accent-amber]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-amber]"
            style={{ boxShadow: 'var(--shadow-glow-amber)' }}
          >
            {eventsTotalCount.toLocaleString()}
          </span>
        ) : null
      }
      status={eventsEnabled ? <EventsStatus /> : null}
    >
      {/* Sub-controls (opacity + source toggles) — shown only while Events is enabled */}
      <EventControlsBody eventsEnabled={eventsEnabled} />
    </LayerRowShell>
  );
}
