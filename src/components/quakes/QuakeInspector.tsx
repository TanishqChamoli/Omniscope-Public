import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Copy, ExternalLink, Locate, Share2 } from 'lucide-react';
import { useQuakesStore } from '@/store/useQuakesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import type { Earthquake } from '@/lib/quakes/types';

// --- Severity color helpers ---

function severityColor(mag: number): string {
  if (mag < 3) return 'text-gray-400';
  if (mag < 5) return 'text-yellow-400';
  if (mag < 6) return 'text-orange-400';
  if (mag < 7) return 'text-red-500';
  return 'text-red-400';
}

/** Magnitude → CSS color value (mirrors {@link severityColor} Tailwind classes) for inline styling. */
function severityColorValue(mag: number): string {
  if (mag < 3) return '#9ca3af'; // gray-400
  if (mag < 5) return '#facc15'; // yellow-400
  if (mag < 6) return '#fb923c'; // orange-400
  if (mag < 7) return '#ef4444'; // red-500
  return '#f87171'; // red-400
}

function severityBorderColor(mag: number): string {
  if (mag < 3) return 'border-gray-500/40';
  if (mag < 5) return 'border-yellow-400/40';
  if (mag < 6) return 'border-orange-400/40';
  if (mag < 7) return 'border-red-500/40';
  return 'border-red-400/40';
}

function severityBgColor(mag: number): string {
  if (mag < 3) return 'bg-gray-500';
  if (mag < 5) return 'bg-yellow-400';
  if (mag < 6) return 'bg-orange-400';
  if (mag < 7) return 'bg-red-500';
  return 'bg-red-400';
}

function alertBadgeStyle(alert: 'green' | 'yellow' | 'orange' | 'red'): { bg: string; text: string; label: string } {
  switch (alert) {
    case 'green': return { bg: 'bg-green-500/20', text: 'text-green-400', label: '🟢 GREEN ALERT' };
    case 'yellow': return { bg: 'bg-yellow-500/20', text: 'text-yellow-400', label: '🟡 YELLOW ALERT' };
    case 'orange': return { bg: 'bg-orange-500/20', text: 'text-orange-400', label: '🟠 ORANGE ALERT' };
    case 'red': return { bg: 'bg-red-500/20', text: 'text-red-400', label: '🔴 RED ALERT' };
  }
}

const SCALE_LABELS: { threshold: number; label: string }[] = [
  { threshold: 0, label: 'Minor' },
  { threshold: 3, label: 'Light' },
  { threshold: 4, label: 'Moderate' },
  { threshold: 5, label: 'Strong' },
  { threshold: 6, label: 'Major' },
  { threshold: 7, label: 'Great' },
];

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function toRad(deg: number): number {
  return deg * (Math.PI / 180);
}

