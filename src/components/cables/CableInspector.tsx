import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cable, Copy, ExternalLink, Locate } from 'lucide-react';
import { useCablesStore } from '@/store/useCablesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import type { Cable as CableType } from '@/lib/cables/types';

// --- Optional metadata ---------------------------------------------------
interface CableMeta extends CableType {
  length?: number | null;
  rfs_year?: string | number | null;
  owners?: string | null;
  landingPoints?: Array<{ city?: string | null; country?: string | null }> | null;
  decommissioned?: boolean | null;
}

const EARTH_RADIUS_KM = 6371;
const KM_TO_MILES = 0.621371;

const ABOUT_CABLES =
  "Submarine cables carry over 99% of intercontinental internet traffic. " +
  "The world's ~570 active cables span 1.4 million km combined. Most are " +
  'co-owned by consortia of telecoms and tech companies.';

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

function haversineKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const phi1 = toRadians(lat1);
  const phi2 = toRadians(lat2);
  const dPhi = toRadians(lat2 - lat1);
  const dLambda = toRadians(lon2 - lon1);
  const a =
    Math.sin(dPhi / 2) ** 2 +
    Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

function cableLengthKm(coordinates: number[][][]): number {
  let total = 0;
  for (const segment of coordinates) {
    for (let i = 1; i < segment.length; i++) {
      const a = segment[i - 1]!;
      const b = segment[i]!;
      total += haversineKm(a[0]!, a[1]!, b[0]!, b[1]!);
    }
  }
  return total;
}

interface CableEndpoints {
  start: [number, number] | null;
  end: [number, number] | null;
}

function cableEndpoints(coordinates: number[][][]): CableEndpoints {
  const firstSeg = coordinates.find((s) => s.length > 0);
  let lastSeg: number[][] | undefined;
  for (let i = coordinates.length - 1; i >= 0; i--) {
    if (coordinates[i]!.length > 0) {
      lastSeg = coordinates[i];
      break;
    }
  }
  const startPt = firstSeg?.[0];
  const endPt = lastSeg?.[lastSeg.length - 1];
  return {
    start: startPt ? [startPt[0]!, startPt[1]!] : null,
    end: endPt ? [endPt[0]!, endPt[1]!] : null,
  };
}

interface BoundingBox {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
}

function cableBoundingBox(coordinates: number[][][]): BoundingBox | null {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let seen = false;
  for (const segment of coordinates) {
    for (const point of segment) {
      const lon = point[0]!;
      const lat = point[1]!;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      seen = true;
    }
  }
  return seen ? { minLon, maxLon, minLat, maxLat } : null;
}

