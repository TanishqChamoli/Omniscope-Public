import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Globe2, Locate } from 'lucide-react';
import { useEonetStore } from '@/store/useEonetStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { type EonetEvent, categoryMeta } from '@/lib/eonet/types';

const EONET_HOME = 'https://eonet.gsfc.nasa.gov/';

const ABOUT_EONET =
  'NASA EONET (Earth Observatory Natural Event Tracker) curates ongoing natural events — storms, wildfires, volcanoes, floods, ice — from a range of partner sources. Storm-type events report a chronological track; point events report a single observation.';

/** Absolute UTC timestamp, e.g. `2026-06-02 18:41 UTC`. */
function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Short UTC calendar date, e.g. `2 Jun 2026`. */
function formatShortDate(date: Date): string {
  return date.toLocaleDateString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** Coarse relative age (event granularity is hours/days). */
function formatRelative(date: Date, now: number): string {
  const diffMs = now - date.getTime();
  if (diffMs < 0) return 'just now';
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

function EonetRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This event is no longer in the current dataset. The EONET feed may have
        been refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function EonetInspector() {
  const selectedEventId = useEonetStore((s) => s.selectedEventId);
  const events = useEonetStore((s) => s.events);
  const setSelectedEventId = useEonetStore((s) => s.setSelectedEventId);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const event = useMemo<EonetEvent | null>(
    () => (selectedEventId ? events.find((e) => e.id === selectedEventId) ?? null : null),
    [selectedEventId, events],
  );

  const close = useCallback(() => {
    setSelectedEventId(null);
  }, [setSelectedEventId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedEventId) clearOtherSelections('eonet');
  }, [selectedEventId]);

  // Keep relative timestamps fresh while the panel is open.
  useEffect(() => {
    if (!selectedEventId) return;
    const interval = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, [selectedEventId]);

  useEffect(() => {
    if (!selectedEventId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedEventId, close]);

  useEffect(() => {
    if (!selectedEventId) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const timeout = setTimeout(() => {
      document.addEventListener('mousedown', handler);
    }, 100);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('mousedown', handler);
    };
  }, [selectedEventId, close]);

  const handleFlyTo = useCallback(() => {
    if (!event) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: {
          latitude: event.current.lat,
          longitude: event.current.lon,
          altitude: 600_000,
        },
      }),
    );
  }, [event]);

  const handleOpenSource = useCallback(() => {
    if (!event) return;
    window.open(event.link ?? EONET_HOME, '_blank', 'noopener,noreferrer');
  }, [event]);

  const handleCopyCoords = useCallback(() => {
    if (!event) return;
    navigator.clipboard
      .writeText(`${event.current.lat.toFixed(4)}, ${event.current.lon.toFixed(4)}`)
      .then(() => {
        setCopiedCoords(true);
        setTimeout(() => setCopiedCoords(false), 2000);
      })
      .catch(() => {});
  }, [event]);

  const meta = event ? categoryMeta(event.categoryId) : null;
  const cur = event?.current ?? null;
  const hasTrack = !!event && event.track.length > 1;
  const trackStart = event?.track[0] ?? null;

  return (
    <InspectorShell
      panelKey="eonet-inspector-panel"
      isOpen={!!selectedEventId}
      panelRef={panelRef}
      ariaLabel="Natural event inspector"
    >
      {event === null || meta === null || cur === null ? (
        <EonetRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Globe2}
            eyebrow="NATURAL EVENT"
            accentColor={meta.color}
            title={event.title}
            subtitle={meta.label}
            onClose={close}
          >
            <span
              className="inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider"
              style={{
                borderColor: `${meta.color}66`,
                backgroundColor: `${meta.color}1a`,
                color: meta.color,
              }}
            >
              {meta.emoji} {meta.label}
            </span>
            <span
              className={cn(
                'inline-flex items-center rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                event.closed
                  ? 'border-[--border-subtle] bg-[--bg-panel]/40 text-[--text-muted]'
                  : 'border-green-500/40 bg-green-500/10 text-green-400',
              )}
            >
              {event.closed ? '⚪ CLOSED' : '🟢 ACTIVE'}
            </span>
            {cur.magnitudeValue != null && (
              <span className="inline-flex items-center rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[--text-primary]">
                {cur.magnitudeValue}
                {cur.magnitudeUnit ? ` ${cur.magnitudeUnit}` : ''}
              </span>
            )}
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="CATEGORY" primary={`${meta.emoji} ${meta.label}`} />
              <DataCard
                label="STATUS"
                primary={event.closed ? 'Closed' : 'Active'}
                highlight={event.closed ? undefined : 'green'}
              />
              <DataCard
                label="LATEST OBSERVATION"
                primary={formatUtc(cur.date)}
                secondary={formatRelative(cur.date, now)}
              />
              <DataCard
                label="POSITION"
                primary={formatLatitude(cur.lat)}
                secondary={formatLongitude(cur.lon)}
              />
              {cur.magnitudeValue != null && (
                <DataCard
                  label="MAGNITUDE"
                  primary={`${cur.magnitudeValue}${cur.magnitudeUnit ? ` ${cur.magnitudeUnit}` : ''}`}
                  className="col-span-2"
                />
              )}
              {hasTrack && trackStart && (
                <DataCard
                  label="TRACK"
                  primary={`${event.track.length} observations`}
                  secondary={`${formatShortDate(trackStart.date)} → ${formatShortDate(cur.date)}`}
                  className="col-span-2"
                />
              )}
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About EONET
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_EONET}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3 shrink-0">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to event">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleOpenSource} aria-label="Open EONET source">
              <ExternalLink size={11} />
              <span>EONET ↗</span>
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
