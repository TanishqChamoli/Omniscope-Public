/**
 * GeofencePanel — live readout for the GEOFENCE zone-watch + choke-point monitors.
 *
 * Subscribes to {@link useGeofenceStore} (the detector itself lives in
 * {@link import('./GeofenceWatcher').GeofenceWatcher}). Surfaces, per active zone,
 * the current head-count (ships / flights split) and the longest-dwelling
 * occupants, plus an aggregate summary, a rolling entry/exit log, a per-zone
 * "alert on entry" toggle (with a transient toast), and one-tap toggles for the
 * five bundled choke-point presets.
 *
 * Opens whenever a zone exists, any event has been logged, or the Geofence draw
 * tool is active (so the choke-point toggles + draw hint are reachable before the
 * first zone is drawn). Counting runs in both LIVE and PLAYBACK modes — a badge
 * shows which clock is feeding the counts.
 */

import { useEffect, useState } from 'react';
import { Hexagon, Ship, Plane, Trash2, RotateCcw, Bell, BellOff, Timer, LogIn, LogOut } from 'lucide-react';
import { InspectorShell, InspectorHeader, DataCard } from '@/components/inspector/shared';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { CHOKEPOINT_PRESETS } from '@/lib/draw/chokepoints';
import { countByType, longestDwell } from '@/lib/draw/geofence';
import { selectDrawEntity } from '@/lib/draw/selectEntity';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useDrawStore } from '@/store/useDrawStore';
import {
  useGeofenceStore,
  type Geofence,
  type GeofenceEvent,
} from '@/store/useGeofenceStore';

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour12: false });
}

