import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Camera, Copy, ExternalLink, Locate, Plane } from 'lucide-react';
import { useFlightsStore, SELECTED_TRAIL_MINUTES_OPTIONS } from '@/store/useFlightsStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { lookupAircraftType, lookupAirline, lookupCountry } from '@/lib/flights/lookup';
import { lookupSquawk } from '@/lib/flights/squawk';
import { AdvancedFlightPanel } from './AdvancedFlightPanel';
import { fetchAircraftPhoto, type AircraftPhoto } from '@/lib/flights/planespotters';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { CopyButton } from '@/components/inspector/CopyButton';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';

// --- Unit conversion helpers ---

const METERS_TO_FEET = 3.28084;
const MS_TO_KNOTS = 1.94384;
const MS_TO_KMH = 3.6;
const MS_TO_FPM = 196.85;

// Short labels for the selected-trail length selector, keyed by minutes.
const TRAIL_LENGTH_LABELS: Record<number, string> = {
  15: '15m',
  30: '30m',
  60: '1h',
  180: '3h',
};

function formatAltitude(meters: number | null): { primary: string; secondary: string } {
  if (meters === null) return { primary: '—', secondary: '' };
  const feet = Math.round(meters * METERS_TO_FEET);
  return {
    primary: `${feet.toLocaleString()} ft`,
    secondary: `${Math.round(meters).toLocaleString()} m`,
  };
}

function formatSpeed(ms: number | null): { primary: string; secondary: string } {
  if (ms === null) return { primary: '—', secondary: '' };
  const knots = Math.round(ms * MS_TO_KNOTS);
  const kmh = Math.round(ms * MS_TO_KMH);
  return {
    primary: `${knots.toLocaleString()} kts`,
    secondary: `${kmh.toLocaleString()} km/h`,
  };
}

function formatHeading(degrees: number | null): { primary: string; secondary: string } {
  if (degrees === null) return { primary: '—', secondary: '' };
  const cardinals = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const index = Math.round(degrees / 45) % 8;
  return {
    primary: `${Math.round(degrees)}°`,
    secondary: cardinals[index] ?? '',
  };
}

function formatVerticalRate(ms: number | null): { primary: string; secondary: string } {
  if (ms === null) return { primary: '—', secondary: '' };
  const fpm = Math.round(ms * MS_TO_FPM);
  if (Math.abs(fpm) < 50) return { primary: '— Level', secondary: '' };
  const arrow = fpm > 0 ? '▲' : '▼';
  return {
    primary: `${arrow} ${Math.abs(fpm).toLocaleString()} fpm`,
    secondary: '',
  };
}

function formatSquawk(squawk: string | null): { primary: string; alert: string | null } {
  if (squawk === null) return { primary: '—', alert: null };
  return { primary: squawk, alert: lookupSquawk(squawk)?.label ?? null };
}

function formatLastContact(lastContact: number): { text: string; stale: boolean; lost: boolean } {
  const seconds = Math.floor(Date.now() / 1000) - lastContact;
  if (seconds > 600) return { text: 'Signal lost', stale: true, lost: true };
  if (seconds > 60) return { text: `${seconds}s ago`, stale: true, lost: false };
  return { text: `${seconds}s ago`, stale: false, lost: false };
}

// --- Sub-components ---

function LastContactIndicator({ lastContact }: { lastContact: number }) {
  const [, setTick] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(interval);
  }, []);

  const status = formatLastContact(lastContact);

  return (
    <div
      className={cn(
        'flex items-center gap-2 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 font-mono text-xs',
        status.stale && 'border-[--accent-red]/40',
      )}
    >
      <span
        className={cn(
          'inline-block h-1.5 w-1.5 rounded-full',
          status.lost && 'animate-pulse bg-[--accent-red]',
          status.stale && !status.lost && 'bg-[--accent-red]/70',
          !status.stale && 'bg-emerald-400',
        )}
      />
      <span className="text-[10px] uppercase tracking-widest text-[--text-muted]">
        LAST CONTACT
      </span>
      <span
        className={cn('ml-auto', status.stale ? 'text-[--accent-red]' : 'text-[--text-muted]')}
      >
        {status.text}
      </span>
    </div>
  );
}

