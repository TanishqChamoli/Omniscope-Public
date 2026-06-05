import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ChevronDown, Copy, ExternalLink, Locate, Radio } from 'lucide-react';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import type { TLEJsonRecord } from '@/lib/satellites/types';
import { loadSatcat, getSatcatEntry, isSatcatLoaded } from '@/lib/satellites/satcat';
import type { SatcatEntry } from '@/lib/satellites/satcat';
import { getOwnerName } from '@/lib/satellites/owner-codes';
import { inferPurpose } from '@/lib/satellites/purpose';
import { footprintRadiusKm } from '@/lib/satellites/footprint';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { CopyButton } from '@/components/inspector/CopyButton';

// --- Constants ---

const FLOATS_PER_SATELLITE = 5;

// --- Types ---

interface SatellitePositionData {
  latitude: number;
  longitude: number;
  altitudeKm: number;
  velocityKmS: number;
}

interface GeoResult {
  region: string;
  detail: string;
}

// --- Reverse geocoding with BigDataCloud (cached) ---

const geoCache = new Map<string, { result: GeoResult; timestamp: number }>();
const GEO_CACHE_TTL_MS = 5 * 60 * 1000;

function roundCoord(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}

function getCacheKey(lat: number, lon: number): string {
  return `${roundCoord(lat, 0)},${roundCoord(lon, 0)}`;
}

function getOfflineRegion(lat: number, lon: number): GeoResult {
  if (lat > 60) return { region: 'Arctic Region', detail: '' };
  if (lat < -60) return { region: 'Antarctic Region', detail: '' };

  if (lon > -30 && lon < 65 && lat > -35 && lat < 72) return { region: 'Africa / Europe', detail: '' };
  if (lon >= 65 && lon < 145 && lat > -10 && lat < 80) return { region: 'Asia', detail: '' };
  if (lon >= 110 && lon < 180 && lat > -50 && lat < -10) return { region: 'Oceania', detail: '' };
  if (lon >= -170 && lon < -30 && lat > -60 && lat < 15) return { region: 'South America', detail: '' };
  if (lon >= -170 && lon < -30 && lat >= 15 && lat < 72) return { region: 'North America', detail: '' };

  if (lon >= -80 && lon < 20) return { region: 'Atlantic Ocean', detail: '' };
  if (lon >= 20 && lon < 100 && lat < 0) return { region: 'Indian Ocean', detail: '' };
  return { region: 'Pacific Ocean', detail: '' };
}

async function reverseGeocode(lat: number, lon: number): Promise<GeoResult> {
  const key = getCacheKey(lat, lon);
  const cached = geoCache.get(key);
  if (cached && Date.now() - cached.timestamp < GEO_CACHE_TTL_MS) {
    return cached.result;
  }

  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const region = data.countryName
      ? `${data.countryName}${data.principalSubdivision ? `, ${data.principalSubdivision}` : ''}`
      : getOfflineRegion(lat, lon).region;
    const detail = data.city || data.locality || '';
    const result: GeoResult = { region, detail };
    geoCache.set(key, { result, timestamp: Date.now() });
    return result;
  } catch {
    const result = getOfflineRegion(lat, lon);
    geoCache.set(key, { result, timestamp: Date.now() });
    return result;
  }
}

// --- Utility functions ---

function formatEpochAge(epochStr: string): { formatted: string; age: string } {
  const date = new Date(epochStr);
  if (isNaN(date.getTime())) return { formatted: '—', age: '' };
  const formatted = date.toISOString().replace('T', ' ').slice(0, 16);
  const diffMs = Date.now() - date.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const hours = Math.floor(diffMs / (1000 * 60 * 60));
  let age: string;
  if (days > 0) age = `${days} day${days > 1 ? 's' : ''} ago`;
  else if (hours > 0) age = `${hours} hr${hours > 1 ? 's' : ''} ago`;
  else age = 'just now';
  return { formatted, age };
}