function formatRelativeTime(epochMs: number, now: number): string {
  const diffMs = now - epochMs;
  if (diffMs < 0) return 'just now';
  const seconds = Math.floor(diffMs / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  const remainMins = minutes % 60;
  if (hours < 24) return remainMins > 0 ? `${hours}h ${remainMins}m ago` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h ago`;
}

function formatAbsoluteTime(epochMs: number): string {
  const d = new Date(epochMs);
  return d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
}

function MagnitudeScale({ magnitude }: { magnitude: number }) {
  const maxMag = 9;
  const pct = Math.min((magnitude / maxMag) * 100, 100);

  return (
    <div className="mt-3 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-3 py-2.5">
      <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
        RICHTER SCALE
      </span>
      <div className="relative mt-2 h-2 w-full overflow-hidden rounded-full bg-gray-800">
        <div
          className={cn('h-full rounded-full transition-all', severityBgColor(magnitude))}
          style={{ width: `${pct}%` }}
        />
        {/* Ticks sit at each threshold's true position on the 0–maxMag scale. */}
        {SCALE_LABELS.map((s) =>
          s.threshold === 0 ? null : (
            <div
              key={s.label}
              className="absolute top-0 h-full w-px bg-white/25"
              style={{ left: `${(s.threshold / maxMag) * 100}%` }}
            />
          ),
        )}
        <div
          className="absolute top-0 h-full w-0.5 bg-white"
          style={{ left: `${pct}%` }}
        />
      </div>
      {/* Labels anchor at their magnitude threshold (band start), not equidistant. */}
      <div className="relative mt-1.5 h-3">
        {SCALE_LABELS.map((s) => (
          <span
            key={s.label}
            className={cn(
              'absolute top-0 font-mono text-[8px] uppercase whitespace-nowrap',
              magnitude >= s.threshold ? 'text-[--text-primary]' : 'text-[--text-muted]/50',
            )}
            style={{ left: `${(s.threshold / maxMag) * 100}%` }}
          >
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function TimeDisplay({ epochMs }: { epochMs: number }) {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(interval);
  }, []);

  return (
    <DataCard
      label="TIME"
      primary={formatAbsoluteTime(epochMs)}
      secondary={formatRelativeTime(epochMs, now)}
    />
  );
}

function NearbyQuakes({
  quake,
  quakes,
  onSelect,
}: {
  quake: Earthquake;
  quakes: Earthquake[];
  onSelect: (id: string) => void;
}) {
  const nearby = useMemo(() => {
    return quakes
      .filter((q) => q.id !== quake.id)
      .map((q) => ({
        ...q,
        distanceKm: haversineKm(quake.latitude, quake.longitude, q.latitude, q.longitude),
      }))
      .filter((q) => q.distanceKm <= 500)
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, 8);
  }, [quake, quakes]);

  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(interval);
  }, []);

  if (nearby.length === 0) return null;

  return (
    <div className="mt-3">
      <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
        RECENT QUAKES NEARBY (&lt;500km)
      </span>
      <div className="mt-1.5 space-y-1">
        {nearby.map((q) => (
          <button
            key={q.id}
            onClick={() => onSelect(q.id)}
            className="flex w-full items-center gap-2 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-2 py-1.5 text-left transition-colors hover:border-[--accent-amber]/40 hover:bg-[--bg-panel]/70"
          >
            <span className={cn('font-mono text-xs font-bold', severityColor(q.magnitude))}>
              M{q.magnitude.toFixed(1)}
            </span>
            <span className="flex-1 truncate font-mono text-[10px] text-[--text-muted]">
              {q.place}
            </span>
            <span className="shrink-0 font-mono text-[9px] text-[--text-muted]">
              {Math.round(q.distanceKm)}km · {formatRelativeTime(q.time, now)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ComparableHistory({ quake, quakes }: { quake: Earthquake; quakes: Earthquake[] }) {
  const count = useMemo(() => {
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    return quakes.filter(
      (q) =>
        q.id !== quake.id &&
        q.time >= dayAgo &&
        Math.abs(q.magnitude - quake.magnitude) <= 0.5,
    ).length;
  }, [quake, quakes]);

  if (count === 0) return null;

  return (
    <div className="mt-3 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
      <span className="font-mono text-[10px] text-[--text-muted]">
        <span className="font-semibold text-[--text-primary]">{count}</span> similar magnitude event{count !== 1 ? 's' : ''} in last 24h (±0.5 M)
      </span>
    </div>
  );
}

function QuakeRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12">
      <div className="h-2 w-2 animate-pulse rounded-full bg-orange-400" />
      <p className="font-mono text-sm text-orange-400">QUAKE NOT IN VIEW</p>
      <p className="text-center font-mono text-[10px] text-[--text-muted]">
        Quake no longer in current window.
        <br />
        Data may have been refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function QuakeInspector() {
  const selectedQuakeId = useQuakesStore((s) => s.selectedQuakeId);
  const quakes = useQuakesStore((s) => s.quakes);
  const setSelectedQuake = useQuakesStore((s) => s.setSelectedQuake);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedId, setCopiedId] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);

  const quake = useMemo(
    () => (selectedQuakeId ? quakes.find((q) => q.id === selectedQuakeId) ?? null : null),
    [selectedQuakeId, quakes],
  );

  const close = useCallback(() => {
    setSelectedQuake(null);
  }, [setSelectedQuake]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedQuakeId) clearOtherSelections('quakes');
  }, [selectedQuakeId]);

  useEffect(() => {
    if (!selectedQuakeId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedQuakeId, close]);

  useEffect(() => {
    if (!selectedQuakeId) return;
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
  }, [selectedQuakeId, close]);

  const handleFlyTo = useCallback(() => {
    if (!quake) return;
    const height = Math.max(quake.depthKm * 5000, 200_000);
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: quake.latitude, longitude: quake.longitude, altitude: height },
      }),
    );
  }, [quake]);

  const handleOpenUsgs = useCallback(() => {
    if (!quake) return;
    window.open(quake.url, '_blank', 'noopener,noreferrer');
  }, [quake]);

  const handleCopyId = useCallback(() => {
    if (!quake) return;
    navigator.clipboard.writeText(quake.id).then(() => {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    });
  }, [quake]);

  const handleShare = useCallback(() => {
    if (!quake) return;
    const url = `${window.location.origin}/?quake=${quake.id}`;
    navigator.clipboard.writeText(url).then(() => {
      setCopiedShare(true);
      setTimeout(() => setCopiedShare(false), 2000);
    });
  }, [quake]);

  const handleSelectNearby = useCallback(
    (id: string) => {
      setSelectedQuake(id);
    },
    [setSelectedQuake],
  );

  const mag = quake?.magnitude ?? 0;

  return (
    <InspectorShell
      panelKey="quake-inspector-panel"
      isOpen={!!selectedQuakeId}
      panelRef={panelRef}
      ariaLabel="Earthquake inspector"
    >
      {quake === null ? (
        <QuakeRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Activity}
            eyebrow="EARTHQUAKE"
            accentColor="var(--accent-red)"
            titleColor={severityColorValue(mag)}
            title={`M ${quake.magnitude.toFixed(1)}`}
            subtitle={quake.place}
            onClose={close}
          >
            {quake.tsunami && (
              <span className="inline-flex items-center gap-1 rounded-sm bg-red-600/80 px-2 py-0.5 font-mono text-[9px] font-bold uppercase text-white">
                ⚠ TSUNAMI
              </span>
            )}
            {quake.alert && (
              <span
                className={cn(
                  'inline-flex items-center rounded-sm px-2 py-0.5 font-mono text-[9px] font-bold uppercase',
                  alertBadgeStyle(quake.alert).bg,
                  alertBadgeStyle(quake.alert).text,
                )}
              >
                {alertBadgeStyle(quake.alert).label}
              </span>
            )}
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            {/* Magnitude display */}
            <div className="mb-3 flex items-baseline gap-2">
              <span
                className={cn(
                  'font-mono text-2xl font-black tracking-tight',
                  severityColor(mag),
                  mag >= 7 && 'animate-pulse',
                )}
              >
                M {quake.magnitude.toFixed(1)}
              </span>
              <span className={cn('font-mono text-sm font-semibold', severityColor(mag))}>
                {mag < 3 ? 'Minor' : mag < 5 ? 'Light' : mag < 6 ? 'Moderate' : mag < 7 ? 'Strong' : 'Major+'}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="DEPTH"
                primary={`${quake.depthKm.toFixed(1)} km`}
                secondary={`${(quake.depthKm * 0.621371).toFixed(1)} mi`}
              />
              <TimeDisplay epochMs={quake.time} />
              <DataCard
                label="POSITION"
                primary={formatLatitude(quake.latitude)}
                secondary={formatLongitude(quake.longitude)}
              />
              <DataCard
                label="TYPE"
                primary={quake.type}
                alert={quake.type !== 'earthquake' ? quake.type : null}
              />
            </div>

            <MagnitudeScale magnitude={quake.magnitude} />
            <ComparableHistory quake={quake} quakes={quakes} />
            <NearbyQuakes
              quake={quake}
              quakes={quakes}
              onSelect={handleSelectNearby}
            />
          </div>

          <footer className={cn('relative z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3', severityBorderColor(mag))}>
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to earthquake">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleOpenUsgs} aria-label="Open USGS event page">
              <ExternalLink size={11} />
              <span>USGS ↗</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopyId} aria-label="Copy event ID">
              <Copy size={11} />
              <span>{copiedId ? 'Copied!' : 'COPY ID'}</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleShare} aria-label="Share event link">
              <Share2 size={11} />
              <span>{copiedShare ? 'Copied!' : 'SHARE'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