function formatCoord(coord: [number, number]): string {
  const [lon, lat] = coord;
  const latH = lat >= 0 ? 'N' : 'S';
  const lonH = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latH}, ${Math.abs(lon).toFixed(2)}°${lonH}`;
}

function landingLabel(
  point: { city?: string | null; country?: string | null } | undefined,
): string | null {
  if (!point) return null;
  const parts = [point.city, point.country].filter(
    (p): p is string => typeof p === 'string' && p.trim().length > 0,
  );
  return parts.length > 0 ? parts.join(', ') : null;
}

interface RfsDisplay {
  primary: string;
  secondary?: string;
}

function formatRfs(rfs: string | number | null | undefined, currentYear: number): RfsDisplay {
  if (rfs === null || rfs === undefined || `${rfs}`.trim() === '') {
    return { primary: 'Unknown' };
  }
  const year = typeof rfs === 'number' ? rfs : parseInt(`${rfs}`.trim(), 10);
  if (!Number.isFinite(year)) return { primary: `${rfs}` };
  if (year > currentYear) return { primary: `Planned (${year})` };
  if (year < 1990) return { primary: 'Legacy', secondary: `${year}` };
  return { primary: `${year}` };
}

function CableRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This cable is no longer in the current dataset. The cable map may have
        been refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function CableInspector() {
  const selectedCableSlug = useCablesStore((s) => s.selectedCableSlug);
  const cables = useCablesStore((s) => s.cables);
  const setSelectedCable = useCablesStore((s) => s.setSelectedCable);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedSlug, setCopiedSlug] = useState(false);
  const [ownersExpanded, setOwnersExpanded] = useState(false);

  const cable = useMemo<CableMeta | null>(
    () =>
      selectedCableSlug
        ? (cables.find((c) => c.id === selectedCableSlug) as CableMeta | undefined) ?? null
        : null,
    [selectedCableSlug, cables],
  );

  const geometry = useMemo(() => {
    if (!cable) return null;
    const lengthKm = cable.length != null && cable.length > 0
      ? cable.length
      : cableLengthKm(cable.coordinates);
    return {
      lengthKm,
      endpoints: cableEndpoints(cable.coordinates),
      segmentCount: cable.coordinates.filter((s) => s.length > 0).length,
      bbox: cableBoundingBox(cable.coordinates),
    };
  }, [cable]);

  const close = useCallback(() => {
    setSelectedCable(null);
  }, [setSelectedCable]);

  useEffect(() => {
    setOwnersExpanded(false);
    setCopiedSlug(false);
  }, [selectedCableSlug]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedCableSlug) clearOtherSelections('cables');
  }, [selectedCableSlug]);

  useEffect(() => {
    if (!selectedCableSlug) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedCableSlug, close]);

  useEffect(() => {
    if (!selectedCableSlug) return;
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
  }, [selectedCableSlug, close]);

  const handleHighlight = useCallback(() => {
    if (!cable || !geometry?.bbox) return;
    const { minLon, maxLon, minLat, maxLat } = geometry.bbox;
    const centerLon = (minLon + maxLon) / 2;
    const centerLat = (minLat + maxLat) / 2;
    const diagonalKm = haversineKm(minLon, minLat, maxLon, maxLat);
    const height = Math.max(diagonalKm * 1000 * 0.9, 250_000);
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: centerLat, longitude: centerLon, height, pitch: -85 },
      }),
    );
  }, [cable, geometry]);

  const handleOpenTeleGeography = useCallback(() => {
    if (!cable) return;
    window.open(
      `https://www.submarinecablemap.com/submarine-cable/${cable.id}`,
      '_blank',
      'noopener,noreferrer',
    );
  }, [cable]);

  const handleCopySlug = useCallback(() => {
    if (!cable) return;
    navigator.clipboard
      .writeText(cable.id)
      .then(() => {
        setCopiedSlug(true);
        setTimeout(() => setCopiedSlug(false), 2000);
      })
      .catch(() => {});
  }, [cable]);

  const currentYear = new Date().getFullYear();
  const rfs = cable ? formatRfs(cable.rfs_year, currentYear) : { primary: 'Unknown' };

  const startLanding = landingLabel(cable?.landingPoints?.[0] ?? undefined);
  const endLanding = landingLabel(
    cable?.landingPoints?.[cable.landingPoints.length - 1] ?? undefined,
  );

  const startLabel = startLanding
    ? startLanding
    : geometry?.endpoints.start
      ? formatCoord(geometry.endpoints.start)
      : 'Unknown';
  const endLabel = endLanding
    ? endLanding
    : geometry?.endpoints.end
      ? formatCoord(geometry.endpoints.end)
      : 'Unknown';

  const lengthKm = geometry?.lengthKm ?? 0;
  const status = cable?.decommissioned ? 'Decommissioned' : 'Active';

  return (
    <InspectorShell
      panelKey="cable-inspector-panel"
      isOpen={!!selectedCableSlug}
      panelRef={panelRef}
      ariaLabel="Submarine cable inspector"
      className="border-l-2 border-l-[--accent-cyan]"
    >
      {cable === null ? (
        <CableRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Cable}
            eyebrow="SUBMARINE CABLE"
            accentColor="var(--accent-cyan)"
            title={cable.name}
            onClose={close}
          />

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="Length"
                primary={`${Math.round(lengthKm).toLocaleString()} km`}
                secondary={`${Math.round(lengthKm * KM_TO_MILES).toLocaleString()} mi`}
              />
              <DataCard
                label="Ready for Service"
                primary={rfs.primary}
                secondary={rfs.secondary}
              />
              <DataCard label="Status" primary={status} />
              <DataCard label="Segments" primary={`${geometry?.segmentCount ?? 0}`} />
              <DataCard
                label="Landing Points"
                primary={startLabel}
                secondary={endLabel}
                className="col-span-2"
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Owners
              </span>
              {cable.owners && cable.owners.trim().length > 0 ? (
                <button
                  type="button"
                  onClick={() => setOwnersExpanded((v) => !v)}
                  aria-expanded={ownersExpanded}
                  className="mt-1.5 block w-full rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 text-left transition-colors hover:border-[--accent-cyan]/40"
                >
                  <span
                    className={cn(
                      'block font-mono text-[11px] leading-relaxed text-[--text-primary]',
                      !ownersExpanded && 'line-clamp-2',
                    )}
                  >
                    {cable.owners}
                  </span>
                  <span className="mt-1 block font-mono text-[9px] uppercase tracking-wider text-[--text-muted]">
                    {ownersExpanded ? '▲ Show less' : '▼ Show all'}
                  </span>
                </button>
              ) : (
                <p className="mt-1.5 font-mono text-[11px] leading-relaxed text-[--text-muted]">
                  Ownership data not available for this cable.
                </p>
              )}
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Route
              </span>
              <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
                <p className="font-mono text-[11px] leading-relaxed text-[--text-primary]">
                  From <span className="text-[--accent-cyan]">{startLabel}</span> to{' '}
                  <span className="text-[--accent-cyan]">{endLabel}</span>
                </p>
                <p className="mt-1 font-mono text-[10px] text-[--text-muted]">
                  {geometry?.segmentCount ?? 0} segment
                  {(geometry?.segmentCount ?? 0) === 1 ? '' : 's'} ·{' '}
                  {cable.totalPoints.toLocaleString()} points
                </p>
              </div>
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About submarine cables
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_CABLES}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button
              variant="outline"
              size="sm"
              onClick={handleHighlight}
              disabled={!geometry?.bbox}
              aria-label="Highlight cable on globe"
            >
              <Locate size={11} />
              <span>HIGHLIGHT ON GLOBE</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleOpenTeleGeography}
              aria-label="Open on TeleGeography submarine cable map"
            >
              <ExternalLink size={11} />
              <span>TELEGEOGRAPHY ↗</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopySlug} aria-label="Copy cable slug">
              <Copy size={11} />
              <span>{copiedSlug ? 'Copied!' : 'COPY SLUG'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