function formatLaunchAge(dateStr: string): string {
  if (!dateStr) return '—';
  const date = new Date(dateStr);
  if (isNaN(date.getTime())) return dateStr;
  const diffMs = Date.now() - date.getTime();
  const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const years = Math.floor(days / 365);
  const months = Math.floor((days % 365) / 30);
  const formatted = date.toISOString().slice(0, 10);
  if (years > 0) return `${formatted} · ${years}y ${months}mo ago`;
  if (months > 0) return `${formatted} · ${months}mo ago`;
  return `${formatted} · ${days}d ago`;
}

function getStatusInfo(code: string): { label: string } {
  switch (code) {
    case '+': return { label: 'Operational' };
    case '-': return { label: 'Non-operational' };
    case 'P': return { label: 'Partially operational' };
    case 'B': return { label: 'Backup / Standby' };
    case 'S': return { label: 'Spare' };
    case 'X': return { label: 'Extended mission' };
    case 'D': return { label: 'Decayed' };
    default:  return { label: 'Unknown' };
  }
}

function getRcsLabel(rcs: number): string {
  if (rcs <= 0) return '—';
  if (rcs < 0.1) return `Small (${rcs.toFixed(3)} m²)`;
  if (rcs < 1)   return `Medium (${rcs.toFixed(2)} m²)`;
  return `Large (${rcs.toFixed(1)} m²)`;
}

function getObjectTypeIcon(objType: string): string {
  const upper = objType.toUpperCase();
  if (upper.includes('PAYLOAD') || upper === 'PAY') return 'Payload';
  if (upper.includes('ROCKET') || upper === 'R/B') return 'Rocket Body';
  if (upper.includes('DEBRIS') || upper === 'DEB') return 'Debris';
  return objType || 'Unknown';
}

function getPositionForNorad(
  noradId: number,
  positions: Float32Array | null,
  positionCount: number,
): SatellitePositionData | null {
  if (!positions) return null;
  const count = Math.min(positionCount, Math.floor(positions.length / FLOATS_PER_SATELLITE));
  for (let i = 0; i < count; i++) {
    const offset = i * FLOATS_PER_SATELLITE;
    if (positions[offset] === noradId) {
      return {
        longitude: positions[offset + 1]!,
        latitude: positions[offset + 2]!,
        altitudeKm: positions[offset + 3]!,
        velocityKmS: positions[offset + 4]!,
      };
    }
  }
  return null;
}

// --- Sub-components ---

function OrbitalParameter({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between py-1">
      <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
        {label}
      </span>
      <span className="font-mono text-xs text-[--text-primary]">{value}</span>
    </div>
  );
}

