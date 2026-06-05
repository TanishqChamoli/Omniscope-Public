/**
 * TripwirePanel — live readout for the TRIPWIRE crossing monitor.
 *
 * Subscribes to {@link useTripwireStore} (the detectors themselves live in
 * {@link import('./TripwireWatcher').TripwireWatcher} for LIVE mode and
 * {@link import('./PlaybackTripwireWatcher').PlaybackTripwireWatcher} for
 * PLAYBACK mode). Shows the running tally split by entity kind (ship/flight)
 * and by side-direction (left→right / right→left), plus a recent crossings log.
 * Opens whenever a wire is drawn or any crossing has been recorded. Offers
 * reset-counts (keep the wire) and clear-wire actions, and surfaces a note
 * showing which mode (LIVE / PLAYBACK) is currently feeding the tally.
 */

import { Spline, Ship, Plane, Trash2, RotateCcw } from 'lucide-react';
import { InspectorShell, InspectorHeader, DataCard } from '@/components/inspector/shared';
import { Button } from '@/components/ui/button';
import { cardinal8 } from '@/lib/draw';
import { selectDrawEntity } from '@/lib/draw/selectEntity';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useTripwireStore, type Crossing } from '@/store/useTripwireStore';

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour12: false });
}

function directionLabel(c: Crossing): string {
  const arrow = c.direction === 'LR' ? 'L→R' : 'R→L';
  return `${arrow} · ${cardinal8(c.bearingDeg)}`;
}

export function TripwirePanel() {
  const line = useTripwireStore((s) => s.line);
  const crossings = useTripwireStore((s) => s.crossings);
  const totalShip = useTripwireStore((s) => s.totalShip);
  const totalFlight = useTripwireStore((s) => s.totalFlight);
  const totalLR = useTripwireStore((s) => s.totalLR);
  const totalRL = useTripwireStore((s) => s.totalRL);
  const resetCounts = useTripwireStore((s) => s.resetCounts);
  const clearTripwire = useTripwireStore((s) => s.clearTripwire);
  const mode = usePlaybackStore((s) => s.mode);

  const hasLine = !!line && line.length >= 2;
  const total = totalShip + totalFlight;
  const isOpen = hasLine || crossings.length > 0;
  const canModify = hasLine || crossings.length > 0;

  return (
    <InspectorShell panelKey="tripwire-panel" isOpen={isOpen} ariaLabel="Tripwire crossing monitor">
      <InspectorHeader
        icon={Spline}
        eyebrow="TRIPWIRE"
        accentColor="var(--accent-amber)"
        title="Crossing Monitor"
        subtitle={
          hasLine
            ? `${line!.length} vertices · ${total} crossing${total === 1 ? '' : 's'}`
            : 'No active wire'
        }
        onClose={clearTripwire}
      />
      <div className="relative z-10 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {hasLine && (
          <div className="rounded-sm border border-[--accent-cyan]/40 bg-[--accent-cyan]/10 px-2.5 py-1.5 font-mono text-[10px] text-[--accent-cyan]">
            {mode === 'playback'
              ? 'Counting PLAYBACK crossings — tallies as the timeline plays.'
              : 'Counting LIVE crossings in real time.'}
          </div>
        )}

        {hasLine && mode === 'live' && (
          <p className="px-0.5 font-mono text-[10px] leading-snug text-[--text-muted]">
            Detects entities currently loaded in view — pan the globe to monitor other areas.
          </p>
        )}

        <div className="grid grid-cols-3 gap-2">
          <DataCard label="TOTAL" primary={String(total)} highlight="amber" />
          <DataCard label="SHIPS" primary={String(totalShip)} />
          <DataCard label="FLIGHTS" primary={String(totalFlight)} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <DataCard label="LEFT → RIGHT" primary={String(totalLR)} highlight="cyan" />
          <DataCard label="RIGHT → LEFT" primary={String(totalRL)} highlight="cyan" />
        </div>

        <div>
          <div className="mb-1 font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
            Recent crossings
          </div>
          {crossings.length === 0 ? (
            <p className="font-mono text-xs text-[--text-muted]">
              {hasLine ? 'No crossings recorded yet.' : 'Draw a tripwire to begin monitoring.'}
            </p>
          ) : (
            <div className="space-y-1">
              {crossings.slice(0, 30).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() =>
                    selectDrawEntity(
                      {
                        type: c.type,
                        entityId: c.entityId,
                        entityLabel: c.entityLabel,
                        lat: c.lat,
                        lon: c.lon,
                      },
                      { fly: false },
                    )
                  }
                  title={`Select ${c.entityLabel} — highlight & inspect`}
                  className="flex w-full items-center gap-2 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-2.5 py-1.5 text-left font-mono text-xs transition-colors hover:border-[--accent-amber]/50 hover:bg-[--accent-amber]/10 focus:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-amber]/60"
                >
                  {c.type === 'ship' ? (
                    <Ship size={12} className="shrink-0 text-[--accent-cyan]" aria-hidden="true" />
                  ) : (
                    <Plane size={12} className="shrink-0 text-[--accent-amber]" aria-hidden="true" />
                  )}
                  <span className="flex-1 truncate text-[--text-primary]">{c.entityLabel}</span>
                  <span className="shrink-0 text-[--text-muted]">{directionLabel(c)}</span>
                  <span className="shrink-0 tabular-nums text-[--text-muted]">{fmtTime(c.ts)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={resetCounts}
            disabled={!canModify}
            className="flex-1 gap-1.5"
          >
            <RotateCcw size={13} aria-hidden="true" /> Reset counts
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={clearTripwire}
            disabled={!canModify}
            className="flex-1 gap-1.5"
          >
            <Trash2 size={13} aria-hidden="true" /> Clear wire
          </Button>
        </div>
      </div>
    </InspectorShell>
  );
}
