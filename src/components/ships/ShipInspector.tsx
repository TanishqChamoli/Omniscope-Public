/**
 * ShipInspector — Right-side floating panel showing details for the selected
 * vessel: identity, motion (SOG/COG/heading), AIS navigational status, flag
 * state (from MMSI MID), vessel details (IMO, call sign, dimensions, draught,
 * destination, ETA from ShipStaticData), and a tracking section derived from
 * recent positions observed since the app started.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Locate, Route, ShieldAlert, Ship } from 'lucide-react';
import { useShipsStore, SELECTED_SHIP_TRAIL_MINUTES_OPTIONS } from '@/store/useShipsStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { useSanctionsStore } from '@/store/useSanctionsStore';
import { lookupSanction } from '@/lib/sanctions';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import {
  navStatusLabel,
  midCountry,
  flagEmoji,
  cardinalDirection,
  shipTypeDisplay,
  activityFromSpeed,
  trackDistanceKmSane,
  MAX_SHIP_SPEED_KN,
  knotsToKmh,
} from '@/lib/ships/metadata';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { CopyButton } from '@/components/inspector/CopyButton';

// Short labels for the selected-trail length selector, keyed by minutes.
const TRAIL_LENGTH_LABELS: Record<number, string> = {
  15: '15m',
  30: '30m',
  60: '1hr',
  180: '3hr',
};

/** Camera altitude (metres) used when flying to a ship. */
const FLY_TO_HEIGHT_M = 5_000;

/** TrueHeading is considered to "differ" from COG beyond this many degrees. */
const HEADING_DIVERGENCE_DEG = 10;