function CoverageSection({ position }: { position: SatellitePositionData }) {
  const [geo, setGeo] = useState<GeoResult | null>(null);

  useEffect(() => {
    let cancelled = false;
    reverseGeocode(position.latitude, position.longitude).then((result) => {
      if (!cancelled) setGeo(result);
    });
    return () => { cancelled = true; };
  }, [
    // eslint-disable-next-line react-hooks/exhaustive-deps
    roundCoord(position.latitude, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    roundCoord(position.longitude, 0),
  ]);

  const footprintKm = footprintRadiusKm(position.altitudeKm);
  const regionDisplay = geo?.region ?? getOfflineRegion(position.latitude, position.longitude).region;

  return (
    <div className="mt-3 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-3 py-2.5">
      <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
        CURRENTLY OBSERVING
      </span>
      <div className="mt-1.5 flex items-center gap-2">
        <Radio size={12} className="shrink-0 text-[--accent-purple]" />
        <span className="font-mono text-sm text-[--text-primary]">
          over {regionDisplay}
        </span>
      </div>
      {geo?.detail && (
        <span className="mt-0.5 block pl-5 font-mono text-[10px] text-[--text-muted]">
          {geo.detail}
        </span>
      )}
      <div className="mt-1.5 flex items-baseline gap-3 pl-5">
        <span className="font-mono text-[10px] text-[--text-muted]">
          ~{Math.round(footprintKm).toLocaleString()} km useful coverage
        </span>
        <span className="font-mono text-[10px] text-[--text-muted]">
          {formatLatitude(position.latitude)}, {formatLongitude(position.longitude)}
        </span>
      </div>
    </div>
  );
}

function SatcatDetailsSection({ entry }: { entry: SatcatEntry }) {
  const purpose = inferPurpose(entry.OBJECT_NAME, entry.OBJECT_TYPE);
  const owner = getOwnerName(entry.OWNER);
  const status = getStatusInfo(entry.OPS_STATUS_CODE);

  return (
    <div className="mt-3 space-y-2">
      {/* Purpose chip */}
      <div className="rounded-sm border border-[--accent-purple]/30 bg-[--accent-purple]/5 px-3 py-2">
        <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
          PURPOSE
        </span>
        <span className="mt-1 block font-mono text-sm text-[--accent-purple]">
          {purpose}
        </span>
      </div>

      {/* Details grid */}
      <div className="grid grid-cols-2 gap-2">
        <DataCard label="OWNER" primary={owner} />
        <DataCard label="STATUS" primary={status.label} />
        <DataCard label="LAUNCHED" primary={formatLaunchAge(entry.LAUNCH_DATE)} className="col-span-2" />
        <DataCard label="LAUNCH SITE" primary={entry.LAUNCH_SITE || '—'} />
        <DataCard label="OBJECT TYPE" primary={getObjectTypeIcon(entry.OBJECT_TYPE)} />
        <DataCard
          label="APOGEE × PERIGEE"
          primary={
            entry.APOGEE > 0 && entry.PERIGEE > 0
              ? `${Math.round(entry.APOGEE)} × ${Math.round(entry.PERIGEE)} km`
              : '—'
          }
          className="col-span-2"
        />
        <DataCard label="RCS" primary={getRcsLabel(entry.RCS)} />
        <DataCard label="INTL DESIGNATOR" primary={entry.OBJECT_ID || '—'} />
      </div>
    </div>
  );
}

function PositionLostState() {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12">
      <div className="h-2 w-2 animate-pulse rounded-full bg-[--accent-red]" />
      <p className="font-mono text-sm text-[--accent-red]">POSITION LOST</p>
      <p className="text-center font-mono text-[10px] text-[--text-muted]">
        Satellite position not in current snapshot.
        <br />
        TLE data may be stale.
      </p>
    </div>
  );
}

// --- Main Panel ---