function LostContactState() {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12">
      <div className="h-2 w-2 animate-pulse rounded-full bg-[--accent-red]" />
      <p className="font-mono text-sm text-[--accent-red]">CONTACT LOST</p>
      <p className="text-center font-mono text-[10px] text-[--text-muted]">
        Aircraft removed from active tracking.
        <br />
        Last snapshot no longer available.
      </p>
    </div>
  );
}

// --- Aircraft Photo Thumbnail ---

/** Lifecycle state for the aircraft photo thumbnail shown in the inspector header. */
export type PhotoThumbnailStatus = 'loading' | 'loaded' | 'empty';

/**
 * Pure render for the inspector-header photo thumbnail.
 *
 * Exported so tests can drive all three states (loading / loaded / empty)
 * without network access or store wiring. The smart {@link AircraftPhotoThumbnail}
 * wrapper below manages the fetch lifecycle.
 */
export function AircraftPhotoThumbnailView({
  status,
  photo,
  callsign,
  icao24,
}: {
  status: PhotoThumbnailStatus;
  photo: AircraftPhoto | null;
  callsign: string | null;
  icao24: string;
}) {
  const label = callsign?.trim() || icao24.toUpperCase();

  if (status === 'loading') {
    return (
      <div className="flex h-[82px] w-[130px] items-center justify-center rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40">
        <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
          Loading…
        </span>
      </div>
    );
  }

  if (status === 'empty') {
    return (
      <div className="flex h-[82px] w-[130px] flex-col items-center justify-center gap-1 rounded-sm border border-dashed border-[--border-subtle]/60 bg-[--bg-panel]/20 px-2">
        <Camera size={14} className="text-[--text-muted]/40" aria-hidden="true" />
        <span className="text-center font-mono text-[9px] uppercase leading-tight tracking-wider text-[--text-muted]">
          No photo
          <br />
          available
        </span>
      </div>
    );
  }

  if (!photo) return null;

  return (
    <figure className="w-[130px] overflow-hidden rounded-sm border border-[--border-subtle]/80">
      <a href={photo.link} target="_blank" rel="noopener noreferrer" className="block">
        <img
          src={photo.thumbnailUrl}
          alt={`${label} aircraft`}
          loading="lazy"
          className="h-auto w-full object-cover"
        />
      </a>
      <figcaption className="flex items-center gap-1 bg-[--bg-panel]/60 px-1.5 py-0.5">
        <Camera size={8} className="shrink-0 text-[--text-muted]" aria-hidden="true" />
        <span className="truncate font-mono text-[8px] text-[--text-muted]">
          {photo.photographer ? `© ${photo.photographer}` : 'Planespotters.net'}
        </span>
      </figcaption>
    </figure>
  );
}

