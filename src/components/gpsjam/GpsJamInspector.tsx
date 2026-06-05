import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Copy, ExternalLink, Locate } from 'lucide-react';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import {
  classifyInspectorSeverity,
  hexCenter,
  h3ApproxRadiusKm,
  GPSJAM_H3_RESOLUTION,
  type GpsJamHex,
  type InspectorSeverity,
} from '@/lib/gpsjam/types';

// --- Severity presentation helpers ---

interface SeverityStyle {
  label: string;
  text: string;
  border: string;
  bg: string;
}

function severityStyle(severity: InspectorSeverity): SeverityStyle {
  switch (severity) {
    case 'low':
      return { label: 'LOW', text: 'text-yellow-400', border: 'border-yellow-400/40', bg: 'bg-yellow-400/10' };
    case 'moderate':
      return { label: 'MODERATE', text: 'text-orange-400', border: 'border-orange-400/40', bg: 'bg-orange-400/10' };
    case 'high':
      return { label: 'HIGH', text: 'text-red-500', border: 'border-red-500/40', bg: 'bg-red-500/10' };
    case 'severe':
      return { label: 'SEVERE', text: 'text-red-400', border: 'border-red-400/50', bg: 'bg-red-400/15' };
  }
}

/** Map severity text class to the shared DataCard highlight token. */
function severityHighlight(severity: InspectorSeverity): 'amber' | 'red' | undefined {
  if (severity === 'high' || severity === 'severe') return 'red';
  if (severity === 'moderate') return 'amber';
  return undefined;
}

function severityMeaning(severity: InspectorSeverity): string {
  switch (severity) {
    case 'low':
      return 'A few aircraft reported degraded GPS in this region. Could be normal terrain shadowing or transient interference.';
    case 'moderate':
      return 'Notable cluster of aircraft reporting GPS issues. Possibly active jamming, military exercise, or significant terrain interference.';
    case 'high':
      return 'Substantial GPS interference detected. Often indicates active jamming. Common near conflict zones, military activities, or known jammers.';
    case 'severe':
      return 'Massive interference. Almost always indicates intentional GPS jamming. Pilots in this area are likely operating without GPS.';
  }
}

const COMMON_CONTEXT =
  'GPS jamming hotspots are detected by aggregating reports from commercial aircraft over 24 hours. The data comes from GPSJam.org which analyzes ADS-B receivers worldwide.';

function HexRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This hex is no longer in the current dataset.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function GpsJamInspector() {
  const selectedHexId = useGpsJamStore((s) => s.selectedHexId);
  const hexes = useGpsJamStore((s) => s.hexes);
  const dataDate = useGpsJamStore((s) => s.dataDate);
  const setSelectedHex = useGpsJamStore((s) => s.setSelectedHex);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedId, setCopiedId] = useState(false);

  const hex = useMemo<GpsJamHex | null>(
    () => (selectedHexId ? hexes.find((h) => h.h3Index === selectedHexId) ?? null : null),
    [selectedHexId, hexes],
  );

  const center = useMemo<[number, number]>(
    () => (hex ? hexCenter(hex.boundary) : [0, 0]),
    [hex],
  );

  const close = useCallback(() => {
    setSelectedHex(null);
  }, [setSelectedHex]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedHexId) clearOtherSelections('gpsjam');
  }, [selectedHexId]);

  useEffect(() => {
    if (!selectedHexId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedHexId, close]);

  useEffect(() => {
    if (!selectedHexId) return;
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
  }, [selectedHexId, close]);

  const handleFlyTo = useCallback(() => {
    if (!hex) return;
    const [lat, lon] = center;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: lat, longitude: lon, altitude: 1_200_000 },
      }),
    );
  }, [hex, center]);

  const handleViewOnGpsJam = useCallback(() => {
    if (!hex) return;
    const [lat, lon] = center;
    window.open(
      `https://gpsjam.org/?lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&z=6`,
      '_blank',
      'noopener,noreferrer',
    );
  }, [hex, center]);

  const handleCopyId = useCallback(() => {
    if (!hex) return;
    navigator.clipboard.writeText(hex.h3Index).then(() => {
      setCopiedId(true);
      setTimeout(() => setCopiedId(false), 2000);
    });
  }, [hex]);

  const severity = hex ? classifyInspectorSeverity(hex.badPct) : 'low';
  const style = severityStyle(severity);
  const highlight = severityHighlight(severity);
  const radiusKm = h3ApproxRadiusKm(GPSJAM_H3_RESOLUTION);
  const truncatedId = hex
    ? hex.h3Index.length > 12
      ? `${hex.h3Index.slice(0, 9)}…`
      : hex.h3Index
    : '';

  return (
    <InspectorShell
      panelKey="gpsjam-inspector-panel"
      isOpen={!!selectedHexId}
      panelRef={panelRef}
      ariaLabel="GPS interference inspector"
      className="border-l-2 border-l-[--accent-yellow]"
    >
      {hex === null ? (
        <HexRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={AlertTriangle}
            eyebrow="GPS INTERFERENCE"
            accentColor="var(--accent-yellow)"
            title="GPS Jamming Zone"
            subtitle={truncatedId}
            onClose={close}
          />

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="SEVERITY"
                primary={style.label}
                secondary={`${hex.badPct.toFixed(1)}% bad GPS`}
                highlight={highlight}
                className={cn(style.border, style.bg)}
              />
              <DataCard
                label="BAD %"
                primary={`${hex.badPct.toFixed(1)}%`}
                secondary="aircraft w/ bad GPS"
              />
              <DataCard
                label="HEX SIZE"
                primary={`H3 res ${GPSJAM_H3_RESOLUTION}`}
                secondary={`≈ ${radiusKm}km across`}
              />
              <DataCard
                label="DATE"
                primary={dataDate ?? 'yesterday'}
                secondary="data date (UTC)"
              />
              <DataCard
                label="CENTER"
                primary={formatLatitude(center[0])}
                secondary={formatLongitude(center[1])}
                className="col-span-2"
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                What this means
              </span>
              <div
                className={cn(
                  'mt-1.5 rounded-sm border bg-[--bg-panel]/40 px-3 py-2',
                  style.border,
                )}
              >
                <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                  {severityMeaning(severity)}
                </p>
              </div>
              <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {COMMON_CONTEXT}
              </p>
            </div>
          </div>

          <footer
            className={cn(
              'relative z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3',
              style.border,
            )}
          >
            <Button variant="outline" size="sm" onClick={handleViewOnGpsJam} aria-label="View on GPSJam.org">
              <ExternalLink size={11} />
              <span>VIEW ON GPSJAM ↗</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to interference area">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopyId} aria-label="Copy hex ID">
              <Copy size={11} />
              <span>{copiedId ? 'Copied!' : 'COPY HEX ID'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