export function SatelliteInspector() {
  const selectedNoradId = useSatellitesStore((s) => s.selectedNoradId);
  const tleRecords = useSatellitesStore((s) => s.tleRecords);
  const positions = useSatellitesStore((s) => s.positions);
  const positionCount = useSatellitesStore((s) => s.positionCount);
  const trackedNoradIds = useSatellitesStore((s) => s.trackedNoradIds);
  const setSelectedSatellite = useSatellitesStore((s) => s.setSelectedSatellite);
  const toggleTracked = useSatellitesStore((s) => s.toggleTracked);
  const satcatLoaded = useSatellitesStore((s) => s.satcatLoaded);
  const satcatLoading = useSatellitesStore((s) => s.satcatLoading);
  const setSatcatLoaded = useSatellitesStore((s) => s._setSatcatLoaded);
  const setSatcatLoading = useSatellitesStore((s) => s._setSatcatLoading);
  const showFootprint = useSatellitesStore((s) => s.showFootprint);
  const setShowFootprint = useSatellitesStore((s) => s.setShowFootprint);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [orbitalExpanded, setOrbitalExpanded] = useState(false);
  const [satcatEntry, setSatcatEntry] = useState<SatcatEntry | null>(null);

  // Force re-render every second for live position updates
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!selectedNoradId) return;
    const interval = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(interval);
  }, [selectedNoradId]);

  // Load SATCAT when a satellite is selected
  useEffect(() => {
    if (selectedNoradId === null) return;

    if (isSatcatLoaded()) {
      setSatcatEntry(getSatcatEntry(selectedNoradId));
      return;
    }

    if (satcatLoading) return;

    setSatcatLoading(true);
    loadSatcat()
      .then(() => {
        setSatcatLoaded(true);
        setSatcatLoading(false);
        setSatcatEntry(getSatcatEntry(selectedNoradId));
      })
      .catch(() => {
        setSatcatLoading(false);
      });
  }, [selectedNoradId, satcatLoaded, satcatLoading, setSatcatLoaded, setSatcatLoading]);

  // Update SATCAT entry when selection changes (if already loaded)
  useEffect(() => {
    if (selectedNoradId === null) {
      setSatcatEntry(null);
      return;
    }
    if (isSatcatLoaded()) {
      setSatcatEntry(getSatcatEntry(selectedNoradId));
    }
  }, [selectedNoradId]);

  const close = useCallback(() => {
    setSelectedSatellite(null);
  }, [setSelectedSatellite]);

  // Escape key handler
  useEffect(() => {
    if (!selectedNoradId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedNoradId, close]);

  // Click outside handler
  useEffect(() => {
    if (!selectedNoradId) return;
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
  }, [selectedNoradId, close]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedNoradId !== null) clearOtherSelections('satellites');
  }, [selectedNoradId]);

  const tle = useMemo((): TLEJsonRecord | null => {
    if (selectedNoradId === null) return null;
    return tleRecords.find((r) => r.NORAD_CAT_ID === selectedNoradId) ?? null;
  }, [selectedNoradId, tleRecords]);

  const position = useMemo((): SatellitePositionData | null => {
    if (selectedNoradId === null) return null;
    return getPositionForNorad(selectedNoradId, positions, positionCount);
  }, [selectedNoradId, positions, positionCount]);

  const isTracked = selectedNoradId !== null && trackedNoradIds.has(selectedNoradId);

  const handleCopy = useCallback(() => {
    if (selectedNoradId === null) return;
    navigator.clipboard.writeText(String(selectedNoradId)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [selectedNoradId]);

  const handleFlyTo = useCallback(() => {
    if (!position) return;
    const height = Math.max(position.altitudeKm * 2, 1500) * 1000;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: {
          latitude: position.latitude,
          longitude: position.longitude,
          height,
        },
      }),
    );
  }, [position]);

  const handleN2YO = useCallback(() => {
    if (selectedNoradId === null) return;
    window.open(
      `https://www.n2yo.com/satellite/?s=${selectedNoradId}`,
      '_blank',
      'noopener,noreferrer',
    );
  }, [selectedNoradId]);

  const handleTrack = useCallback(() => {
    if (selectedNoradId === null) return;
    toggleTracked(selectedNoradId);
  }, [selectedNoradId, toggleTracked]);

  return (
    <InspectorShell
      panelKey="satellite-inspector-panel"
      isOpen={selectedNoradId !== null}
      panelRef={panelRef}
      ariaLabel="Satellite inspector"
    >
      {position === null ? (
        <PositionLostState />
      ) : (
        <>
          <InspectorHeader
            icon={Radio}
            eyebrow="SATELLITE"
            accentColor="var(--accent-purple)"
            title={tle?.OBJECT_NAME ?? `NORAD ${selectedNoradId}`}
            titleAdornment={
              <CopyButton value={tle?.OBJECT_NAME ?? `NORAD ${selectedNoradId}`} label="satellite name" />
            }
            subtitle={selectedNoradId !== null ? `NORAD ${selectedNoradId}` : undefined}
            onClose={close}
          >
            {/* International designator badge */}
            {satcatEntry?.OBJECT_ID && (
              <span className="rounded-sm bg-[--text-muted]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-[--text-muted]">
                {satcatEntry.OBJECT_ID}
              </span>
            )}
          </InspectorHeader>

          {/* Scrollable content body */}
          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            {/* Position cards */}
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="ALTITUDE"
                primary={`${Math.round(position.altitudeKm).toLocaleString()} km`}
                secondary={`${Math.round(position.altitudeKm * 0.621371).toLocaleString()} mi`}
              />
              <DataCard
                label="VELOCITY"
                primary={`${position.velocityKmS.toFixed(2)} km/s`}
                secondary={`${Math.round(position.velocityKmS * 2236.94).toLocaleString()} mph`}
              />
              <DataCard
                label="LAT / LON"
                primary={formatLatitude(position.latitude)}
                secondary={formatLongitude(position.longitude)}
              />
              <DataCard
                label="PERIOD"
                primary={
                  tle?.MEAN_MOTION
                    ? `${(1440 / tle.MEAN_MOTION).toFixed(1)} min`
                    : '—'
                }
                secondary={
                  tle?.MEAN_MOTION
                    ? `${(1440 / tle.MEAN_MOTION / 60).toFixed(2)} hr`
                    : ''
                }
              />
            </div>

            {/* SATCAT enrichment */}
            {satcatLoading && !satcatEntry && (
              <div className="mt-3 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-3 py-3">
                <span className="block font-mono text-[10px] text-[--text-muted] animate-pulse">
                  Loading satellite catalog...
                </span>
              </div>
            )}
            {satcatEntry && <SatcatDetailsSection entry={satcatEntry} />}

            {/* Coverage footprint section */}
            <CoverageSection position={position} />

            {/* Coverage footprint toggle — opt-in visual circle on the globe */}
            <div className="mt-2 flex items-center justify-between rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-3 py-2">
              <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Show coverage area
              </span>
              <button
                type="button"
                onClick={() => setShowFootprint(!showFootprint)}
                className={cn(
                  'rounded-sm border px-2 py-0.5 font-mono text-[10px] font-medium uppercase transition-colors',
                  showFootprint
                    ? 'border-[--accent-purple] bg-[--accent-purple]/10 text-[--accent-purple]'
                    : 'border-[--border-subtle] text-[--text-muted] hover:border-[--text-muted]',
                )}
                aria-pressed={showFootprint}
              >
                {showFootprint ? 'ON' : 'OFF'}
              </button>
            </div>

            {/* Orbital parameters (collapsible) — keep inner motion for this animation */}
            <div className="mt-3">
              <button
                type="button"
                onClick={() => setOrbitalExpanded(!orbitalExpanded)}
                className="flex w-full items-center justify-between rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-3 py-2"
              >
                <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                  ADVANCED ORBITAL ELEMENTS
                </span>
                <ChevronDown
                  size={12}
                  className={cn(
                    'text-[--text-muted] transition-transform duration-200',
                    orbitalExpanded && 'rotate-180',
                  )}
                />
              </button>

              <AnimatePresence>
                {orbitalExpanded && tle && (
                  <motion.div
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    exit={{ height: 0, opacity: 0 }}
                    transition={{ duration: 0.2 }}
                    className="overflow-hidden"
                  >
                    <div className="mt-1 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 divide-y divide-[--border-subtle]">
                      <OrbitalParameter
                        label="Inclination"
                        value={`${tle.INCLINATION.toFixed(4)}°`}
                      />
                      <OrbitalParameter
                        label="Eccentricity"
                        value={tle.ECCENTRICITY.toFixed(5)}
                      />
                      <OrbitalParameter
                        label="RA of Asc Node"
                        value={`${tle.RA_OF_ASC_NODE.toFixed(4)}°`}
                      />
                      <OrbitalParameter
                        label="Arg of Pericenter"
                        value={`${tle.ARG_OF_PERICENTER.toFixed(4)}°`}
                      />
                      <OrbitalParameter
                        label="Mean Anomaly"
                        value={`${tle.MEAN_ANOMALY.toFixed(4)}°`}
                      />
                      <OrbitalParameter
                        label="Mean Motion"
                        value={`${tle.MEAN_MOTION.toFixed(6)} rev/day`}
                      />
                      <OrbitalParameter
                        label="BSTAR"
                        value={tle.BSTAR.toExponential(4)}
                      />
                      <OrbitalParameter
                        label="Epoch"
                        value={(() => {
                          const { formatted, age } = formatEpochAge(tle.EPOCH);
                          return age ? `${formatted} · ${age}` : formatted;
                        })()}
                      />
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Action row */}
          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={handleTrack}
              aria-label={isTracked ? 'Untrack satellite' : 'Track satellite'}
              className={cn(isTracked && 'border-[--accent-purple] text-[--accent-purple]')}
            >
              <Radio size={11} />
              <span>{isTracked ? 'TRACKING' : 'TRACK'}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleFlyTo}
              aria-label="Fly camera to satellite"
            >
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleN2YO}
              aria-label="Open on N2YO"
            >
              <ExternalLink size={11} />
              <span>N2YO</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleCopy}
              aria-label="Copy NORAD ID"
            >
              <Copy size={11} />
              <span>{copied ? 'Copied!' : 'COPY NORAD'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
