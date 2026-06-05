import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CloudLightning, Copy, ExternalLink, Locate } from 'lucide-react';
import { useNwsStore } from '@/store/useNwsStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { type NwsAlert, type NwsSeverity, SEVERITY_META } from '@/lib/nws/types';

const NWS_HOME = 'https://www.weather.gov/';

const ABOUT_NWS =
  'Active alerts from the US National Weather Service (api.weather.gov), following the Common Alerting Protocol. Severity, urgency and certainty are CAP fields; the highlighted polygon is the alert area.';

/** Absolute UTC timestamp, e.g. `2026-06-02 18:41 UTC`. */
function formatUtc(date: Date): string {
  return `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Coarse relative time for an expiry instant (positive = future). */
function formatRelative(date: Date, now: number): string {
  const diffMs = date.getTime() - now;
  const abs = Math.abs(diffMs);
  const suffix = diffMs >= 0 ? 'from now' : 'ago';
  const minutes = Math.floor(abs / 60_000);
  if (minutes < 60) return `${minutes}m ${suffix}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${suffix}`;
  const days = Math.floor(hours / 24);
  return `${days}d ${suffix}`;
}

/** Centroid of a flat `[lon, lat, …]` ring, or null when degenerate. */
function ringCentroid(ring: number[]): { lat: number; lon: number } | null {
  let sumLon = 0;
  let sumLat = 0;
  let n = 0;
  for (let i = 0; i + 1 < ring.length; i += 2) {
    const lon = ring[i];
    const lat = ring[i + 1];
    if (lon === undefined || lat === undefined) continue;
    sumLon += lon;
    sumLat += lat;
    n += 1;
  }
  if (n === 0) return null;
  return { lat: sumLat / n, lon: sumLon / n };
}

/** Severity → DataCard highlight accent. */
function severityHighlight(severity: NwsSeverity): 'red' | 'amber' | 'green' | undefined {
  switch (severity) {
    case 'Extreme':
    case 'Severe':
      return 'red';
    case 'Moderate':
      return 'amber';
    case 'Minor':
      return 'green';
    case 'Unknown':
      return undefined;
  }
}

function NwsRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This alert is no longer active. The NWS feed may have been refreshed or
        the alert expired.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function NwsInspector() {
  const selectedAlertId = useNwsStore((s) => s.selectedAlertId);
  const alerts = useNwsStore((s) => s.alerts);
  const setSelectedAlertId = useNwsStore((s) => s.setSelectedAlertId);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const alert = useMemo<NwsAlert | null>(
    () => (selectedAlertId ? alerts.find((a) => a.id === selectedAlertId) ?? null : null),
    [selectedAlertId, alerts],
  );

  const centroid = useMemo(() => {
    const ring = alert?.rings[0];
    return ring ? ringCentroid(ring) : null;
  }, [alert]);

  const close = useCallback(() => {
    setSelectedAlertId(null);
  }, [setSelectedAlertId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedAlertId) clearOtherSelections('nws');
  }, [selectedAlertId]);

  // Keep the relative expiry fresh while the panel is open.
  useEffect(() => {
    if (!selectedAlertId) return;
    const interval = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, [selectedAlertId]);

  useEffect(() => {
    if (!selectedAlertId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedAlertId, close]);

  useEffect(() => {
    if (!selectedAlertId) return;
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
  }, [selectedAlertId, close]);

  const handleFlyTo = useCallback(() => {
    if (!centroid) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: {
          latitude: centroid.lat,
          longitude: centroid.lon,
          altitude: 500_000,
        },
      }),
    );
  }, [centroid]);

  const handleOpenSource = useCallback(() => {
    if (!alert) return;
    const url = alert.id.startsWith('urn:')
      ? `https://api.weather.gov/alerts/${encodeURIComponent(alert.id)}`
      : NWS_HOME;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [alert]);

  const handleCopyCoords = useCallback(() => {
    if (!centroid) return;
    navigator.clipboard
      .writeText(`${centroid.lat.toFixed(4)}, ${centroid.lon.toFixed(4)}`)
      .then(() => {
        setCopiedCoords(true);
        setTimeout(() => setCopiedCoords(false), 2000);
      })
      .catch(() => {});
  }, [centroid]);

  const meta = alert ? SEVERITY_META[alert.severity] : null;

  return (
    <InspectorShell
      panelKey="nws-inspector-panel"
      isOpen={!!selectedAlertId}
      panelRef={panelRef}
      ariaLabel="Weather alert inspector"
    >
      {alert === null || meta === null ? (
        <NwsRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={CloudLightning}
            eyebrow="WEATHER ALERT"
            accentColor={meta.color}
            title={alert.event}
            subtitle={alert.headline ?? alert.areaDesc}
            onClose={close}
          >
            <span
              className="inline-flex items-center rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider"
              style={{
                borderColor: `${meta.color}66`,
                backgroundColor: `${meta.color}1a`,
                color: meta.color,
              }}
            >
              {meta.label}
            </span>
            {alert.urgency && (
              <span className="inline-flex items-center rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[--text-muted]">
                {alert.urgency}
              </span>
            )}
            {alert.status && alert.status !== 'Actual' && (
              <span className="inline-flex items-center rounded-sm border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-amber-400">
                {alert.status}
              </span>
            )}
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="SEVERITY"
                primary={meta.label}
                highlight={severityHighlight(alert.severity)}
              />
              <DataCard label="CERTAINTY" primary={alert.certainty || '—'} />
              <DataCard
                label="EFFECTIVE"
                primary={alert.effective ? formatUtc(alert.effective) : '—'}
              />
              <DataCard
                label="EXPIRES"
                primary={alert.expires ? formatUtc(alert.expires) : '—'}
                secondary={alert.expires ? formatRelative(alert.expires, now) : undefined}
              />
              {centroid && (
                <DataCard
                  label="CENTROID"
                  primary={formatLatitude(centroid.lat)}
                  secondary={formatLongitude(centroid.lon)}
                />
              )}
              <DataCard
                label="URGENCY"
                primary={alert.urgency || '—'}
                className={centroid ? undefined : 'col-span-2'}
              />
              <DataCard label="AREA" primary={alert.areaDesc || '—'} className="col-span-2" />
            </div>

            {alert.description && (
              <div className="mt-3">
                <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                  Details
                </span>
                <div
                  className="mt-1.5 rounded-sm border bg-[--bg-panel]/40 px-3 py-2"
                  style={{ borderColor: `${meta.color}40` }}
                >
                  <p className="whitespace-pre-line font-mono text-[11px] leading-relaxed text-[--text-primary]">
                    {alert.description.length > 800
                      ? `${alert.description.slice(0, 800)}…`
                      : alert.description}
                  </p>
                </div>
              </div>
            )}

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About NWS alerts
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_NWS}
              </p>
            </div>
          </div>

          <footer
            className="relative z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3 shrink-0"
            style={{ borderColor: `${meta.color}40` }}
          >
            <Button
              variant="outline"
              size="sm"
              onClick={handleFlyTo}
              disabled={!centroid}
              aria-label="Fly to alert area"
            >
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleOpenSource} aria-label="Open NWS source">
              <ExternalLink size={11} />
              <span>NWS ↗</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleCopyCoords}
              disabled={!centroid}
              aria-label="Copy coordinates"
            >
              <Copy size={11} />
              <span>{copiedCoords ? 'Copied!' : 'COPY COORDS'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
