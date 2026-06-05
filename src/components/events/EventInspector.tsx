import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Copy, ExternalLink, Locate } from 'lucide-react';
import { useEventsStore } from '@/store/useEventsStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import type { AcledEvent, GdacsEvent, GdeltEvent, AsamEvent, LiveuamapEvent, OmniscopeEvent } from '@/lib/events/types';
import {
  gdacsEventTypeLabel,
  gdacsEventTypeEmoji,
  cameoRootCodeLabel,
  quadClassLabel,
  quadClassEmoji,
} from '@/lib/events/types';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatDate(dateStr: string): string {
  if (!dateStr) return '—';
  const d = new Date(dateStr.includes('T') ? dateStr : `${dateStr}T00:00:00Z`);
  if (isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

// ---------------------------------------------------------------------------
// ACLED body
// ---------------------------------------------------------------------------

function AcledBody({ ev }: { ev: AcledEvent }) {
  return (
    <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
      <div className="grid grid-cols-2 gap-2">
        <DataCard label="DATE" primary={formatDate(ev.date)} />
        <DataCard
          label="FATALITIES"
          primary={ev.fatalities === 0 ? 'None reported' : String(ev.fatalities)}
          highlight={ev.fatalities > 0 ? 'red' : undefined}
        />
        <DataCard label="LOCATION" primary={ev.location || '—'} secondary={ev.country} />
        <DataCard
          label="POSITION"
          primary={formatLatitude(ev.lat)}
          secondary={formatLongitude(ev.lon)}
        />
        {ev.actor1 && (
          <DataCard label="ACTOR 1" primary={ev.actor1} className="col-span-2" />
        )}
        {ev.actor2 && (
          <DataCard label="ACTOR 2" primary={ev.actor2} className="col-span-2" />
        )}
      </div>

      {ev.notes && (
        <div className="mt-3">
          <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
            Notes
          </span>
          <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
            <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
              {ev.notes.length > 400 ? ev.notes.slice(0, 400) + '…' : ev.notes}
            </p>
          </div>
        </div>
      )}

      {ev.sourceName && (
        <p className="mt-2 font-mono text-[10px] text-[--text-muted]">
          Source: {ev.sourceName}
        </p>
      )}

      <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]/70">
        Data from ACLED (Armed Conflict Location &amp; Event Data Project). Events may be 24–48h delayed.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// GDACS body
// ---------------------------------------------------------------------------

function GdacsBody({ ev }: { ev: GdacsEvent }) {
  const alertLevelHighlight =
    ev.alertLevel.toLowerCase() === 'red'
      ? ('red' as const)
      : ev.alertLevel.toLowerCase() === 'green'
      ? ('green' as const)
      : ('amber' as const);

  return (
    <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
      <div className="grid grid-cols-2 gap-2">
        <DataCard label="FROM" primary={formatDate(ev.fromDate)} />
        <DataCard label="TO / UPDATED" primary={formatDate(ev.toDate)} />
        <DataCard
          label="POSITION"
          primary={formatLatitude(ev.lat)}
          secondary={formatLongitude(ev.lon)}
        />
        <DataCard
          label="ALERT LEVEL"
          primary={ev.alertLevel.toUpperCase()}
          highlight={alertLevelHighlight}
        />
      </div>

      {ev.description && (
        <div className="mt-3">
          <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
            Description
          </span>
          <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
            <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
              {ev.description.replace(/<[^>]*>/g, '').slice(0, 400)}
            </p>
          </div>
        </div>
      )}

      <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]/70">
        Data from GDACS (Global Disaster Alert and Coordination System).
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// GDELT body
// ---------------------------------------------------------------------------

function GdeltBody({ ev }: { ev: GdeltEvent }) {
  // Goldstein runs −10 (most conflictual) … +10 (most cooperative).
  const goldsteinHighlight =
    ev.goldstein <= -5 ? ('red' as const) : ev.goldstein < 0 ? ('amber' as const) : undefined;
  // avgTone < 0 means net-negative media coverage.
  const toneHighlight = ev.avgTone < -5 ? ('red' as const) : undefined;

  return (
    <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
      <div className="grid grid-cols-2 gap-2">
        <DataCard label="DATE" primary={formatDate(ev.date)} />
        <DataCard
          label="CLASS"
          primary={quadClassLabel(ev.quadClass)}
          highlight={ev.quadClass === 4 ? 'red' : ev.quadClass === 3 ? 'amber' : undefined}
        />
        <DataCard label="LOCATION" primary={ev.locationName || '—'} className="col-span-2" />
        <DataCard
          label="POSITION"
          primary={formatLatitude(ev.lat)}
          secondary={formatLongitude(ev.lon)}
        />
        <DataCard label="MENTIONS" primary={ev.numMentions.toLocaleString()} />
        <DataCard
          label="GOLDSTEIN"
          primary={ev.goldstein.toFixed(1)}
          secondary="−10…+10"
          highlight={goldsteinHighlight}
        />
        <DataCard
          label="AVG TONE"
          primary={ev.avgTone.toFixed(2)}
          highlight={toneHighlight}
        />
        {ev.actor1 && (
          <DataCard label="ACTOR 1" primary={ev.actor1} className={ev.actor2 ? undefined : 'col-span-2'} />
        )}
        {ev.actor2 && <DataCard label="ACTOR 2" primary={ev.actor2} />}
      </div>

      <div className="mt-3">
        <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
          Event Type (CAMEO)
        </span>
        <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
          <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
            {cameoRootCodeLabel(ev.rootCode)}
            <span className="text-[--text-muted]"> · root code {ev.rootCode}</span>
          </p>
        </div>
      </div>

      {ev.sourceUrl && (
        <div className="mt-3">
          <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
            Source Article
          </span>
          <a
            href={ev.sourceUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1.5 flex items-center gap-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 font-mono text-[11px] leading-relaxed text-sky-400 hover:text-sky-300 hover:underline break-all"
          >
            <ExternalLink size={11} className="shrink-0" />
            <span className="truncate">{ev.sourceUrl.replace(/^https?:\/\//, '')}</span>
          </a>
        </div>
      )}

      <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]/70">
        Data from GDELT (Global Database of Events, Language &amp; Tone). Geocoded news events,
        refreshed every few minutes.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// ASAM body (maritime piracy)
// ---------------------------------------------------------------------------

function AsamBody({ ev }: { ev: AsamEvent }) {
  return (
    <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
      <div className="grid grid-cols-2 gap-2">
        <DataCard label="DATE" primary={formatDate(new Date(ev.ts).toISOString())} />
        <DataCard
          label="HOSTILITY"
          primary={ev.category || '—'}
          highlight={ev.category ? 'red' : undefined}
        />
        <DataCard
          label="POSITION"
          primary={formatLatitude(ev.lat)}
          secondary={formatLongitude(ev.lon)}
        />
        <DataCard label="NAV AREA" primary={ev.navArea || '—'} />
        {ev.victim && (
          <DataCard label="VICTIM" primary={ev.victim} className="col-span-2" />
        )}
        {ev.aggressor && (
          <DataCard label="AGGRESSOR" primary={ev.aggressor} className="col-span-2" />
        )}
      </div>

      {ev.summary && (
        <div className="mt-3">
          <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
            Description
          </span>
          <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
            <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
              {ev.summary.length > 400 ? ev.summary.slice(0, 400) + '…' : ev.summary}
            </p>
          </div>
        </div>
      )}

      <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]/70">
        Data from NGA ASAM (Anti-Shipping Activity Messages). Shown during playback only.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Liveuamap body (live open-source conflict news)
// ---------------------------------------------------------------------------

function LiveuamapBody({ ev }: { ev: LiveuamapEvent }) {
  return (
    <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
      <div className="grid grid-cols-2 gap-2">
        <DataCard
          label="TIME"
          primary={new Date(ev.ts).toLocaleString('en-GB', {
            day: 'numeric',
            month: 'short',
            hour: '2-digit',
            minute: '2-digit',
            timeZone: 'UTC',
          })}
          secondary="UTC"
        />
        <DataCard
          label="POSITION"
          primary={formatLatitude(ev.lat)}
          secondary={formatLongitude(ev.lon)}
        />
        {ev.location && (
          <DataCard label="LOCATION" primary={ev.location} className="col-span-2" />
        )}
      </div>

      {ev.title && (
        <div className="mt-3">
          <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
            Headline
          </span>
          <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
            <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
              {ev.title.length > 400 ? ev.title.slice(0, 400) + '…' : ev.title}
            </p>
          </div>
        </div>
      )}

      {ev.url && (
        <div className="mt-3">
          <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
            Liveuamap Permalink
          </span>
          <a
            href={ev.url}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1.5 flex items-center gap-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 font-mono text-[11px] leading-relaxed text-sky-400 hover:text-sky-300 hover:underline break-all"
          >
            <ExternalLink size={11} className="shrink-0" />
            <span className="truncate">{ev.url.replace(/^https?:\/\//, '')}</span>
          </a>
        </div>
      )}

      {ev.origin && (
        <div className="mt-3">
          <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
            Original Source
          </span>
          <a
            href={ev.origin}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1.5 flex items-center gap-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 font-mono text-[11px] leading-relaxed text-sky-400 hover:text-sky-300 hover:underline break-all"
          >
            <ExternalLink size={11} className="shrink-0" />
            <span className="truncate">{ev.origin.replace(/^https?:\/\//, '')}</span>
          </a>
        </div>
      )}

      <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]/70">
        Live open-source conflict reporting from Liveuamap. Shown during playback only;
        markers accrue a rolling 7-day history.
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main inspector
// ---------------------------------------------------------------------------

export function EventInspector() {
  const selectedEventId = useEventsStore((s) => s.selectedEventId);
  const acledEvents     = useEventsStore((s) => s.acledEvents);
  const gdacsEvents     = useEventsStore((s) => s.gdacsEvents);
  const gdeltEvents     = useEventsStore((s) => s.gdeltEvents);
  const asamEvents      = useEventsStore((s) => s.asamEvents);
  const liveuamapEvents = useEventsStore((s) => s.liveuamapEvents);
  const setSelected     = useEventsStore((s) => s.setSelectedEventId);

  const panelRef        = useRef<HTMLDivElement>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);

  const event = useMemo<OmniscopeEvent | null>(() => {
    if (!selectedEventId) return null;
    return (
      acledEvents.find((e) => e.id === selectedEventId) ??
      gdacsEvents.find((e) => e.id === selectedEventId) ??
      gdeltEvents.find((e) => e.id === selectedEventId) ??
      asamEvents.find((e) => e.id === selectedEventId) ??
      liveuamapEvents.find((e) => e.id === selectedEventId) ??
      null
    );
  }, [selectedEventId, acledEvents, gdacsEvents, gdeltEvents, asamEvents, liveuamapEvents]);

  const close = useCallback(() => setSelected(null), [setSelected]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedEventId !== null) clearOtherSelections('events');
  }, [selectedEventId]);

  // Escape key
  useEffect(() => {
    if (!selectedEventId) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedEventId, close]);

  // Click-outside
  useEffect(() => {
    if (!selectedEventId) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) close();
    };
    const t = setTimeout(() => document.addEventListener('mousedown', handler), 100);
    return () => {
      clearTimeout(t);
      document.removeEventListener('mousedown', handler);
    };
  }, [selectedEventId, close]);

  const handleFlyTo = useCallback(() => {
    if (!event) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: event.lat, longitude: event.lon, altitude: 250_000 },
      }),
    );
  }, [event]);

  const handleCopyCoords = useCallback(() => {
    if (!event) return;
    navigator.clipboard
      .writeText(`${event.lat.toFixed(4)}, ${event.lon.toFixed(4)}`)
      .then(() => {
        setCopiedCoords(true);
        setTimeout(() => setCopiedCoords(false), 2000);
      })
      .catch(() => {});
  }, [event]);

  const handleExternalLink = useCallback(() => {
    if (!event) return;
    if (event.source === 'acled') {
      window.open('https://acleddata.com/data/', '_blank', 'noopener,noreferrer');
    } else if (event.source === 'gdelt') {
      const url = (event as GdeltEvent).sourceUrl;
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    } else if (event.source === 'asam') {
      window.open('https://msi.nga.mil/Piracy', '_blank', 'noopener,noreferrer');
    } else if (event.source === 'liveuamap') {
      const url = (event as LiveuamapEvent).url ?? (event as LiveuamapEvent).origin;
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    } else {
      const gdacsEv = event as GdacsEvent;
      const url = `https://www.gdacs.org/gdacsapi/api/events/geteventdata/eventid/${gdacsEv.id}`;
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }, [event]);

  // Header title/eyebrow derived from event type
  const headerTitle = useMemo(() => {
    if (!event) return '—';
    if (event.source === 'acled') {
      return `⚔️ ${(event as AcledEvent).eventType || 'Conflict Event'}`;
    }
    if (event.source === 'gdelt') {
      const g = event as GdeltEvent;
      return `${quadClassEmoji(g.quadClass)} ${cameoRootCodeLabel(g.rootCode)}`;
    }
    if (event.source === 'asam') {
      const a = event as AsamEvent;
      return `🏴‍☠️ ${a.title || a.category || 'Piracy Incident'}`;
    }
    if (event.source === 'liveuamap') {
      const l = event as LiveuamapEvent;
      return `📰 ${l.title || 'Conflict News'}`;
    }
    const gdacs = event as GdacsEvent;
    return `${gdacsEventTypeEmoji(gdacs.eventType)} ${gdacs.name || gdacsEventTypeLabel(gdacs.eventType)}`;
  }, [event]);

  const headerEyebrow = useMemo(() => {
    if (!event) return 'EVENT';
    if (event.source === 'acled') return 'CONFLICT EVENT';
    if (event.source === 'gdelt') return 'NEWS EVENT';
    if (event.source === 'asam') return 'PIRACY INCIDENT';
    if (event.source === 'liveuamap') return 'CONFLICT NEWS';
    return 'DISASTER ALERT';
  }, [event]);

  const headerSubtitle = useMemo(() => {
    if (!event) return undefined;
    if (event.source === 'acled') return (event as AcledEvent).subEventType || undefined;
    if (event.source === 'gdelt') return quadClassLabel((event as GdeltEvent).quadClass);
    if (event.source === 'asam') return (event as AsamEvent).navArea || undefined;
    if (event.source === 'liveuamap') return (event as LiveuamapEvent).location || undefined;
    return undefined;
  }, [event]);

  return (
    <InspectorShell
      panelKey="event-inspector-panel"
      isOpen={selectedEventId !== null}
      panelRef={panelRef}
      ariaLabel="Event inspector"
    >
      {event === null ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
          <p className="font-mono text-xs text-[--text-muted]">
            This event is no longer in the current dataset.
          </p>
          <Button variant="outline" size="sm" onClick={close} className="mt-2">
            CLEAR SELECTION
          </Button>
        </div>
      ) : (
        <>
          <InspectorHeader
            icon={AlertTriangle}
            eyebrow={headerEyebrow}
            accentColor="var(--accent-red)"
            title={headerTitle}
            subtitle={headerSubtitle}
            onClose={close}
          >
            {/* Source and status badges */}
            {event.source === 'acled' ? (
              <>
                <span className="rounded-sm border border-red-500/40 bg-red-500/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-red-400">
                  ACLED
                </span>
                {(event as AcledEvent).fatalities > 0 &&
                  ['Battles', 'Explosions/Remote violence', 'Violence against civilians'].includes(
                    (event as AcledEvent).eventType,
                  ) && (
                    <span className="rounded-sm border border-orange-500/40 bg-orange-500/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-orange-400">
                      {(event as AcledEvent).fatalities} FATALITIES
                    </span>
                  )}
              </>
            ) : event.source === 'gdelt' ? (
              <>
                <span className="rounded-sm border border-sky-500/40 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-sky-400">
                  GDELT
                </span>
                <span
                  className={cn(
                    'rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                    (event as GdeltEvent).quadClass === 4
                      ? 'border-red-500/40 bg-red-500/10 text-red-400'
                      : (event as GdeltEvent).quadClass === 3
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                      : (event as GdeltEvent).quadClass === 2
                      ? 'border-teal-500/40 bg-teal-500/10 text-teal-400'
                      : 'border-green-500/40 bg-green-500/10 text-green-400',
                  )}
                >
                  {quadClassLabel((event as GdeltEvent).quadClass)}
                </span>
                <span className="rounded-sm border border-[--border-subtle] px-2 py-0.5 font-mono text-[10px] tabular-nums uppercase tracking-wider text-[--text-muted]">
                  {(event as GdeltEvent).numMentions} MENTIONS
                </span>
              </>
            ) : event.source === 'asam' ? (
              <>
                <span className="rounded-sm border border-violet-500/40 bg-violet-500/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-violet-300">
                  ASAM
                </span>
                {(event as AsamEvent).category && (
                  <span className="rounded-sm border border-violet-400/40 bg-violet-400/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-violet-300">
                    {(event as AsamEvent).category}
                  </span>
                )}
              </>
            ) : event.source === 'liveuamap' ? (
              <>
                <span className="rounded-sm border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-400">
                  LIVEUAMAP
                </span>
                <span className="rounded-sm border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-300">
                  LIVE
                </span>
              </>
            ) : (
              <>
                <span className="rounded-sm border border-[--accent-amber]/40 bg-[--accent-amber]/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[--accent-amber]">
                  GDACS
                </span>
                <span
                  className={cn(
                    'rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                    (event as GdacsEvent).alertLevel.toLowerCase() === 'red'
                      ? 'border-red-500/40 bg-red-500/10 text-red-400'
                      : (event as GdacsEvent).alertLevel.toLowerCase() === 'orange'
                      ? 'border-orange-400/40 bg-orange-400/10 text-orange-400'
                      : 'border-green-500/40 bg-green-500/10 text-green-400',
                  )}
                >
                  {(event as GdacsEvent).alertLevel.toUpperCase()} ALERT
                </span>
                <span className="rounded-sm border border-[--border-subtle] px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider text-[--text-muted]">
                  {gdacsEventTypeLabel((event as GdacsEvent).eventType)}
                </span>
              </>
            )}
          </InspectorHeader>

          {event.source === 'acled' ? (
            <AcledBody ev={event as AcledEvent} />
          ) : event.source === 'gdelt' ? (
            <GdeltBody ev={event as GdeltEvent} />
          ) : event.source === 'asam' ? (
            <AsamBody ev={event as AsamEvent} />
          ) : event.source === 'liveuamap' ? (
            <LiveuamapBody ev={event as LiveuamapEvent} />
          ) : (
            <GdacsBody ev={event as GdacsEvent} />
          )}

          {/* Action row */}
          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3 shrink-0">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to event">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleExternalLink} aria-label="Open source">
              <ExternalLink size={11} />
              <span>SOURCE ↗</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopyCoords} aria-label="Copy coordinates">
              <Copy size={11} />
              <span>{copiedCoords ? 'Copied!' : 'COPY COORDS'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