function fmtDwell(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

/** Ticking clock (1 Hz) so dwell durations advance while the panel is open. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
}

function ZoneCard({ zone, now }: { zone: Geofence; now: number }) {
  const toggleAlert = useGeofenceStore((s) => s.toggleAlert);
  const resetCounts = useGeofenceStore((s) => s.resetCounts);
  const removeZone = useGeofenceStore((s) => s.removeZone);

  const counts = countByType(zone.members);
  const dwellers = longestDwell(zone.members, now, 3);
  const accent = zone.source === 'chokepoint' ? 'var(--accent-cyan)' : 'var(--accent-amber)';

  return (
    <div className="rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-2.5 py-2">
      <div className="flex items-center gap-2">
        <span
          className="inline-block h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: accent }}
          aria-hidden="true"
        />
        <span className="flex-1 truncate font-mono text-xs font-semibold text-[--text-primary]">
          {zone.name}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] text-[--text-muted]">
          <Ship size={11} className="text-[--accent-cyan]" aria-hidden="true" />
          <span className="tabular-nums text-[--text-primary]">{counts.ship}</span>
          <Plane size={11} className="ml-1 text-[--accent-amber]" aria-hidden="true" />
          <span className="tabular-nums text-[--text-primary]">{counts.flight}</span>
        </span>
        <button
          onClick={() => toggleAlert(zone.id)}
          aria-pressed={zone.alertOnEntry}
          title={zone.alertOnEntry ? 'Alerting on entry' : 'Alert on entry'}
          className={cn(
            'flex h-6 w-6 items-center justify-center rounded-sm transition-colors',
            zone.alertOnEntry
              ? 'bg-[--accent-amber]/20 text-[--accent-amber]'
              : 'text-[--text-muted] hover:text-[--text-primary]',
          )}
        >
          {zone.alertOnEntry ? <Bell size={12} /> : <BellOff size={12} />}
        </button>
        <button
          onClick={() => resetCounts(zone.id)}
          title="Reset this zone's counts"
          className="flex h-6 w-6 items-center justify-center rounded-sm text-[--text-muted] transition-colors hover:text-[--text-primary]"
        >
          <RotateCcw size={12} />
        </button>
        <button
          onClick={() => removeZone(zone.id)}
          title="Remove zone"
          className="flex h-6 w-6 items-center justify-center rounded-sm text-[--text-muted] transition-colors hover:text-[--accent-red]"
        >
          <Trash2 size={12} />
        </button>
      </div>

      <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-[--text-muted]">
        <span>
          {counts.total} inside · {zone.totalEntries} in / {zone.totalExits} out
        </span>
        {zone.source === 'chokepoint' && (
          <span className="rounded-sm bg-[--accent-cyan]/15 px-1.5 py-0.5 text-[--accent-cyan]">
            CHOKE-POINT
          </span>
        )}
      </div>

      {dwellers.length > 0 && (
        <div className="mt-1.5 space-y-0.5">
          {dwellers.map((d) => (
            <button
              key={d.entityId}
              type="button"
              onClick={() =>
                selectDrawEntity(
                  {
                    type: d.type,
                    entityId: d.entityId,
                    entityLabel: d.entityLabel,
                    lat: d.lat,
                    lon: d.lon,
                  },
                  { fly: false },
                )
              }
              title={`Select ${d.entityLabel} — highlight & inspect`}
              className="flex w-full items-center gap-1.5 rounded-sm px-0.5 py-0.5 text-left font-mono text-[10px] text-[--text-muted] transition-colors hover:bg-[--accent-amber]/10 hover:text-[--text-primary] focus:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-amber]/50"
            >
              <Timer size={10} className="shrink-0 text-[--accent-cyan]" aria-hidden="true" />
              <span className="flex-1 truncate text-[--text-primary]">{d.entityLabel}</span>
              <span className="shrink-0 tabular-nums">{fmtDwell(d.dwellMs)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function EventRow({ ev }: { ev: GeofenceEvent }) {
  const isEntry = ev.kind === 'entry';
  return (
    <button
      type="button"
      onClick={() =>
        selectDrawEntity(
          {
            type: ev.type,
            entityId: ev.entityId,
            entityLabel: ev.entityLabel,
            lat: ev.lat,
            lon: ev.lon,
          },
          { fly: false },
        )
      }
      title={`Select ${ev.entityLabel} — highlight & inspect`}
      className="flex w-full items-center gap-2 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-2.5 py-1.5 text-left font-mono text-xs transition-colors hover:border-[--accent-amber]/50 hover:bg-[--accent-amber]/10 focus:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-amber]/60"
    >
      {isEntry ? (
        <LogIn size={12} className="shrink-0 text-[--accent-green]" aria-hidden="true" />
      ) : (
        <LogOut size={12} className="shrink-0 text-[--text-muted]" aria-hidden="true" />
      )}
      {ev.type === 'ship' ? (
        <Ship size={11} className="shrink-0 text-[--accent-cyan]" aria-hidden="true" />
      ) : (
        <Plane size={11} className="shrink-0 text-[--accent-amber]" aria-hidden="true" />
      )}
      <span className="flex-1 truncate text-[--text-primary]">{ev.entityLabel}</span>
      <span className="shrink-0 truncate text-[--text-muted]">{ev.zoneName}</span>
      <span className="shrink-0 tabular-nums text-[--text-muted]">{fmtTime(ev.ts)}</span>
    </button>
  );
}

function AlertToast() {
  const lastAlert = useGeofenceStore((s) => s.lastAlert);
  const dismissAlert = useGeofenceStore((s) => s.dismissAlert);

  useEffect(() => {
    if (!lastAlert) return;
    const id = setTimeout(dismissAlert, 5000);
    return () => clearTimeout(id);
  }, [lastAlert, dismissAlert]);

  if (!lastAlert) return null;

  return (
    <div
      role="alert"
      className="pointer-events-auto fixed left-1/2 top-20 z-[70] -translate-x-1/2 animate-pulse rounded-sm border border-[--accent-amber]/60 bg-[--bg-panel]/95 px-4 py-2 font-mono text-xs text-[--accent-amber] shadow-lg backdrop-blur-md"
    >
      <span className="font-bold uppercase tracking-widest">⚠ Geofence breach</span>
      <span className="ml-2 text-[--text-primary]">
        {lastAlert.entityLabel}
        {lastAlert.count > 1 ? ` +${lastAlert.count - 1}` : ''} entered {lastAlert.zoneName}
      </span>
    </div>
  );
}

export function GeofencePanel() {
  const zones = useGeofenceStore((s) => s.zones);
  const events = useGeofenceStore((s) => s.events);
  const clearAll = useGeofenceStore((s) => s.clearAll);
  const addChokepoint = useGeofenceStore((s) => s.addChokepoint);
  const removeChokepoint = useGeofenceStore((s) => s.removeChokepoint);
  const mode = usePlaybackStore((s) => s.mode);
  const drawMode = useDrawStore((s) => s.mode);
  const setMode = useDrawStore((s) => s.setMode);

  const drawingGeofence = drawMode === 'geofence';
  const isOpen = zones.length > 0 || events.length > 0 || drawingGeofence;
  const now = useNow(isOpen);

  // Aggregate head-count across all zones.
  let aggShip = 0;
  let aggFlight = 0;
  for (const z of zones) {
    const c = countByType(z.members);
    aggShip += c.ship;
    aggFlight += c.flight;
  }
  const aggTotal = aggShip + aggFlight;

  const activePresetIds = new Set(zones.map((z) => z.presetId).filter(Boolean) as string[]);

  const close = () => {
    if (drawingGeofence) setMode('none');
    clearAll();
  };

  return (
    <>
      <InspectorShell panelKey="geofence-panel" isOpen={isOpen} ariaLabel="Geofence zone watch">
        <InspectorHeader
          icon={Hexagon}
          eyebrow="GEOFENCE"
          accentColor="var(--accent-amber)"
          title="Zone Watch"
          subtitle={
            zones.length > 0
              ? `${zones.length} zone${zones.length === 1 ? '' : 's'} · ${aggTotal} inside`
              : 'No active zones'
          }
          onClose={close}
        />
        <div className="relative z-10 flex-1 space-y-3 overflow-y-auto px-4 py-3">
          {mode === 'playback' && (
            <div className="rounded-sm border border-[--accent-cyan]/40 bg-[--accent-cyan]/10 px-2.5 py-1.5 font-mono text-[10px] text-[--accent-cyan]">
              Counting PLAYBACK occupancy — updates as the timeline plays.
            </div>
          )}

          {drawingGeofence && (
            <div className="rounded-sm border border-[--accent-cyan]/40 bg-[--accent-cyan]/10 px-2.5 py-1.5 font-mono text-[10px] text-[--accent-cyan]">
              Click the globe to add zone vertices · double-click or Enter to close the polygon · Esc to cancel
            </div>
          )}

          <div className="grid grid-cols-3 gap-2">
            <DataCard label="INSIDE" primary={String(aggTotal)} highlight="amber" />
            <DataCard label="SHIPS" primary={String(aggShip)} />
            <DataCard label="FLIGHTS" primary={String(aggFlight)} />
          </div>

          {mode === 'live' && zones.length > 0 && (
            <p className="px-0.5 font-mono text-[10px] leading-snug text-[--text-muted]">
              Counts entities currently loaded in view — pan the globe to monitor other areas.
            </p>
          )}

          {/* Choke-point presets */}
          <div>
            <div className="mb-1 font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
              Choke-points
            </div>
            <div className="flex flex-wrap gap-1.5">
              {CHOKEPOINT_PRESETS.map((p) => {
                const active = activePresetIds.has(p.id);
                return (
                  <button
                    key={p.id}
                    onClick={() => (active ? removeChokepoint(p.id) : addChokepoint(p))}
                    aria-pressed={active}
                    title={p.blurb}
                    className={cn(
                      'rounded-sm border px-2 py-1 font-mono text-[10px] uppercase tracking-wide transition-colors',
                      active
                        ? 'border-[--accent-cyan]/60 bg-[--accent-cyan]/15 text-[--accent-cyan]'
                        : 'border-[--border-subtle] text-[--text-muted] hover:border-[--accent-cyan]/40 hover:text-[--text-primary]',
                    )}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Active zones */}
          <div>
            <div className="mb-1 font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
              Active zones
            </div>
            {zones.length === 0 ? (
              <p className="font-mono text-xs text-[--text-muted]">
                Draw a geofence or toggle a choke-point to begin monitoring.
              </p>
            ) : (
              <div className="space-y-1.5">
                {zones.map((z) => (
                  <ZoneCard key={z.id} zone={z} now={now} />
                ))}
              </div>
            )}
          </div>

          {/* Entry / exit log */}
          <div>
            <div className="mb-1 font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
              Entry / exit log
            </div>
            {events.length === 0 ? (
              <p className="font-mono text-xs text-[--text-muted]">No transitions recorded yet.</p>
            ) : (
              <div className="space-y-1">
                {events.slice(0, 30).map((ev) => (
                  <EventRow key={ev.id} ev={ev} />
                ))}
              </div>
            )}
          </div>

          {zones.length > 0 && (
            <Button variant="ghost" size="sm" onClick={clearAll} className="w-full gap-1.5">
              <Trash2 size={13} aria-hidden="true" /> Clear all zones
            </Button>
          )}
        </div>
      </InspectorShell>
      <AlertToast />
    </>
  );
}