/** Fetches and renders the aircraft photo for the inspector panel header. */
function AircraftPhotoThumbnail({
  icao24,
  callsign,
}: {
  icao24: string;
  callsign: string | null;
}) {
  const [status, setStatus] = useState<PhotoThumbnailStatus>('loading');
  const [photo, setPhoto] = useState<AircraftPhoto | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setStatus('loading');
    setPhoto(null);
    fetchAircraftPhoto(icao24, controller.signal)
      .then((p) => {
        if (!active) return;
        setPhoto(p);
        setStatus(p ? 'loaded' : 'empty');
      })
      .catch(() => {
        if (active) setStatus('empty');
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [icao24]);

  return (
    <AircraftPhotoThumbnailView status={status} photo={photo} callsign={callsign} icao24={icao24} />
  );
}

// --- Main Panel ---

export function InspectorPanel() {
  const selectedIcao24 = useFlightsStore((s) => s.selectedIcao24);
  const aircraft = useFlightsStore((s) =>
    s.selectedIcao24 ? s.aircraft.get(s.selectedIcao24) ?? null : null,
  );
  const setSelectedAircraft = useFlightsStore((s) => s.setSelectedAircraft);
  const selectedTrailEnabled = useFlightsStore((s) => s.selectedTrailEnabled);
  const selectedTrailMinutes = useFlightsStore((s) => s.selectedTrailMinutes);
  const setSelectedTrailEnabled = useFlightsStore((s) => s.setSelectedTrailEnabled);
  const setSelectedTrailMinutes = useFlightsStore((s) => s.setSelectedTrailMinutes);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  const close = useCallback(() => {
    setTimeout(() => setSelectedAircraft(null), 200);
  }, [setSelectedAircraft]);

  // Escape key handler
  useEffect(() => {
    if (!selectedIcao24) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedIcao24, close]);

  // Click outside handler
  useEffect(() => {
    if (!selectedIcao24) return;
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
  }, [selectedIcao24, close]);

  // Single-panel invariant + aircraft-selected dispatch (for the globe layer).
  useEffect(() => {
    if (selectedIcao24) {
      clearOtherSelections('flights');
      window.dispatchEvent(
        new CustomEvent('omniscope:aircraftSelected', { detail: { icao24: selectedIcao24 } }),
      );
    }
  }, [selectedIcao24]);

  // Memoized conversions
  const conversions = useMemo(() => {
    if (!aircraft) return null;
    return {
      altitude: formatAltitude(aircraft.altitudeM),
      speed: formatSpeed(aircraft.velocityMS),
      heading: formatHeading(aircraft.heading),
      verticalRate: formatVerticalRate(aircraft.verticalRateMS),
      squawk: formatSquawk(aircraft.squawk),
      position: {
        primary: formatLatitude(aircraft.latitude),
        secondary: formatLongitude(aircraft.longitude),
      },
    };
  }, [aircraft]);

  // Derived enrichment from shipped lookup tables — no network calls.
  const enrichment = useMemo(() => {
    if (!aircraft) return null;
    return {
      country: lookupCountry(aircraft.icao24),
      airline: lookupAirline(aircraft.callsign),
      model: lookupAircraftType(aircraft.aircraftType),
    };
  }, [aircraft]);

  const handleCopy = useCallback(() => {
    if (!selectedIcao24) return;
    navigator.clipboard.writeText(selectedIcao24.toUpperCase()).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [selectedIcao24]);

  const handleFlyTo = useCallback(() => {
    if (!aircraft) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToAircraft', {
        detail: {
          latitude: aircraft.latitude,
          longitude: aircraft.longitude,
          altitude: aircraft.altitudeM,
        },
      }),
    );
  }, [aircraft]);

  const handleTrackOnMap = useCallback(() => {
    if (!selectedIcao24) return;
    window.open(
      `https://globe.airplanes.live/?icao=${selectedIcao24}`,
      '_blank',
      'noopener,noreferrer',
    );
  }, [selectedIcao24]);

  return (
    <InspectorShell
      panelKey="inspector-panel"
      isOpen={!!selectedIcao24}
      panelRef={panelRef}
      ariaLabel="Aircraft inspector"
    >
      {aircraft === null ? (
        <LostContactState />
      ) : (
        <>
          <InspectorHeader
            icon={Plane}
            eyebrow="AIRCRAFT"
            accentColor="var(--accent-amber)"
            title={aircraft.callsign?.trim() || `[ICAO ${aircraft.icao24.toUpperCase()}]`}
            titleAdornment={
              <CopyButton
                value={aircraft.callsign?.trim() || aircraft.registration || aircraft.icao24.toUpperCase()}
                label="callsign"
              />
            }
            onClose={close}
          >
            {/* Enrichment details + photo thumbnail in a side-by-side layout */}
            <div className="flex w-full items-start gap-3">
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                {enrichment?.airline && (
                  <p className="truncate font-mono text-[11px] font-medium text-[--accent-amber]/80">
                    {enrichment.airline.name}
                  </p>
                )}
                {enrichment?.country && (
                  <p className="font-mono text-[11px] text-[--text-muted]">
                    <span aria-hidden="true">{enrichment.country.flag}</span>{' '}
                    <span className="text-[--text-primary]">{enrichment.country.name}</span>
                  </p>
                )}
                {aircraft.registration && (
                  <p className="font-mono text-[11px] text-[--text-muted]">
                    Reg: <span className="text-[--text-primary]">{aircraft.registration}</span>
                  </p>
                )}
                {aircraft.aircraftType && (
                  <p className="font-mono text-[11px] text-[--text-muted]">
                    Type:{' '}
                    <span className="text-[--text-primary]">
                      {enrichment?.model?.fullName ?? aircraft.aircraftType}
                    </span>
                    {enrichment?.model && (
                      <span className="ml-1 text-[10px] text-[--text-muted]/70">
                        ({aircraft.aircraftType})
                      </span>
                    )}
                  </p>
                )}
                {!aircraft.registration &&
                  !aircraft.aircraftType &&
                  !enrichment?.country &&
                  aircraft.originCountry && (
                    <p className="font-mono text-[11px] text-[--text-muted]">
                      {aircraft.originCountry}
                    </p>
                  )}
                {/* Status badges */}
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {aircraft.onGround && (
                    <span className="rounded-sm bg-[--text-muted]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-[--text-muted]">
                      GROUND
                    </span>
                  )}
                  {aircraft.isMilitary && (
                    <span className="rounded-sm bg-red-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-red-400">
                      MILITARY
                    </span>
                  )}
                  {aircraft.isInteresting && !aircraft.isMilitary && (
                    <span className="rounded-sm bg-cyan-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-cyan-400">
                      INTERESTING
                    </span>
                  )}
                </div>
              </div>
              {/* Photo thumbnail right-aligned */}
              <div className="shrink-0">
                <AircraftPhotoThumbnail icao24={aircraft.icao24} callsign={aircraft.callsign} />
              </div>
            </div>
          </InspectorHeader>

          {/* Data cards grid */}
          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            {conversions && (
              <div className="grid grid-cols-2 gap-2">
                <DataCard
                  label="ALTITUDE"
                  primary={conversions.altitude.primary}
                  secondary={conversions.altitude.secondary}
                />
                <DataCard
                  label="SPEED"
                  primary={conversions.speed.primary}
                  secondary={conversions.speed.secondary}
                />
                <DataCard
                  label="HEADING"
                  primary={conversions.heading.primary}
                  secondary={conversions.heading.secondary}
                />
                <DataCard
                  label="VERT RATE"
                  primary={conversions.verticalRate.primary}
                  secondary={conversions.verticalRate.secondary}
                />
                <DataCard
                  label="SQUAWK"
                  primary={conversions.squawk.primary}
                  alert={conversions.squawk.alert}
                />
                <DataCard
                  label="POSITION"
                  primary={conversions.position.primary}
                  secondary={conversions.position.secondary}
                />
              </div>
            )}

            {/* Last contact */}
            <div className="mt-3">
              <LastContactIndicator lastContact={aircraft.lastContact} />
            </div>

            {/* Selected-plane trail controls */}
            <div className="mt-3 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                  Show trail
                </span>
                <Switch
                  size="sm"
                  checked={selectedTrailEnabled}
                  onCheckedChange={setSelectedTrailEnabled}
                  aria-label="Show flight trail"
                />
              </div>
              {selectedTrailEnabled && (
                <div className="mt-2 flex items-center gap-1.5" role="group" aria-label="Trail length">
                  {SELECTED_TRAIL_MINUTES_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setSelectedTrailMinutes(opt)}
                      aria-pressed={selectedTrailMinutes === opt}
                      className={cn(
                        'flex-1 rounded-md border px-2 py-1 font-mono text-[10px] uppercase tracking-wider transition-colors',
                        selectedTrailMinutes === opt
                          ? 'border-[--accent-amber]/60 bg-[--accent-amber]/20 text-[--accent-amber]'
                          : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]',
                      )}
                    >
                      {TRAIL_LENGTH_LABELS[opt] ?? `${opt}m`}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <AdvancedFlightPanel aircraft={aircraft} />
          </div>

          {/* Action row */}
          <footer className="relative z-10 flex items-center gap-2 border-t border-[--border-subtle] px-4 py-3 shrink-0">
            <Button variant="outline" size="sm" onClick={handleCopy} aria-label="Copy ICAO code">
              <Copy size={11} />
              <span>{copied ? 'Copied!' : 'COPY ICAO'}</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleFlyTo}
              aria-label="Fly camera to aircraft"
            >
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={handleTrackOnMap}
              aria-label="Track on airplanes.live globe"
            >
              <ExternalLink size={11} />
              <span>TRACK</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
