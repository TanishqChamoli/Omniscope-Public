import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Copy, ExternalLink, Locate } from 'lucide-react';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { polygonCentroid, polygonAreaKm2, flyToAltitudeForPolygon } from '@/lib/nofly/geo';
import type { NoFlyZone } from '@/lib/nofly/types';

// --- Type presentation helpers ---

type ZoneCategory = NoFlyZone['type'];

function typeChip(type: ZoneCategory): { emoji: string; label: string; className: string } {
  switch (type) {
    case 'military':
      return { emoji: '🔴', label: 'MILITARY', className: 'border-red-500/40 bg-red-500/10 text-red-400' };
    case 'political':
      return { emoji: '🟡', label: 'POLITICAL', className: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-400' };
    case 'temporary':
      return { emoji: '🟠', label: 'TFR (Temporary)', className: 'border-orange-500/40 bg-orange-500/10 text-orange-400' };
    case 'civilian':
      return { emoji: '🔵', label: 'CIVILIAN', className: 'border-blue-500/40 bg-blue-500/10 text-blue-400' };
  }
}

function severityLabel(severity: number): string {
  switch (severity) {
    case 5: return 'PROHIBITED';
    case 4: return 'RESTRICTED';
    case 3: return 'WARNING';
    case 2: return 'ADVISORY';
    case 1: return 'INFORMATIONAL';
    default: return 'UNKNOWN';
  }
}

function severityStyle(severity: number): { text: string; border: string } {
  if (severity >= 5) return { text: 'text-red-400', border: 'border-red-500/40' };
  if (severity >= 4) return { text: 'text-orange-400', border: 'border-orange-500/40' };
  if (severity >= 3) return { text: 'text-yellow-400', border: 'border-yellow-500/40' };
  return { text: 'text-[--text-muted]', border: 'border-[--border-subtle]' };
}

/** Map severity text class to shared DataCard highlight token. */
function severityHighlight(severity: number): 'red' | 'amber' | undefined {
  if (severity >= 5) return 'red';
  if (severity >= 4) return 'amber';
  return undefined;
}

function contextMeaning(type: ZoneCategory): string {
  switch (type) {
    case 'military':
      return 'Active military airspace. Civilian aircraft prohibited without explicit clearance from the controlling agency.';
    case 'political':
      return 'Politically restricted airspace. Often imposed during sensitive events or over sensitive sites.';
    case 'temporary':
      return 'Temporary Flight Restriction — active until expiry. Often imposed for VIP movements, wildfires, or major events.';
    case 'civilian':
      return 'Civilian flight restriction (e.g., over stadiums, prisons, or wildlife reserves).';
  }
}

function formatArea(areaSqKm: number): string {
  if (areaSqKm < 1) return `${(areaSqKm * 1000).toFixed(0)} m²`;
  if (areaSqKm < 100) return `${areaSqKm.toFixed(1)} km²`;
  if (areaSqKm < 10_000) return `${areaSqKm.toFixed(0)} km²`;
  return `${(areaSqKm / 1000).toFixed(1)}k km²`;
}

function ZoneRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This zone is no longer in the current dataset. The TFR may have expired,
        or the data may have been refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function NoFlyInspector() {
  const selectedZoneId = useNoFlyStore((s) => s.selectedZoneId);
  const zones = useNoFlyStore((s) => s.zones);
  const setSelectedZone = useNoFlyStore((s) => s.setSelectedZone);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedId, setCopiedId] = useState(false);

  const zone = useMemo<NoFlyZone | null>(
    () => (selectedZoneId ? zones.find((z) => z.id === selectedZoneId) ?? null : null),
    [selectedZoneId, zones],
  );

  const close = useCallback(() => {
    setSelectedZone(null);
  }, [setSelectedZone]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedZoneId) clearOtherSelections('nofly');
  }, [selectedZoneId]);

  useEffect(() => {
    if (!selectedZoneId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedZoneId, close]);

  useEffect(() => {
    if (!selectedZoneId) return;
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
  }, [selectedZoneId, close]);

  const handleFlyTo = useCallback(() => {
    if (!zone) return;
    const [lat, lon] = polygonCentroid(zone.polygon);
    const altitude = flyToAltitudeForPolygon(zone.polygon);
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: lat, longitude: lon, altitude },
      }),
    );
  }, [zone]);

  const handleCopyId = useCallback(() => {
    if (!zone) return;
    navigator.clipboard
      .writeText(zone.id)
      .then(() => {
        setCopiedId(true);
        setTimeout(() => setCopiedId(false), 2000);
      })
      .catch(() => {});
  }, [zone]);

  const chip = zone ? typeChip(zone.type) : typeChip('civilian');
  const sevStyle = zone ? severityStyle(zone.severity) : severityStyle(1);
  const sevHighlight = zone ? severityHighlight(zone.severity) : undefined;
  const area = zone ? polygonAreaKm2(zone.polygon) : 0;

  return (
    <InspectorShell
      panelKey="nofly-inspector-panel"
      isOpen={!!selectedZoneId}
      panelRef={panelRef}
      ariaLabel="No-fly zone inspector"
      className="border-l-2 border-l-[--accent-amber]"
    >
      {zone === null ? (
        <ZoneRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Ban}
            eyebrow="NO-FLY ZONE"
            accentColor="var(--accent-amber)"
            title={zone.name}
            onClose={close}
          >
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                chip.className,
              )}
            >
              {chip.emoji} {chip.label}
            </span>
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="TYPE"
                primary={zone.type.charAt(0).toUpperCase() + zone.type.slice(1)}
                secondary={zone.source === 'tfr' ? 'FAA TFR' : 'Static zone'}
              />
              <DataCard
                label="SEVERITY"
                primary={severityLabel(zone.severity)}
                secondary={`Level ${zone.severity}/5`}
                highlight={sevHighlight}
                className={sevStyle.border}
              />
              <DataCard
                label="ACTIVATED"
                primary={zone.source === 'tfr' ? 'TFR Active' : 'Permanent'}
                secondary={zone.source === 'tfr' ? 'see NOTAM' : 'Indefinite'}
              />
              <DataCard
                label="EXPIRES"
                primary={zone.source === 'tfr' ? 'See NOTAM' : '—'}
                secondary={zone.source === 'tfr' ? 'check FAA' : 'no expiry'}
              />
              <DataCard label="AREA" primary={formatArea(area)} secondary="approximate" />
              <DataCard
                label="SOURCE"
                primary={zone.source === 'tfr' ? 'FAA TFR' : 'Static DB'}
                secondary={zone.id}
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Description
              </span>
              <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
                <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                  {zone.description}
                </p>
              </div>
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                What this means
              </span>
              <div
                className={cn(
                  'mt-1.5 rounded-sm border bg-[--bg-panel]/40 px-3 py-2',
                  sevStyle.border,
                )}
              >
                <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                  {contextMeaning(zone.type)}
                </p>
              </div>
            </div>
          </div>

          <footer
            className={cn(
              'relative z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3',
              sevStyle.border,
            )}
          >
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to zone">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            {zone.source === 'tfr' && (
              <Button
                variant="outline"
                size="sm"
                onClick={() =>
                  window.open('https://tfr.faa.gov/tfr2/list.html', '_blank', 'noopener,noreferrer')
                }
                aria-label="View NOTAM"
              >
                <ExternalLink size={11} />
                <span>VIEW NOTAM ↗</span>
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={handleCopyId} aria-label="Copy zone ID">
              <Copy size={11} />
              <span>{copiedId ? 'Copied!' : 'COPY ID'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
