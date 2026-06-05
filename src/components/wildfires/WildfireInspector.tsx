import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Flame, Locate } from 'lucide-react';
import { useWildfiresStore, filterByConfidence } from '@/store/useWildfiresStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import type { Wildfire, FireConfidence } from '@/lib/wildfires/types';

// --- FRP intensity classification ---

type FrpIntensity = 'low' | 'moderate' | 'high' | 'extreme';

function classifyFrp(frp: number): FrpIntensity {
  if (frp >= 500) return 'extreme';
  if (frp >= 100) return 'high';
  if (frp >= 10) return 'moderate';
  return 'low';
}

interface IntensityStyle {
  label: string;
  text: string;
  border: string;
  bg: string;
}

function intensityStyle(intensity: FrpIntensity): IntensityStyle {
  switch (intensity) {
    case 'low':
      return { label: 'LOW', text: 'text-yellow-400', border: 'border-yellow-400/40', bg: 'bg-yellow-400/10' };
    case 'moderate':
      return { label: 'MODERATE', text: 'text-orange-400', border: 'border-orange-400/40', bg: 'bg-orange-400/10' };
    case 'high':
      return { label: 'HIGH', text: 'text-red-500', border: 'border-red-500/40', bg: 'bg-red-500/10' };
    case 'extreme':
      return { label: 'EXTREME', text: 'text-red-400', border: 'border-red-400/50', bg: 'bg-red-400/15' };
  }
}

/** Map FRP intensity to shared DataCard highlight token. */
function intensityHighlight(intensity: FrpIntensity): 'amber' | 'red' | undefined {
  if (intensity === 'high' || intensity === 'extreme') return 'red';
  if (intensity === 'moderate') return 'amber';
  return undefined;
}

function intensityMeaning(intensity: FrpIntensity): string {
  switch (intensity) {
    case 'low':
      return 'Possibly a small fire, controlled burn, or industrial heat source.';
    case 'moderate':
      return 'Active fire detected. Likely visible from the ground in this area.';
    case 'high':
      return 'Significant active fire. Major heat signature — wildfire, structure fire, or large industrial event.';
    case 'extreme':
      return 'Massive heat signature. Almost always a major active wildfire or industrial disaster.';
  }
}

function confidenceBadge(confidence: FireConfidence): { label: string; className: string } {
  switch (confidence) {
    case 'low':
      return { label: 'LOW', className: 'border-gray-500/40 bg-gray-500/10 text-gray-400' };
    case 'nominal':
      return { label: 'NOMINAL', className: 'border-yellow-500/40 bg-yellow-500/10 text-yellow-400' };
    case 'high':
      return { label: 'HIGH', className: 'border-red-500/40 bg-red-500/10 text-red-400' };
  }
}

function formatRelativeTime(date: Date): string {
  const diffMs = Date.now() - date.getTime();
  const diffMin = Math.floor(diffMs / 60_000);
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const hours = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  if (hours < 24) return `${hours}h ${mins}m ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h ago`;
}

function formatSatelliteName(satellite: string, instrument: string): string {
  const sat = satellite.trim();
  const inst = instrument.trim();
  if (inst === 'MODIS') {
    if (sat === 'Terra') return 'MODIS/Terra';
    if (sat === 'Aqua') return 'MODIS/Aqua';
    return `MODIS/${sat}`;
  }
  if (inst === 'VIIRS') {
    if (sat === 'N20' || sat === 'NOAA-20') return 'VIIRS/NOAA-20';
    if (sat === 'NPP' || sat === 'N') return 'VIIRS/SNPP';
    if (sat === 'N21' || sat === 'NOAA-21') return 'VIIRS/NOAA-21';
    return `VIIRS/${sat}`;
  }
  return `${inst}/${sat}`;
}

function FireRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This fire is no longer in the current dataset. It may have been
        extinguished, or the data may have been refreshed.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function WildfireInspector() {
  const selectedFireIndex = useWildfiresStore((s) => s.selectedFireIndex);
  const wildfires = useWildfiresStore((s) => s.wildfires);
  const confidenceFilter = useWildfiresStore((s) => s.confidenceFilter);
  const setSelectedFire = useWildfiresStore((s) => s.setSelectedFire);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);

  const fire = useMemo<Wildfire | null>(() => {
    if (selectedFireIndex === null) return null;
    const filtered = filterByConfidence(wildfires, confidenceFilter);
    return filtered[selectedFireIndex] ?? null;
  }, [selectedFireIndex, wildfires, confidenceFilter]);

  const close = useCallback(() => {
    setSelectedFire(null);
  }, [setSelectedFire]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedFireIndex !== null) clearOtherSelections('wildfires');
  }, [selectedFireIndex]);

  useEffect(() => {
    if (selectedFireIndex === null) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedFireIndex, close]);

  useEffect(() => {
    if (selectedFireIndex === null) return;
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
  }, [selectedFireIndex, close]);

  const handleFlyTo = useCallback(() => {
    if (!fire) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: fire.latitude, longitude: fire.longitude, altitude: 80_000 },
      }),
    );
  }, [fire]);

  const handleNasaWorldview = useCallback(() => {
    if (!fire) return;
    const isoDate = fire.acquired.toISOString().split('T')[0];
    const lat = fire.latitude;
    const lon = fire.longitude;
    const extent = 2;
    const v = `${lon - extent},${lat - extent},${lon + extent},${lat + extent}`;
    const url = `https://worldview.earthdata.nasa.gov/?v=${v}&l=Reference_Labels(hidden),Reference_Features(hidden),Coastlines,VIIRS_NOAA20_Thermal_Anomalies_375m_Day,VIIRS_NOAA20_Thermal_Anomalies_375m_Night&t=${isoDate}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [fire]);

  const handleCopyCoords = useCallback(() => {
    if (!fire) return;
    navigator.clipboard
      .writeText(`${fire.latitude.toFixed(4)}, ${fire.longitude.toFixed(4)}`)
      .then(() => {
        setCopiedCoords(true);
        setTimeout(() => setCopiedCoords(false), 2000);
      })
      .catch(() => {});
  }, [fire]);

  const intensity = fire ? classifyFrp(fire.frp) : 'low';
  const style = intensityStyle(intensity);
  const highlight = intensityHighlight(intensity);
  const badge = fire ? confidenceBadge(fire.confidence) : confidenceBadge('low');

  return (
    <InspectorShell
      panelKey="wildfire-inspector-panel"
      isOpen={selectedFireIndex !== null}
      panelRef={panelRef}
      ariaLabel="Wildfire inspector"
      className="border-l-2 border-l-[--accent-orange]"
    >
      {fire === null ? (
        <FireRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Flame}
            eyebrow="ACTIVE FIRE"
            accentColor="var(--accent-orange)"
            title="🔥 Active Fire"
            onClose={close}
          >
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider',
                badge.className,
              )}
            >
              {badge.label} CONFIDENCE
            </span>
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="FRP"
                primary={`${fire.frp.toFixed(1)} kW`}
                secondary={style.label}
                highlight={highlight}
                className={cn(style.border, style.bg)}
              />
              <DataCard
                label="BRIGHTNESS"
                primary={`${fire.brightness.toFixed(1)} K`}
                secondary="satellite temp"
              />
              <DataCard
                label="DETECTED"
                primary={fire.acquired.toISOString().replace('T', ' ').slice(0, 16) + ' UTC'}
                secondary={formatRelativeTime(fire.acquired)}
              />
              <DataCard
                label="POSITION"
                primary={formatLatitude(fire.latitude)}
                secondary={formatLongitude(fire.longitude)}
              />
              <DataCard
                label="SATELLITE"
                primary={formatSatelliteName(fire.satellite, fire.instrument)}
                secondary={`${fire.instrument} sensor`}
              />
              <DataCard
                label="DAY/NIGHT"
                primary={fire.daynight === 'D' ? '☀️ Day' : '🌙 Night'}
                secondary={fire.daynight === 'D' ? 'daytime pass' : 'nighttime pass'}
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
                  {intensityMeaning(intensity)}
                </p>
              </div>
              <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                Thermal anomalies are detected by NASA&apos;s FIRMS (Fire Information for Resource Management System) using satellite-mounted sensors. Data is typically 3-6 hours old.
              </p>
            </div>
          </div>

          <footer
            className={cn(
              'relative z-10 flex flex-wrap items-center gap-2 border-t px-4 py-3',
              style.border,
            )}
          >
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to fire">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleNasaWorldview} aria-label="Open NASA Worldview">
              <ExternalLink size={11} />
              <span>NASA WORLDVIEW ↗</span>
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