function formatRelative(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h ago`;
}

function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export function ShipInspector() {
  const selectedMmsi = useShipsStore((s) => s.selectedMmsi);
  const ships = useShipsStore((s) => s.ships);
  const tracks = useShipsStore((s) => s.tracks);
  const trackedMmsis = useShipsStore((s) => s.trackedMmsis);
  const setSelectedMmsi = useShipsStore((s) => s.setSelectedMmsi);
  const toggleTracked = useShipsStore((s) => s.toggleTracked);
  const selectedShipTrailEnabled = useShipsStore((s) => s.selectedShipTrailEnabled);
  const selectedShipTrailMinutes = useShipsStore((s) => s.selectedShipTrailMinutes);
  const setSelectedShipTrailEnabled = useShipsStore((s) => s.setSelectedShipTrailEnabled);
  const setSelectedShipTrailMinutes = useShipsStore((s) => s.setSelectedShipTrailMinutes);

  // Sanctions intel: the loaded OFAC index (empty until the Sanctioned Vessels
  // layer has been enabled once). Subscribing here re-renders the inspector the
  // moment the dataset finishes loading, so the banner appears without a reopen.
  const sanctionsIndex = useSanctionsStore((s) => s.index);

  const panelRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);

  // Re-render every 5s so the "last update" relative time stays fresh.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!selectedMmsi) return;
    const interval = setInterval(() => setTick((t) => t + 1), 5_000);
    return () => clearInterval(interval);
  }, [selectedMmsi]);

  const ship = selectedMmsi ? ships.get(selectedMmsi) ?? null : null;
  const track = selectedMmsi ? tracks.get(selectedMmsi) ?? [] : [];

  // VesselFinder vessels now live in the unified `ships` map (server-merged into
  // the global feed, plus viewport densification), tagged `source === 'vesselfinder'`.
  // They have no static voyage data (IMO/callsign/draught) or AIS anomaly flags, so
  // those sections stay suppressed for them.
  const isVfOnly = ship?.source === 'vesselfinder';

  // Track/trail UI applies to any MMSI-bearing vessel — AIS *and* VesselFinder MP2
  // ships now accumulate server-side position history (proxy/db/shipsCollector),
  // so both can show a track + selectable trail. VF SFL gap-fills are keyed by a
  // position hash (no real 9-digit MMSI) and have no trackable identity, so the
  // track/trail sections stay hidden for them.
  const hasRealMmsi = !!selectedMmsi && /^\d{9}$/.test(selectedMmsi);

  /** The ship to display — the unified `ships` map already includes VF vessels. */
  const displayShip = ship;

  const close = useCallback(() => {
    setSelectedMmsi(null);
  }, [setSelectedMmsi]);

  // Escape key handler
  useEffect(() => {
    if (!selectedMmsi) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedMmsi, close]);

  // Click outside handler
  useEffect(() => {
    if (!selectedMmsi) return;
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
  }, [selectedMmsi, close]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedMmsi !== null) clearOtherSelections('ships');
  }, [selectedMmsi]);

  const country = useMemo(
    () => (selectedMmsi ? midCountry(selectedMmsi) : null),
    [selectedMmsi],
  );

  // OFAC SDN match for the selected vessel (by MMSI and/or IMO). Non-null only
  // when the sanctions dataset is loaded AND this vessel is on the list — drives
  // the "OFAC SANCTIONED" banner below. Empty index ⇒ null ⇒ no banner.
  const sanctionMatch = useMemo(
    () =>
      displayShip ? lookupSanction(sanctionsIndex, displayShip.mmsi, displayShip.imo ?? null) : null,
    [sanctionsIndex, displayShip],
  );

  const routeStats = useMemo(() => {
    if (track.length === 0) return null;    const first = track[0]!;
    const last = track[track.length - 1]!;
    const { distanceKm, validSegments, rejectedSegments } = trackDistanceKmSane(track);
    const elapsedMs = last.t - first.t;
    const elapsedHr = elapsedMs / 3_600_000;
    const avgKmh = elapsedHr > 0 ? distanceKm / elapsedHr : 0;
    // Require ≥2 valid consecutive segments (≥3 points) and ≥60s fix span for a
    // meaningful speed estimate. Fewer samples produce wildly noisy averages.
    const hasEnoughData = validSegments >= 2 && elapsedMs >= 60_000;
    return {
      distanceKm,
      elapsedMs,
      avgKmh,
      points: track.length,
      firstSeen: first.t,
      hasEnoughData,
      rejectedSegments,
    };
  }, [track]);

  const isTracked = selectedMmsi !== null && trackedMmsis.has(selectedMmsi);

  const handleCopy = useCallback(() => {
    if (!selectedMmsi) return;
    navigator.clipboard.writeText(selectedMmsi).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }, [selectedMmsi]);

  const handleFlyTo = useCallback(() => {
    if (!displayShip) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: displayShip.lat, longitude: displayShip.lon, height: FLY_TO_HEIGHT_M },
      }),
    );
  }, [displayShip]);

  const handleTrack = useCallback(() => {
    if (!selectedMmsi) return;
    toggleTracked(selectedMmsi);
  }, [selectedMmsi, toggleTracked]);

  const handleMarineTraffic = useCallback(() => {
    if (!selectedMmsi) return;
    const imo = displayShip?.imo;
    const url = imo != null
      ? `https://www.marinetraffic.com/en/ais/details/ships/imo:${imo}`
      : `https://www.marinetraffic.com/en/ais/details/ships/mmsi:${selectedMmsi}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }, [selectedMmsi, displayShip]);

  const handleVesselFinder = useCallback(() => {
    if (!selectedMmsi) return;
    window.open(
      `https://www.vesselfinder.com/?mmsi=${selectedMmsi}`,
      '_blank',
      'noopener,noreferrer',
    );
  }, [selectedMmsi]);

  const typeDisplay = displayShip ? shipTypeDisplay(displayShip.shipType) : null;
  const activity = displayShip ? activityFromSpeed(displayShip.sog) : null;

  const hasVesselDetails = !isVfOnly && displayShip != null && (
    displayShip.imo != null ||
    displayShip.callSign != null ||
    displayShip.lengthM != null ||
    displayShip.widthM != null ||
    displayShip.draughtM != null ||
    displayShip.destination != null ||
    displayShip.eta != null
  );

  const headingDiffers =
    displayShip != null &&
    displayShip.heading !== displayShip.cog &&
    Math.abs(((displayShip.heading - displayShip.cog + 540) % 360) - 180) > HEADING_DIVERGENCE_DEG;

  // Suspected spoofing: AIS-reported SOG physically impossible for any ship, OR
  // at least one observed position jump implies a speed that no ship can reach.
  // Only applicable to live AIS ships — not to VesselFinder supplementary data.
  const suspectedSpoofing = !isVfOnly && (
    (ship !== null && ship.sog > MAX_SHIP_SPEED_KN) ||
    (routeStats !== null && routeStats.rejectedSegments > 0)
  );

  return (
    <InspectorShell
      panelKey="ship-inspector-panel"
      isOpen={selectedMmsi !== null}
      panelRef={panelRef}
      ariaLabel="Ship inspector"
    >
      {displayShip === null ? (
        <div className="relative z-10 flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12">
          <div className="h-2 w-2 animate-pulse rounded-full bg-[--accent-red]" />
          <p className="font-mono text-sm text-[--accent-red]">SIGNAL LOST</p>
          <p className="text-center font-mono text-[10px] text-[--text-muted]">
            No recent AIS position for MMSI {selectedMmsi}.
          </p>
        </div>
      ) : (
        <>
          <InspectorHeader
            icon={Ship}
            eyebrow="VESSEL"
            accentColor="var(--accent-cyan)"
            title={displayShip.name.trim() || 'Unknown vessel'}
            titleAdornment={
              <CopyButton value={displayShip.name.trim() || displayShip.mmsi} label="vessel name" />
            }
            subtitle={`MMSI ${displayShip.mmsi}`}
            onClose={close}
          >
            {/* Country badge */}
            {country && (
              <span className="rounded-sm bg-[--text-muted]/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-[--text-muted]">
                {flagEmoji(country.code)} {country.code}
              </span>
            )}
            {/* VesselFinder badge — shown when the vessel comes from the supplementary source */}
            {isVfOnly && (
              <span className="rounded-sm bg-amber-500/20 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-amber-400">
                VesselFinder (unofficial)
              </span>
            )}
          </InspectorHeader>

          {/* Body */}
          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            {/* Anomaly banners — backend-detected AIS anomalies. Impossible
                speed (position jump exceeding a plausible threshold) and went
                dark (AIS vessel that stopped transmitting). Only live AIS ships
                carry these flags; VF-only ships leave them undefined. */}
            {displayShip.impossibleSpeed && (
              <div className="mb-2 flex items-start gap-2 rounded-sm border border-[--accent-red]/50 bg-[--accent-red]/10 px-3 py-2">
                <span className="text-sm leading-none text-[--accent-red]">⚠</span>
                <div className="flex flex-col">
                  <span className="font-mono text-[11px] font-semibold text-[--accent-red]">
                    Impossible speed
                  </span>
                  {displayShip.impliedSpeedKn != null && (
                    <span className="font-mono text-[10px] text-[--accent-red]/80">
                      {displayShip.impliedSpeedKn.toFixed(1)} kn implied between fixes
                    </span>
                  )}
                </div>
              </div>
            )}
            {displayShip.wentDark && (
              <div className="mb-2 flex items-start gap-2 rounded-sm border border-[--accent-amber]/50 bg-[--accent-amber]/10 px-3 py-2">
                <span className="text-sm leading-none text-[--accent-amber]">⚠</span>
                <div className="flex flex-col">
                  <span className="font-mono text-[11px] font-semibold text-[--accent-amber]">
                    Went dark — {formatRelative(Date.now() - displayShip.lastUpdate)}
                  </span>
                  <span className="font-mono text-[10px] text-[--accent-amber]/80">
                    last seen {new Date(displayShip.lastUpdate).toISOString().replace('T', ' ').slice(0, 19)} UTC
                  </span>
                </div>
              </div>
            )}

            {/* OFAC sanctioned-vessel banner — shown when the selected vessel's
                MMSI or IMO matches the loaded US Treasury SDN list. Mirrors the
                red danger halo drawn on the globe by the Sanctioned Vessels layer. */}
            {sanctionMatch && (
              <div className="mb-2 rounded-sm border border-[--accent-red]/60 bg-[--accent-red]/10 px-3 py-2.5">
                <div className="flex items-center gap-2">
                  <ShieldAlert size={14} className="shrink-0 text-[--accent-red]" />
                  <span className="font-mono text-[11px] font-bold uppercase tracking-wider text-[--accent-red]">
                    OFAC Sanctioned Vessel
                  </span>
                </div>
                <div className="mt-2 flex flex-col gap-1.5">
                  {sanctionMatch.program && (
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="shrink-0 font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
                        Program
                      </span>
                      <span className="text-right font-mono text-[11px] font-medium text-[--text-primary]">
                        {sanctionMatch.program}
                      </span>
                    </div>
                  )}
                  {sanctionMatch.name && (
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="shrink-0 font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
                        Listed as
                      </span>
                      <span className="text-right font-mono text-[11px] text-[--text-primary]">
                        {sanctionMatch.name}
                      </span>
                    </div>
                  )}
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="shrink-0 font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
                      SDN match
                    </span>
                    <span className="text-right font-mono text-[11px] text-[--text-primary]">
                      {[
                        sanctionMatch.imo ? `IMO ${sanctionMatch.imo}` : null,
                        sanctionMatch.mmsi ? `MMSI ${sanctionMatch.mmsi}` : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || '—'}
                    </span>
                  </div>
                </div>
                <p className="mt-2 font-mono text-[9px] leading-relaxed text-[--text-muted]/80">
                  US Treasury OFAC Specially Designated Nationals (SDN) list.
                </p>
              </div>
            )}

            {/* Flag / country */}
            <div className="rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-3 py-2.5">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                FLAG STATE
              </span>
              <span className="mt-1 flex items-center gap-2 font-mono text-sm text-[--text-primary]">
                {country ? (
                  <>
                    <span className="text-lg leading-none">{flagEmoji(country.code)}</span>
                    <span>{country.name}</span>
                  </>
                ) : (
                  <span className="text-[--text-muted]">Unknown (MID {displayShip.mmsi.slice(0, 3)})</span>
                )}
              </span>
            </div>

            {/* Stat grid */}
            <div className="mt-2 grid grid-cols-2 gap-2">
              <DataCard label="MMSI" primary={displayShip.mmsi} />
              <DataCard
                label="TYPE"
                primary={typeDisplay ? `${typeDisplay.emoji} ${typeDisplay.label}` : 'Unknown'}
              />
              <DataCard
                label="SOG"
                primary={
                  displayShip.sog < 0.05
                    ? 'Anchored / Stopped'
                    : `${displayShip.sog.toFixed(1)} kn`
                }
                secondary={displayShip.sog >= 0.05 ? `${knotsToKmh(displayShip.sog).toFixed(1)} km/h` : undefined}
              />
              <DataCard
                label="COG"
                primary={`${displayShip.cog.toFixed(1)}° ${cardinalDirection(displayShip.cog)}`}
                secondary={
                  headingDiffers
                    ? `HDG ${displayShip.heading.toFixed(0)}° ${cardinalDirection(displayShip.heading)}`
                    : undefined
                }
              />
              <DataCard
                label="NAV STATUS"
                primary={navStatusLabel(displayShip.navStatus)}
                className="col-span-2"
              />
              <DataCard
                label="POSITION"
                primary={formatLatitude(displayShip.lat)}
                secondary={formatLongitude(displayShip.lon)}
                className="col-span-2"
              />
              <DataCard
                label="LAST UPDATE"
                primary={new Date(displayShip.lastUpdate).toISOString().replace('T', ' ').slice(0, 19) + ' UTC'}
                secondary={formatRelative(Date.now() - displayShip.lastUpdate)}
                className="col-span-2"
              />
            </div>

            {/* Activity */}
            {activity && (
              <div className="mt-2 rounded-sm border border-[--accent-cyan]/30 bg-[--accent-cyan]/5 px-3 py-2">
                <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                  ACTIVITY
                </span>
                <span className="mt-1 block font-mono text-sm text-[--accent-cyan]">
                  {activity.emoji} {activity.label}
                </span>
              </div>
            )}

            {/* Vessel Details — static AIS voyage data; not available for VF-only ships */}
            {hasVesselDetails && (
              <div className="mt-3">
                <div className="mb-1.5 font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                  ⚓ VESSEL DETAILS
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {displayShip.imo != null && (
                    <DataCard label="IMO" primary={String(displayShip.imo)} />
                  )}
                  {displayShip.callSign && (
                    <DataCard label="CALL SIGN" primary={displayShip.callSign} />
                  )}
                  {(displayShip.lengthM != null || displayShip.widthM != null) && (
                    <DataCard
                      label="DIMENSIONS"
                      primary={[
                        displayShip.lengthM != null ? `L\u00a0${Math.round(displayShip.lengthM)}\u00a0m` : null,
                        displayShip.widthM  != null ? `W\u00a0${Math.round(displayShip.widthM)}\u00a0m`  : null,
                      ].filter(Boolean).join(' \u00d7 ')}
                      className="col-span-2"
                    />
                  )}
                  {displayShip.draughtM != null && (
                    <DataCard
                      label="DRAUGHT"
                      primary={`${displayShip.draughtM.toFixed(1)}\u00a0m`}
                      className={displayShip.imo == null && !displayShip.callSign ? 'col-span-2' : undefined}
                    />
                  )}
                  {displayShip.destination && (
                    <DataCard label="DESTINATION" primary={displayShip.destination} className="col-span-2" />
                  )}
                  {displayShip.eta && (
                    <DataCard label="ETA" primary={displayShip.eta} className="col-span-2" />
                  )}
                </div>
                <a
                  href={
                    displayShip.imo != null
                      ? `https://www.marinetraffic.com/en/ais/details/ships/imo:${displayShip.imo}`
                      : `https://www.marinetraffic.com/en/ais/details/ships/mmsi:${displayShip.mmsi}`
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 inline-flex items-center gap-1 font-mono text-[10px] text-[--accent-cyan] transition-colors hover:text-[--accent-amber]"
                >
                  <ExternalLink size={9} />
                  View on MarineTraffic →
                </a>
              </div>
            )}

            {/* Route / tracking — any MMSI-bearing vessel (AIS or VF MP2) */}
            {hasRealMmsi && <div className="mt-3">
              <div className="flex items-center gap-1.5 font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                <Route size={11} className="text-[--accent-amber]" />
                <span>TRACKED HISTORY</span>
              </div>

              {/* Suspected AIS spoofing banner */}
              {suspectedSpoofing && (
                <div className="mt-1.5 flex items-center gap-2 rounded-sm border border-[--accent-amber]/50 bg-[--accent-amber]/10 px-3 py-2">
                  <span className="text-sm leading-none">⚠</span>
                  <span className="font-mono text-[11px] font-semibold text-[--accent-amber]">
                    Suspected AIS spoofing — anomalous position/speed detected
                  </span>
                </div>
              )}

              {routeStats && routeStats.points > 1 ? (
                <div className="mt-1.5 grid grid-cols-2 gap-2">
                  <DataCard
                    label="DISTANCE"
                    primary={`${routeStats.distanceKm.toFixed(2)} km`}
                    secondary={
                      `${(routeStats.distanceKm / 1.852).toFixed(2)} NM` +
                      (routeStats.rejectedSegments > 0
                        ? ` · ${routeStats.rejectedSegments} jump${routeStats.rejectedSegments > 1 ? 's' : ''} excluded`
                        : '')
                    }
                  />
                  <DataCard
                    label="OBSERVED FOR"
                    primary={formatDuration(Date.now() - routeStats.firstSeen)}
                    secondary={`${routeStats.points} fixes`}
                  />
                  {routeStats.hasEnoughData ? (
                    <DataCard
                      label="AVG SPEED (EST.)"
                      primary={`${(routeStats.avgKmh / 1.852).toFixed(1)} kn`}
                      secondary={`${routeStats.avgKmh.toFixed(1)} km/h · session-observed`}
                      className="col-span-2"
                    />
                  ) : (
                    <DataCard
                      label="AIS SOG"
                      primary={
                        displayShip.sog < 0.05
                          ? 'Stopped / Anchored'
                          : `${displayShip.sog.toFixed(1)} kn`
                      }
                      secondary={
                        displayShip.sog >= 0.05
                          ? `${knotsToKmh(displayShip.sog).toFixed(1)} km/h · real-time AIS`
                          : 'real-time AIS · too few fixes for avg'
                      }
                      className="col-span-2"
                    />
                  )}
                </div>
              ) : (
                <p className="mt-1.5 font-mono text-[11px] text-[--text-muted]">
                  Building track… only one fix observed so far. The breadcrumb
                  trail appears on the globe as more positions arrive.
                </p>
              )}

              <p className="mt-2 font-mono text-[10px] leading-relaxed text-[--text-muted]/80">
                {isVfOnly
                  ? 'Positions from VesselFinder snapshots (~110 s cadence) — the track is coarser than live AIS.'
                  : 'SOG · COG · HDG are live AIS PositionReport values updated every 5 s.'}
              </p>
            </div>}

            {/* Selected-vessel trail controls — any MMSI-bearing vessel (AIS or VF MP2) */}
            {hasRealMmsi && <div className="mt-3 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                  Show trail
                </span>
                <Switch
                  size="sm"
                  checked={selectedShipTrailEnabled}
                  onCheckedChange={setSelectedShipTrailEnabled}
                  aria-label="Show vessel trail"
                />
              </div>
              {selectedShipTrailEnabled && (
                <div className="mt-2 flex items-center gap-1.5" role="group" aria-label="Trail length">
                  {SELECTED_SHIP_TRAIL_MINUTES_OPTIONS.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => setSelectedShipTrailMinutes(opt)}
                      aria-pressed={selectedShipTrailMinutes === opt}
                      className={cn(
                        'flex-1 rounded-md border px-2 py-1 font-mono text-[10px] uppercase tracking-wider transition-colors',
                        selectedShipTrailMinutes === opt
                          ? 'border-[--accent-amber]/60 bg-[--accent-amber]/20 text-[--accent-amber]'
                          : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]',
                      )}
                    >
                      {TRAIL_LENGTH_LABELS[opt] ?? `${opt}m`}
                    </button>
                  ))}
                </div>
              )}
            </div>}
          </div>

          {/* Action row */}
          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3 shrink-0">
            {hasRealMmsi && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleTrack}
              aria-label={isTracked ? 'Untrack vessel' : 'Track vessel'}
              className={cn(isTracked && 'border-[--accent-amber] text-[--accent-amber]')}
            >
              <Route size={11} />
              <span>{isTracked ? 'TRACKING' : 'TRACK'}</span>
            </Button>
            )}
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly camera to vessel">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleMarineTraffic} aria-label="Open on MarineTraffic">
              <ExternalLink size={11} />
              <span>MARINETRAFFIC</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleVesselFinder} aria-label="Open on VesselFinder">
              <ExternalLink size={11} />
              <span>VESSELFINDER</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopy} aria-label="Copy MMSI">
              <Copy size={11} />
              <span>{copied ? 'Copied!' : 'COPY MMSI'}</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
