import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Locate, Rocket } from 'lucide-react';
import { useLaunchesStore } from '@/store/useLaunchesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { type Launch, formatCountdown, isUpcoming, statusMeta } from '@/lib/launches/types';

// --- Helpers ---

/** Format a launch's net time as an absolute UTC date-time, or a TBD note. */
function formatNet(launch: Launch): string {
  if (launch.netMs === null) return 'Date to be determined';
  return new Date(launch.netMs).toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  });
}

function LaunchRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This launch is no longer in the current schedule. The manifest may have
        been refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function LaunchInspector() {
  const selectedLaunchId = useLaunchesStore((s) => s.selectedLaunchId);
  const launches = useLaunchesStore((s) => s.launches);
  const setSelectedLaunch = useLaunchesStore((s) => s.setSelectedLaunch);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  // Live-ticking "now" so the countdown stays current while the panel is open.
  const [nowMs, setNowMs] = useState(() => Date.now());

  const launch = useMemo<Launch | null>(
    () =>
      selectedLaunchId
        ? launches.find((l) => l.id === selectedLaunchId) ?? null
        : null,
    [selectedLaunchId, launches],
  );

  const close = useCallback(() => {
    setSelectedLaunch(null);
  }, [setSelectedLaunch]);

  // Reset the broken-image guard whenever the selection changes.
  useEffect(() => {
    setImageFailed(false);
  }, [selectedLaunchId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedLaunchId) clearOtherSelections('launches');
  }, [selectedLaunchId]);

  // Tick the countdown once a minute while a launch is selected.
  useEffect(() => {
    if (!selectedLaunchId) return;
    setNowMs(Date.now());
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, [selectedLaunchId]);

  useEffect(() => {
    if (!selectedLaunchId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedLaunchId, close]);

  useEffect(() => {
    if (!selectedLaunchId) return;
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
  }, [selectedLaunchId, close]);

  const handleFlyTo = useCallback(() => {
    if (!launch) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: launch.padLat, longitude: launch.padLon, altitude: 250_000 },
      }),
    );
  }, [launch]);

  const handleCopyCoords = useCallback(() => {
    if (!launch) return;
    navigator.clipboard
      .writeText(`${launch.padLat.toFixed(4)}, ${launch.padLon.toFixed(4)}`)
      .then(() => {
        setCopiedCoords(true);
        setTimeout(() => setCopiedCoords(false), 2000);
      })
      .catch(() => {});
  }, [launch]);

  const meta = launch ? statusMeta(launch.statusCategory) : statusMeta('other');
  const countdown = launch ? formatCountdown(launch.netMs, nowMs) : '';
  const upcoming = launch ? isUpcoming(launch.netMs, nowMs) : false;

  return (
    <InspectorShell
      panelKey="launch-inspector-panel"
      isOpen={!!selectedLaunchId}
      panelRef={panelRef}
      ariaLabel="Launch inspector"
    >
      {launch === null ? (
        <LaunchRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Rocket}
            eyebrow="SPACE LAUNCH"
            accentColor={meta.color}
            title={launch.name ?? 'Unnamed launch'}
            subtitle={launch.provider ?? undefined}
            onClose={close}
          >
            <span
              className="inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider"
              style={{ borderColor: `${meta.color}66`, color: meta.color }}
            >
              <span
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: meta.color }}
              />
              {launch.status.name ?? meta.label}
            </span>
            <span
              className={cn(
                'inline-flex items-center rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider tabular-nums',
                upcoming
                  ? 'border-[--accent-cyan]/40 bg-[--accent-cyan]/10 text-[--accent-cyan]'
                  : 'border-[--border-subtle] text-[--text-muted]',
              )}
            >
              {countdown}
            </span>
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            {launch.image && !imageFailed && (
              <div className="mb-3 overflow-hidden rounded-sm border border-[--border-subtle]">
                <img
                  src={launch.image}
                  alt={launch.name ?? 'Launch'}
                  loading="lazy"
                  onError={() => setImageFailed(true)}
                  className="h-32 w-full object-cover"
                />
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <DataCard label="LAUNCH (NET)" primary={countdown} secondary={formatNet(launch)} className="col-span-2" />
              <DataCard label="PROVIDER" primary={launch.provider ?? '—'} />
              <DataCard label="ORBIT" primary={launch.orbit ?? '—'} />
              <DataCard label="PAD" primary={launch.padName ?? '—'} className="col-span-2" />
              <DataCard
                label="POSITION"
                primary={formatLatitude(launch.padLat)}
                secondary={formatLongitude(launch.padLon)}
                className="col-span-2"
              />
            </div>

            {(launch.missionName || launch.missionType) && (
              <div className="mt-3">
                <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                  Mission
                </span>
                <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
                  <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                    {launch.missionName ?? 'Unnamed mission'}
                  </p>
                  {launch.missionType && (
                    <p className="mt-0.5 font-mono text-[10px] text-[--text-muted]">
                      {launch.missionType}
                    </p>
                  )}
                </div>
              </div>
            )}

            <p className="mt-3 font-mono text-[10px] leading-relaxed text-[--text-muted]/70">
              Launch schedule from The Space Devs' Launch Library 2. Times (NET —
              "no earlier than") are provisional and slip frequently; refreshed
              every ~15 minutes.
            </p>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3 shrink-0">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to launch pad">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopyCoords} aria-label="Copy pad coordinates">
              <Copy size={11} />
              <span>{copiedCoords ? 'Copied!' : 'COPY COORDS'}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                window.open('https://thespacedevs.com/', '_blank', 'noopener,noreferrer')
              }
              aria-label="Open data source"
            >
              <ExternalLink size={11} />
              <span>SOURCE ↗</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
