/**
 * AreaScanPanel — cross-layer "radius scan" centred on a globe point.
 *
 * Shows three tabs of nearby entities:
 *   FLIGHTS  — aircraft within scanRadiusKm (haversine), sorted by distance
 *   SHIPS    — vessels within scanRadiusKm, sorted by distance
 *   SATELLITES — satellites currently overhead (elevation ≥ 10°), reusing
 *                the existing EoP propagation-tick subscription
 *
 * Activated via the "Area Scan" toggle in the Layer Panel.
 * Shift+Click on the globe drops the scan center (handled in Globe.tsx).
 *
 * Performance notes:
 *   - Flights/ships: computed via useMemo with debounced radius — only
 *     re-runs when the aircraft/ships maps change (after each poll) or when
 *     the scan center / debounced radius change. ~O(n) haversines, fast.
 *   - Satellites: ~1 Hz subscription on lastPropagatedAt, same as EoP panel.
 *     Uses pre-built enabledByNoradId index to avoid per-frame classification.
 *   - No per-frame heavy loops. Globe requestRender() called by AreaScanRadiusRing.
 */

import { useEffect, useRef, useCallback, useMemo } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { ScanSearch, X, Plane, Ship, Satellite } from 'lucide-react';
import { useAreaScanStore } from '@/store/useAreaScanStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { haversineKm } from '@/lib/areaScan';
import { findSatellitesOverhead } from '@/lib/satellites/eyesOnPoint';
import { buildEnabledIndex } from '@/lib/satellites/category';
import { inferPurpose } from '@/lib/satellites/purpose';
import { getSatcatEntry, loadSatcat } from '@/lib/satellites/satcat';
import { Slider } from '@/components/ui/slider';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useDebouncedValue } from '@/lib/hooks/useDebouncedValue';
import { useThrottledValue } from '@/lib/hooks/useThrottledValue';
import type { Aircraft } from '@/lib/flights/types';
import type { Ship as ShipType } from '@/lib/ships/types';
import type { EyesOnPointMatch } from '@/lib/satellites/eyesOnPoint';
import { MIN_SCAN_RADIUS_KM, MAX_SCAN_RADIUS_KM, AREA_SCAN_PANEL_WIDTH } from '@/store/useAreaScanStore';
import { classifyAircraft, classifyFromDbFlags } from '@/lib/flights/category';
import { classifyShipTypeFromCode } from '@/lib/ships/types';
import { buildFlightPositionsAt, buildShipPositionsAt } from '@/lib/playback/interpolate';
import { buildSyntheticAircraft, buildSyntheticShip } from '@/components/playback/PlaybackLayer';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { FirstRunHint } from './FirstRunHint';

// ── Constants ────────────────────────────────────────────────────────────────

const SAT_MIN_ELEVATION_DEG = 10;

// ── Animation variants ────────────────────────────────────────────────────────

const listVariants = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.035 } },
} as const;

const rowVariants = {
  hidden: { opacity: 0, y: 5 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { type: 'spring' as const, stiffness: 380, damping: 30 },
  },
} as const;

// ── Utility ──────────────────────────────────────────────────────────────────

function formatCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${ns} · ${Math.abs(lon).toFixed(2)}°${ew}`;
}

function formatDistKm(km: number): string {
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

function formatAltFt(meters: number | null): string {
  if (meters === null) return '—';
  return `${Math.round(meters * 3.28084).toLocaleString()} ft`;
}

function formatSpeedKts(ms: number | null): string {
  if (ms === null) return '—';
  return `${Math.round(ms * 1.94384)} kts`;
}

// ── Nearby entity types ───────────────────────────────────────────────────────

interface NearbyAircraft {
  aircraft: Aircraft;
  distKm: number;
}

interface NearbyShip {
  ship: ShipType;
  distKm: number;
}

// ── Sub-components ────────────────────────────────────────────────────────────

function EmptyHint({ icon, message }: { icon: React.ReactNode; message: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10">
      <div className="text-[--text-muted]/40">{icon}</div>
      <p className="text-center font-mono text-xs text-[--text-muted]">{message}</p>
    </div>
  );
}

function NoPointHint() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12">
      <ScanSearch size={24} className="text-[--text-muted]/40" />
      <p className="text-center font-mono text-xs text-[--text-muted]">
        ⇧ Shift + Click on the globe
        <br />
        to set the scan center
      </p>
    </div>
  );
}

// ── Flights tab ───────────────────────────────────────────────────────────────

function FlightRow({ item, onClick }: { item: NearbyAircraft; onClick: () => void }) {
  const rm = useReducedMotion();
  const { aircraft: ac, distKm } = item;
  const label = ac.callsign?.trim() || `[${ac.icao24.toUpperCase()}]`;
  const typeLabel = ac.aircraftType ?? ac.category ?? '';

  return (
    <motion.button
      type="button"
      onClick={onClick}
      variants={rowVariants}
      whileHover={rm ? undefined : { x: 2 }}
      transition={{ type: 'spring', stiffness: 400, damping: 28 }}
      className="w-full border-b border-[--border-subtle]/50 px-4 py-2.5 text-left last:border-b-0 hover:bg-[--accent-amber]/5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <p className="truncate font-mono text-xs font-semibold text-[--text-primary]">
              {label}
            </p>
            {ac.isMilitary && (
              <span className="shrink-0 rounded-sm bg-red-500/20 px-1 py-0.5 font-mono text-[9px] font-bold uppercase text-red-400">
                MIL
              </span>
            )}
          </div>
          {typeLabel && (
            <p className="mt-0.5 truncate font-mono text-[10px] text-[--text-muted]">{typeLabel}</p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className="font-mono text-xs font-bold tabular-nums text-[--accent-amber]">
            {formatDistKm(distKm)}
          </p>
          <p className="font-mono text-[10px] text-[--text-muted]">
            {formatAltFt(ac.altitudeM)} · {formatSpeedKts(ac.velocityMS)}
          </p>
        </div>
      </div>
    </motion.button>
  );
}

function FlightsTab({
  items,
  hasPoint,
  onSelect,
}: {
  items: NearbyAircraft[];
  hasPoint: boolean;
  onSelect: (ac: Aircraft) => void;
}) {
  const rm = useReducedMotion();
  if (!hasPoint) return <NoPointHint />;
  if (items.length === 0) {
    return (
      <EmptyHint
        icon={<Plane size={22} />}
        message="No flights within the scan radius"
      />
    );
  }
  return (
    <>
      <div className="flex items-center justify-between border-b border-[--border-subtle]/50 px-4 py-1.5 shrink-0">
        <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
          Callsign / Type
        </span>
        <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
          Dist · Alt · Speed
        </span>
      </div>
      <motion.div
        className="flex-1 overflow-y-auto"
        variants={listVariants}
        initial={rm ? false : 'hidden'}
        animate="visible"
      >
        {items.map(({ aircraft: ac, distKm }) => (
          <FlightRow
            key={ac.icao24}
            item={{ aircraft: ac, distKm }}
            onClick={() => onSelect(ac)}
          />
        ))}
      </motion.div>
    </>
  );
}

// ── Ships tab ─────────────────────────────────────────────────────────────────

function ShipRow({ item, onClick }: { item: NearbyShip; onClick: () => void }) {
  const rm = useReducedMotion();
  const { ship, distKm } = item;
  const name = ship.name?.trim() || ship.mmsi;

  return (
    <motion.button
      type="button"
      onClick={onClick}
      variants={rowVariants}
      whileHover={rm ? undefined : { x: 2 }}
      transition={{ type: 'spring', stiffness: 400, damping: 28 }}
      className="w-full border-b border-[--border-subtle]/50 px-4 py-2.5 text-left last:border-b-0 hover:bg-[--accent-cyan]/5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-xs font-semibold text-[--text-primary]">{name}</p>
          <p className="mt-0.5 font-mono text-[10px] capitalize text-[--text-muted]">
            {ship.shipType} · MMSI {ship.mmsi}
          </p>
        </div>
        <div className="shrink-0 text-right">
          <p className="font-mono text-xs font-bold tabular-nums text-[--accent-cyan]">
            {formatDistKm(distKm)}
          </p>
          <p className="font-mono text-[10px] text-[--text-muted]">{ship.sog.toFixed(1)} kts SOG</p>
        </div>
      </div>
    </motion.button>
  );
}

function ShipsTab({
  items,
  hasPoint,
  onSelect,
}: {
  items: NearbyShip[];
  hasPoint: boolean;
  onSelect: (ship: ShipType) => void;
}) {
  const rm = useReducedMotion();
  if (!hasPoint) return <NoPointHint />;
  if (items.length === 0) {
    return (
      <EmptyHint
        icon={<Ship size={22} />}
        message="No ships within the scan radius"
      />
    );
  }
  return (
    <>
      <div className="flex items-center justify-between border-b border-[--border-subtle]/50 px-4 py-1.5 shrink-0">
        <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
          Name / Type
        </span>
        <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
          Dist · SOG
        </span>
      </div>
      <motion.div
        className="flex-1 overflow-y-auto"
        variants={listVariants}
        initial={rm ? false : 'hidden'}
        animate="visible"
      >
        {items.map(({ ship, distKm }) => (
          <ShipRow
            key={ship.mmsi}
            item={{ ship, distKm }}
            onClick={() => onSelect(ship)}
          />
        ))}
      </motion.div>
    </>
  );
}

// ── Satellites tab ────────────────────────────────────────────────────────────

function SatelliteRow({
  match,
  nameLookup,
  onClick,
}: {
  match: EyesOnPointMatch;
  nameLookup: Map<number, string>;
  onClick: () => void;
}) {
  const rm = useReducedMotion();
  const name = nameLookup.get(match.noradId) ?? `NORAD ${match.noradId}`;
  const satcatEntry = getSatcatEntry(match.noradId);
  const purpose = satcatEntry
    ? inferPurpose(satcatEntry.OBJECT_NAME, satcatEntry.OBJECT_TYPE)
    : null;

  const elevColor =
    match.elevationDeg >= 60
      ? 'text-emerald-400'
      : match.elevationDeg >= 30
        ? 'text-[--accent-amber]'
        : 'text-[--text-muted]';

  // Non-color cue paired with elevColor (WCAG 1.4.1) — elevation tier as a word.
  const elevLabel =
    match.elevationDeg >= 60 ? 'HIGH' : match.elevationDeg >= 30 ? 'MED' : 'LOW';

  return (
    <motion.button
      type="button"
      onClick={onClick}
      variants={rowVariants}
      whileHover={rm ? undefined : { x: 2 }}
      transition={{ type: 'spring', stiffness: 400, damping: 28 }}
      className="w-full border-b border-[--border-subtle]/50 px-4 py-2.5 text-left last:border-b-0 hover:bg-purple-400/5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-xs font-semibold text-[--text-primary]">{name}</p>
          {purpose && (
            <p className="mt-0.5 truncate font-mono text-[10px] text-[--text-muted]">{purpose}</p>
          )}
        </div>
        <div className="shrink-0 text-right">
          <p className={cn('flex items-center justify-end gap-1 font-mono text-sm font-bold tabular-nums', elevColor)}>
            <span className="text-[9px] font-semibold uppercase tracking-wider">{elevLabel}</span>
            {match.elevationDeg.toFixed(1)}°
          </p>
          <p className="font-mono text-[10px] text-[--text-muted]">
            {Math.round(match.slantKm).toLocaleString()} km
          </p>
        </div>
      </div>
    </motion.button>
  );
}

function SatellitesTab({
  matches,
  nameLookup,
  hasPoint,
  minElevation,
  onSelect,
}: {
  matches: EyesOnPointMatch[];
  nameLookup: Map<number, string>;
  hasPoint: boolean;
  minElevation: number;
  onSelect: (noradId: number) => void;
}) {
  const rm = useReducedMotion();

  if (!hasPoint) return <NoPointHint />;
  if (matches.length === 0) {
    return (
      <EmptyHint
        icon={<Satellite size={22} />}
        message={`No satellites overhead at ≥${minElevation}° elevation`}
      />
    );
  }
  return (
    <>
      <div className="flex items-center justify-between border-b border-[--border-subtle]/50 px-4 py-1.5 shrink-0">
        <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
          Satellite
        </span>
        <span className="font-mono text-[9px] uppercase tracking-widest text-[--text-muted]">
          Elevation · Slant
        </span>
      </div>
      <motion.div
        className="flex-1 overflow-y-auto"
        variants={listVariants}
        initial={rm ? false : 'hidden'}
        animate="visible"
      >
        {matches.map((match) => (
          <SatelliteRow
            key={match.noradId}
            match={match}
            nameLookup={nameLookup}
            onClick={() => onSelect(match.noradId)}
          />
        ))}
      </motion.div>
    </>
  );
}

// ── Tab bar ───────────────────────────────────────────────────────────────────

interface TabButtonProps {
  active: boolean;
  label: string;
  count: number;
  icon: React.ReactNode;
  accentColor: string;
  onClick: () => void;
}

function TabButton({ active, label, count, icon, accentColor, onClick }: TabButtonProps) {
  const rm = useReducedMotion();
  return (
    <button
      type="button"
      onClick={onClick}
      style={active ? { borderColor: accentColor, color: accentColor } : undefined}
      className={cn(
        'flex flex-1 items-center justify-center gap-1.5 border-b-2 py-2 font-mono text-[10px] uppercase tracking-wider transition-colors',
        active
          ? 'border-current'
          : 'border-transparent text-[--text-muted] hover:text-[--text-primary]',
      )}
    >
      {icon}
      {label}
      <motion.span
        key={count}
        initial={rm ? false : { scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 420, damping: 22 }}
        style={active ? { background: `${accentColor}33`, color: accentColor } : undefined}
        className={cn(
          'rounded-sm px-1.5 py-0.5 font-mono text-[9px] font-bold tabular-nums',
          active ? '' : 'bg-[--border-subtle]/60 text-[--text-muted]',
        )}
      >
        {count}
      </motion.span>
    </button>
  );
}

// ── Main panel ────────────────────────────────────────────────────────────────

export function AreaScanPanel() {
  const areaScanEnabled = useAreaScanStore((s) => s.areaScanEnabled);
  const scanPoint = useAreaScanStore((s) => s.scanPoint);
  const scanRadiusKm = useAreaScanStore((s) => s.scanRadiusKm);
  const activeTab = useAreaScanStore((s) => s.activeTab);
  const setAreaScanEnabled = useAreaScanStore((s) => s.setAreaScanEnabled);
  const setScanRadiusKm = useAreaScanStore((s) => s.setScanRadiusKm);
  const setActiveTab = useAreaScanStore((s) => s.setActiveTab);

  // Satellite state
  const tleRecords = useSatellitesStore((s) => s.tleRecords);
  const categoryFilters = useSatellitesStore((s) => s.categoryFilters);
  const eyesOnPointMatches = useSatellitesStore((s) => s.eyesOnPointMatches);
  const _setEyesOnPointMatches = useSatellitesStore((s) => s._setEyesOnPointMatches);

  // Aircraft / ships maps for filtering
  const aircraft = useFlightsStore((s) => s.aircraft);
  const ships = useShipsStore((s) => s.ships);

  // Layer visibility + filter state (mirrors what each globe layer uses)
  const flightsEnabled     = useFlightsStore((s) => s.flightsEnabled);
  const flightTypeFilter   = useFlightsStore((s) => s.flightTypeFilter);
  const minGroundSpeedKts  = useFlightsStore((s) => s.minGroundSpeedKts);
  const shipsEnabled       = useShipsStore((s) => s.shipsEnabled);
  const shipTypeFilters    = useShipsStore((s) => s.shipTypeFilters);
  const minSpeedKnots      = useShipsStore((s) => s.minSpeedKnots);

  // Playback state — currentTime is THROTTLED (not debounced). PlaybackLayer's
  // onTick advances the store clock every frame; a debounce would have its timer
  // perpetually reset and never fire during continuous playback, freezing the
  // membership memos until pause. A 200ms throttle samples the live clock at
  // ~5Hz so membership stays live while playing, scrubbing, and when paused.
  const playbackMode          = usePlaybackStore((s) => s.mode);
  const rawCurrentTime        = usePlaybackStore((s) => s.currentTime);
  const currentTime           = useThrottledValue(rawCurrentTime, 200);
  const playbackFlightTracks  = usePlaybackStore((s) => s.playbackFlightTracks);
  const playbackShipTracks    = usePlaybackStore((s) => s.playbackShipTracks);

  // Debounce radius for the filtering computation (avoids O(n) spam while sliding)
  const debouncedRadius = useDebouncedValue(scanRadiusKm, 200);

  // ── Satellite overhead computation (mirrors EyesOnPointPanel logic) ────────

  const nameLookup = useMemo(() => {
    const map = new Map<number, string>();
    for (const rec of tleRecords) map.set(rec.NORAD_CAT_ID, rec.OBJECT_NAME);
    return map;
  }, [tleRecords]);

  // Pre-index NORAD → category-enabled for O(1) lookup in the hot scan loop.
  const enabledByNoradId = useMemo(
    () => buildEnabledIndex(tleRecords, categoryFilters),
    [tleRecords, categoryFilters],
  );

  // Stable ref so the recompute callback doesn't need to be re-created on each filter change.
  const enabledByNoradIdRef = useRef(enabledByNoradId);
  useEffect(() => {
    enabledByNoradIdRef.current = enabledByNoradId;
  }, [enabledByNoradId]);

  // Warm SATCAT for purpose labels when scan is active
  useEffect(() => {
    if (!areaScanEnabled) return;
    loadSatcat().catch(() => {});
  }, [areaScanEnabled]);

  // Recompute satellite overhead matches and push them to the satellite store
  // (so the globe's satellite layer can apply EoP highlight colouring).
  const recomputeSatellites = useCallback(() => {
    const state = useSatellitesStore.getState();
    const { positions, positionCount } = state;
    const target = useAreaScanStore.getState().scanPoint;

    if (!areaScanEnabled || !target || !positions) {
      _setEyesOnPointMatches([]);
      return;
    }

    const isEnabled = (noradId: number) => enabledByNoradIdRef.current.get(noradId) ?? true;
    const newMatches = findSatellitesOverhead(
      target,
      positions,
      positionCount,
      SAT_MIN_ELEVATION_DEG,
      isEnabled,
    );
    _setEyesOnPointMatches(newMatches);
  }, [areaScanEnabled, _setEyesOnPointMatches]);

  // Subscribe to satellite propagation ticks (~1 Hz) to keep the satellite tab live.
  useEffect(() => {
    if (!areaScanEnabled || !scanPoint) {
      _setEyesOnPointMatches([]);
      return;
    }

    recomputeSatellites();

    let prevPropagatedAt = useSatellitesStore.getState().lastPropagatedAt;
    const unsubscribe = useSatellitesStore.subscribe(() => {
      const next = useSatellitesStore.getState().lastPropagatedAt;
      if (next !== prevPropagatedAt) {
        prevPropagatedAt = next;
        recomputeSatellites();
      }
    });

    return unsubscribe;
  }, [areaScanEnabled, scanPoint, categoryFilters, recomputeSatellites, _setEyesOnPointMatches]);

  // Sync the "EoP highlight" mode in the satellite store — activates the globe's
  // green/dimmed satellite colouring when a scan is active. Uses a direct store
  // action to avoid the side effects (selection clears) of setEyesOnPointEnabled.
  useEffect(() => {
    const active = areaScanEnabled && scanPoint !== null;
    useSatellitesStore.getState()._setEopHighlightEnabled(active);
    return () => {
      useSatellitesStore.getState()._setEopHighlightEnabled(false);
    };
  }, [areaScanEnabled, scanPoint]);

  // ── Nearby flights / ships (useMemo — recomputed on data or param change) ──

  const nearbyFlights: NearbyAircraft[] = useMemo(() => {
    if (!scanPoint || !flightsEnabled) return [];
    const result: NearbyAircraft[] = [];

    if (playbackMode === 'playback') {
      const positions = buildFlightPositionsAt(playbackFlightTracks, currentTime);
      for (const pos of positions) {
        const category = classifyFromDbFlags(pos.dbFlags ?? 0);
        if (!flightTypeFilter[category]) continue;
        if ((pos.gs ?? 0) < minGroundSpeedKts) continue;
        const d = haversineKm(scanPoint.lat, scanPoint.lon, pos.lat, pos.lon);
        if (d <= debouncedRadius) result.push({ aircraft: buildSyntheticAircraft(pos), distKm: d });
      }
    } else {
      for (const ac of aircraft.values()) {
        const category = classifyAircraft(ac.isMilitary, ac.isInteresting);
        if (!flightTypeFilter[category]) continue;
        if ((ac.velocityMS ?? 0) * 1.94384 < minGroundSpeedKts) continue;
        const d = haversineKm(scanPoint.lat, scanPoint.lon, ac.latitude, ac.longitude);
        if (d <= debouncedRadius) result.push({ aircraft: ac, distKm: d });
      }
    }

    result.sort((a, b) => a.distKm - b.distKm);
    return result;
  }, [
    scanPoint, debouncedRadius, aircraft,
    playbackMode, currentTime, playbackFlightTracks,
    flightsEnabled, flightTypeFilter, minGroundSpeedKts,
  ]);

  const nearbyShips: NearbyShip[] = useMemo(() => {
    if (!scanPoint || !shipsEnabled) return [];
    const result: NearbyShip[] = [];

    if (playbackMode === 'playback') {
      const positions = buildShipPositionsAt(playbackShipTracks, currentTime);
      for (const pos of positions) {
        if (shipTypeFilters[classifyShipTypeFromCode(pos.shipTypeCode)] === false) continue;
        if ((pos.sog ?? 0) < minSpeedKnots) continue;
        const d = haversineKm(scanPoint.lat, scanPoint.lon, pos.lat, pos.lon);
        if (d <= debouncedRadius) result.push({ ship: buildSyntheticShip(pos), distKm: d });
      }
    } else {
      // Unified ship feed — AIS ∪ VesselFinder (server-merged into the global
      // feed + viewport densification), already deduped by MMSI with AIS
      // preferred, so a single pass over `ships` covers both sources.
      for (const ship of ships.values()) {
        if (shipTypeFilters[ship.shipType] === false) continue;
        if (ship.sog < minSpeedKnots) continue;
        const d = haversineKm(scanPoint.lat, scanPoint.lon, ship.lat, ship.lon);
        if (d <= debouncedRadius) result.push({ ship, distKm: d });
      }
    }

    result.sort((a, b) => a.distKm - b.distKm);
    return result;
  }, [
    scanPoint, debouncedRadius, ships,
    shipsEnabled, shipTypeFilters, minSpeedKnots,
    playbackMode, currentTime, playbackShipTracks,
  ]);

  // ── Close / keyboard ──────────────────────────────────────────────────────

  // Click handlers — inject synthetic entities into stores when in playback
  // mode so the inspector can populate from store lookup (same as PlaybackLayer).
  // Each handler also clears the OTHER selection stores (bidirectional clearing)
  // so only one inspector panel is open at a time.
  const handleSelectFlight = useCallback((ac: Aircraft) => {
    useShipsStore.getState().setSelectedMmsi(null);
    useSatellitesStore.getState().setSelectedSatellite(null);
    if (playbackMode === 'playback') {
      useFlightsStore.getState().setAircraft(new Map([[ac.icao24, ac]]));
    }
    useFlightsStore.getState().setSelectedAircraft(ac.icao24);
  }, [playbackMode]);

  const handleSelectShip = useCallback((ship: ShipType) => {
    useFlightsStore.getState().setSelectedAircraft(null);
    useSatellitesStore.getState().setSelectedSatellite(null);
    if (playbackMode === 'playback') {
      useShipsStore.getState().upsertShips([ship]);
    }
    useShipsStore.getState().setSelectedMmsi(ship.mmsi);
  }, [playbackMode]);

  const handleSelectSatellite = useCallback((noradId: number) => {
    useFlightsStore.getState().setSelectedAircraft(null);
    useShipsStore.getState().setSelectedMmsi(null);
    useSatellitesStore.getState().setSelectedSatellite(noradId);
  }, []);

  const close = useCallback(() => setAreaScanEnabled(false), [setAreaScanEnabled]);

  useEffect(() => {
    if (!areaScanEnabled) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [areaScanEnabled, close]);

  // I5: while Shift is held during an active scan, show a crosshair cursor over
  // the globe to advertise the Shift+Click "set scan center" affordance. The
  // body class is consumed by a `.cesium-widget` rule in globals.css.
  useEffect(() => {
    if (!areaScanEnabled) return;
    const arm = (on: boolean) => document.body.classList.toggle('area-scan-arming', on);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') arm(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') arm(false);
    };
    const disarm = () => arm(false);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', disarm);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', disarm);
      arm(false);
    };
  }, [areaScanEnabled]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      useSatellitesStore.getState()._setEopHighlightEnabled(false);
      useSatellitesStore.getState()._setEyesOnPointMatches([]);
    };
  }, []);

  const coordLabel = scanPoint ? formatCoord(scanPoint.lat, scanPoint.lon) : null;

  return (
    <>
      <FirstRunHint />
      <AnimatePresence>
        {areaScanEnabled && (
        <motion.aside
          key="area-scan-panel"
          initial={{ x: 40, opacity: 0 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 40, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 300, damping: 30 }}
          role="dialog"
          aria-label="Area Scan — nearby entities"
          aria-modal="false"
          style={{ width: AREA_SCAN_PANEL_WIDTH, borderTop: '2px solid var(--accent-amber)' }}
          className="pointer-events-auto fixed right-4 top-16 z-50 flex max-h-[calc(100vh-5rem)] flex-col rounded-lg panel-glass"
        >
          <div className="scanline-overlay absolute inset-0 rounded-lg" />

          {/* Header */}
          <header className="relative z-10 flex items-center justify-between border-b border-[--border-subtle] px-4 py-3 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <ScanSearch size={14} className="shrink-0 text-[--accent-amber]" />
              <div className="min-w-0">
                <h2 className="font-mono text-sm font-bold tracking-wide text-[--accent-amber]">
                  AREA SCAN
                </h2>
                {coordLabel && (
                  <p className="truncate font-mono text-[10px] text-[--text-muted]">
                    {coordLabel}
                  </p>
                )}
              </div>
            </div>
            <Button
              variant="ghost"
              size="icon"
              onClick={close}
              aria-label="Close Area Scan panel"
              className="shrink-0"
            >
              <X size={14} />
            </Button>
          </header>

          {/* Radius slider */}
          <div className="relative z-10 border-b border-[--border-subtle] px-4 py-3 shrink-0">
            <div className="flex items-center justify-between mb-2">
              <span className="font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
                Radius
              </span>
              <span className="font-mono text-xs font-bold tabular-nums text-[--accent-amber]">
                {scanRadiusKm.toLocaleString()} km
              </span>
            </div>
            <Slider
              min={MIN_SCAN_RADIUS_KM}
              max={MAX_SCAN_RADIUS_KM}
              step={1}
              value={[scanRadiusKm]}
              onValueChange={([v]) => {
                if (v !== undefined) setScanRadiusKm(v);
              }}
              aria-label="Scan radius in kilometres"
            />
            <div className="mt-1 flex justify-between font-mono text-[9px] text-[--text-muted]/50">
              <span>{MIN_SCAN_RADIUS_KM} km</span>
              <span>{MAX_SCAN_RADIUS_KM} km</span>
            </div>
          </div>

          {/* Tab bar */}
          <div className="relative z-10 flex border-b border-[--border-subtle] shrink-0">
            <TabButton
              active={activeTab === 'flights'}
              label="Flights"
              count={nearbyFlights.length}
              icon={<Plane size={10} />}
              accentColor="#f59e0b"
              onClick={() => setActiveTab('flights')}
            />
            <TabButton
              active={activeTab === 'ships'}
              label="Ships"
              count={nearbyShips.length}
              icon={<Ship size={10} />}
              accentColor="#22d3ee"
              onClick={() => setActiveTab('ships')}
            />
            <TabButton
              active={activeTab === 'satellites'}
              label="Sats"
              count={eyesOnPointMatches.length}
              icon={<Satellite size={10} />}
              accentColor="#a78bfa"
              onClick={() => setActiveTab('satellites')}
            />
          </div>

          {/* Tab body */}
          <div className="relative z-10 flex min-h-0 flex-1 flex-col overflow-hidden">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -4 }}
                transition={{ duration: 0.15 }}
                className="flex flex-1 flex-col min-h-0"
              >
                {activeTab === 'flights' && (
                  <FlightsTab items={nearbyFlights} hasPoint={scanPoint !== null} onSelect={handleSelectFlight} />
                )}
                {activeTab === 'ships' && (
                  <ShipsTab items={nearbyShips} hasPoint={scanPoint !== null} onSelect={handleSelectShip} />
                )}
                {activeTab === 'satellites' && (
                  <SatellitesTab
                    matches={eyesOnPointMatches}
                    nameLookup={nameLookup}
                    hasPoint={scanPoint !== null}
                    minElevation={SAT_MIN_ELEVATION_DEG}
                    onSelect={handleSelectSatellite}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.aside>
      )}
      </AnimatePresence>
    </>
  );
}
