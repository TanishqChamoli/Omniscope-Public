import {
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Command as CommandIcon,
  Search,
  Layers,
  Camera,
  MapPin,
  Keyboard,
  X,
  Plane,
  Activity,
  Satellite,
  Ship,
  Flame,
  Mountain,
  Zap,
  ScanSearch,
  Cable,
  Ban,
  AlertTriangle,
  Globe,
  Map,
  Sun,
  Type,
  Eye,
  ChevronRight,
  Navigation,
  OctagonAlert,
  PlaneTakeoff,
  Spline,
  Image as ImageIcon,
  Orbit,
  Anchor,
  Shield,
  ShieldAlert,
  Factory,
  Radiation,
  Server,
  Waypoints,
  TowerControl,
  type LucideIcon,
} from 'lucide-react';
import { LAYER_DEFS } from '@/components/layer-panel/layer-defs';
import { PRESETS } from '@/components/camera/presets';
import { useFlyTo } from '@/components/camera/useFlyTo';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { parseCoordsString, matchCities } from './FlyToSearch';
import {
  buildFlightCandidates,
  buildShipCandidates,
  buildSatelliteCandidates,
  buildPortCandidates,
  getSatellitePosition,
  satelliteFlyHeight,
  searchEntities,
  DEFAULT_PER_GROUP_LIMIT,
  type RankedEntity,
  type EntityKind,
} from '@/lib/search';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';

// Stores
import { useAppStore } from '@/store/useAppStore';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import { useQuakesStore } from '@/store/useQuakesStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useWildfiresStore } from '@/store/useWildfiresStore';
import { useVolcanoesStore } from '@/store/useVolcanoesStore';
import { useEventsStore } from '@/store/useEventsStore';
import { useAreaScanStore } from '@/store/useAreaScanStore';
import { useCablesStore } from '@/store/useCablesStore';
import { useNoFlyStore } from '@/store/useNoFlyStore';
import { useAirspaceStore } from '@/store/useAirspaceStore';
import { useTfrStore } from '@/store/useTfrStore';
import { useGpsJamStore } from '@/store/useGpsJamStore';
import { useEmergencySquawksStore } from '@/store/useEmergencySquawksStore';
import { useSurveillanceStore } from '@/store/useSurveillanceStore';
import { useTectonicStore } from '@/store/useTectonicStore';
import { useGibsStore } from '@/store/useGibsStore';
import { useAuroraStore } from '@/store/useAuroraStore';
import { usePortsStore } from '@/store/usePortsStore';
import { useAirportsStore } from '@/store/useAirportsStore';
import { useMilitaryBasesStore } from '@/store/useMilitaryBasesStore';
import { usePowerPlantsStore } from '@/store/usePowerPlantsStore';
import { useNuclearStore } from '@/store/useNuclearStore';
import { usePeeringDbStore } from '@/store/usePeeringDbStore';
import { useSanctionsStore } from '@/store/useSanctionsStore';
import { usePipelinesStore } from '@/store/usePipelinesStore';

// ─── Layer metadata ────────────────────────────────────────────────────────────

const LAYER_LABELS: Record<string, string> = {
  flights:            'Flights',
  earthquakes:        'Earthquakes',
  satellites:         'Satellites',
  ships:              'Ships',
  wildfires:          'Wildfires',
  volcanoes:          'Volcanoes',
  events:             'Events',
  'area-scan':        'Area Scan',
  'submarine-cables': 'Submarine Cables',
  seaports:           'Seaports',
  airports:           'Airports / Airfields',
  'military-bases':   'Military Bases',
  'power-plants':     'Power Plants',
  'nuclear-plants':   'Nuclear Facilities',
  'internet-infrastructure': 'Internet Infrastructure',
  pipelines:          'Oil & Gas Pipelines',
  'no-fly-zones':     'No-Fly Zones',
  'restricted-airspace': 'Restricted Airspace',
  tfr:                'Active TFRs',
  'gps-jamming':      'GPS Jamming',
  'emergency-squawks':     'Emergency Squawks',
  'surveillance-aircraft': 'Surveillance Aircraft',
  'sanctioned-vessels':    'Sanctioned Vessels',
  'tectonic-plates':  'Tectonic Plates',
  'gibs-imagery':     'GIBS Imagery',
  'aurora-oval':      'Aurora Oval',
  terrain:            'Terrain',
  imagery:            'Imagery',
  lighting:           'Lighting',
  'place-labels':     'Place Labels',
  photoreal:          'Photoreal 3D Tiles',
};

const LAYER_ICONS: Record<string, LucideIcon> = {
  flights:            Plane,
  earthquakes:        Activity,
  satellites:         Satellite,
  ships:              Ship,
  wildfires:          Flame,
  volcanoes:          Mountain,
  events:             Zap,
  'area-scan':        ScanSearch,
  'submarine-cables': Cable,
  seaports:           Anchor,
  airports:           TowerControl,
  'military-bases':   Shield,
  'power-plants':     Factory,
  'nuclear-plants':   Radiation,
  'internet-infrastructure': Server,
  pipelines:          Waypoints,
  'no-fly-zones':     Ban,
  'restricted-airspace': OctagonAlert,
  tfr:                PlaneTakeoff,
  'gps-jamming':      AlertTriangle,
  'emergency-squawks':     AlertTriangle,
  'surveillance-aircraft': ScanSearch,
  'sanctioned-vessels':    ShieldAlert,
  'tectonic-plates':  Spline,
  'gibs-imagery':     ImageIcon,
  'aurora-oval':      Orbit,
  terrain:            Globe,
  imagery:            Map,
  lighting:           Sun,
  'place-labels':     Type,
  photoreal:          Eye,
};

// ─── Layer enabled state hook (reads from all relevant stores) ─────────────────

function useLayerEnabledMap(): Record<string, boolean> {
  const flightsEnabled    = useFlightsStore((s) => s.flightsEnabled);
  const satellitesEnabled = useSatellitesStore((s) => s.satellitesEnabled);
  const quakesEnabled     = useQuakesStore((s) => s.quakesEnabled);
  const shipsEnabled      = useShipsStore((s) => s.shipsEnabled);
  const wildfiresEnabled  = useWildfiresStore((s) => s.wildfiresEnabled);
  const volcanoesEnabled  = useVolcanoesStore((s) => s.volcanoesEnabled);
  const eventsEnabled     = useEventsStore((s) => s.eventsEnabled);
  const areaScanEnabled   = useAreaScanStore((s) => s.areaScanEnabled);
  const cablesEnabled     = useCablesStore((s) => s.cablesEnabled);
  const portsEnabled      = usePortsStore((s) => s.portsEnabled);
  const airportsEnabled   = useAirportsStore((s) => s.airportsEnabled);
  const militaryBasesEnabled = useMilitaryBasesStore((s) => s.militaryBasesEnabled);
  const powerPlantsEnabled = usePowerPlantsStore((s) => s.powerPlantsEnabled);
  const nuclearEnabled    = useNuclearStore((s) => s.nuclearEnabled);
  const peeringDbEnabled  = usePeeringDbStore((s) => s.peeringDbEnabled);
  const pipelinesEnabled  = usePipelinesStore((s) => s.pipelinesEnabled);
  const noFlyEnabled      = useNoFlyStore((s) => s.enabled);
  const airspaceEnabled   = useAirspaceStore((s) => s.airspaceEnabled);
  const tfrEnabled        = useTfrStore((s) => s.tfrEnabled);
  const gpsJamEnabled     = useGpsJamStore((s) => s.gpsJamEnabled);
  const emergencySquawksEnabled = useEmergencySquawksStore((s) => s.enabled);
  const surveillanceEnabled     = useSurveillanceStore((s) => s.enabled);
  const sanctionsEnabled        = useSanctionsStore((s) => s.enabled);
  const tectonicEnabled   = useTectonicStore((s) => s.tectonicEnabled);
  const gibsEnabled       = useGibsStore((s) => s.gibsEnabled);
  const auroraEnabled     = useAuroraStore((s) => s.auroraEnabled);
  const terrainEnabled    = useAppStore((s) => s.terrainEnabled);
  const imageryEnabled    = useAppStore((s) => s.imageryEnabled);
  const lightingEnabled   = useAppStore((s) => s.lightingEnabled);
  const showPlaceLabels   = useAppStore((s) => s.showPlaceLabels);
  const photorealEnabled  = useAppStore((s) => s.photorealEnabled);

  return {
    flights:            flightsEnabled,
    earthquakes:        quakesEnabled,
    satellites:         satellitesEnabled,
    ships:              shipsEnabled,
    wildfires:          wildfiresEnabled,
    volcanoes:          volcanoesEnabled,
    events:             eventsEnabled,
    'area-scan':        areaScanEnabled,
    'submarine-cables': cablesEnabled,
    seaports:           portsEnabled,
    airports:           airportsEnabled,
    'military-bases':   militaryBasesEnabled,
    'power-plants':     powerPlantsEnabled,
    'nuclear-plants':   nuclearEnabled,
    'internet-infrastructure': peeringDbEnabled,
    pipelines:          pipelinesEnabled,
    'no-fly-zones':     noFlyEnabled,
    'restricted-airspace': airspaceEnabled,
    tfr:                tfrEnabled,
    'gps-jamming':      gpsJamEnabled,
    'emergency-squawks':     emergencySquawksEnabled,
    'surveillance-aircraft': surveillanceEnabled,
    'sanctioned-vessels':    sanctionsEnabled,
    'tectonic-plates':  tectonicEnabled,
    'gibs-imagery':     gibsEnabled,
    'aurora-oval':      auroraEnabled,
    terrain:            terrainEnabled,
    imagery:            imageryEnabled,
    lighting:           lightingEnabled,
    'place-labels':     showPlaceLabels,
    photoreal:          photorealEnabled,
  };
}

/** Imperative layer toggle — reads store state directly, no hook context needed. */
function toggleLayer(layerId: string): void {
  switch (layerId) {
    case 'flights':            { const s = useFlightsStore.getState();    s.setFlightsEnabled(!s.flightsEnabled);                          break; }
    case 'earthquakes':        { const s = useQuakesStore.getState();     s.setQuakesEnabled(!s.quakesEnabled);                            break; }
    case 'satellites':         { const s = useSatellitesStore.getState(); s.setSatellitesEnabled(!s.satellitesEnabled);                    break; }
    case 'ships':              { const s = useShipsStore.getState();      s.setShipsEnabled(!s.shipsEnabled);                              break; }
    case 'wildfires':          { const s = useWildfiresStore.getState();  s.setWildfiresEnabled(!s.wildfiresEnabled);                      break; }
    case 'volcanoes':          { const s = useVolcanoesStore.getState();  s.setVolcanoesEnabled(!s.volcanoesEnabled);                      break; }
    case 'events':             { const s = useEventsStore.getState();     s.setEventsEnabled(!s.eventsEnabled);                            break; }
    case 'area-scan':          { const s = useAreaScanStore.getState();   s.setAreaScanEnabled(!s.areaScanEnabled);                        break; }
    case 'submarine-cables':   { const s = useCablesStore.getState();     s.setCablesEnabled(!s.cablesEnabled);                            break; }
    case 'seaports':           { const s = usePortsStore.getState();      s.setPortsEnabled(!s.portsEnabled);                              break; }
    case 'airports':           { const s = useAirportsStore.getState();   s.setAirportsEnabled(!s.airportsEnabled);                        break; }
    case 'military-bases':     { const s = useMilitaryBasesStore.getState(); s.setMilitaryBasesEnabled(!s.militaryBasesEnabled);           break; }
    case 'power-plants':       { const s = usePowerPlantsStore.getState(); s.setPowerPlantsEnabled(!s.powerPlantsEnabled);                  break; }
    case 'nuclear-plants':     { const s = useNuclearStore.getState();     s.setNuclearEnabled(!s.nuclearEnabled);                          break; }
    case 'internet-infrastructure': { const s = usePeeringDbStore.getState(); s.setPeeringDbEnabled(!s.peeringDbEnabled);               break; }
    case 'pipelines':          { const s = usePipelinesStore.getState(); s.setPipelinesEnabled(!s.pipelinesEnabled);                  break; }
    case 'no-fly-zones':       { const s = useNoFlyStore.getState();      s.setEnabled(!s.enabled);                                        break; }
    case 'restricted-airspace': { const s = useAirspaceStore.getState();   s.setAirspaceEnabled(!s.airspaceEnabled);                       break; }
    case 'tfr':                { const s = useTfrStore.getState();        s.setTfrEnabled(!s.tfrEnabled);                                  break; }
    case 'gps-jamming':        { const s = useGpsJamStore.getState();     s.setGpsJamEnabled(!s.gpsJamEnabled);                            break; }
    case 'emergency-squawks':  { const s = useEmergencySquawksStore.getState(); s.setEnabled(!s.enabled);                                 break; }
    case 'surveillance-aircraft': { const s = useSurveillanceStore.getState();  s.setEnabled(!s.enabled);                                 break; }
    case 'sanctioned-vessels':    { const s = useSanctionsStore.getState();     s.setEnabled(!s.enabled);                                 break; }
    case 'tectonic-plates':    { const s = useTectonicStore.getState();   s.setTectonicEnabled(!s.tectonicEnabled);                        break; }
    case 'gibs-imagery':       { const s = useGibsStore.getState();       s.setGibsEnabled(!s.gibsEnabled);                                break; }
    case 'aurora-oval':        { const s = useAuroraStore.getState();     s.setAuroraEnabled(!s.auroraEnabled);                            break; }
    case 'terrain':            { const s = useAppStore.getState();        s.setTerrainEnabled(!s.terrainEnabled);                          break; }
    case 'imagery':            { const s = useAppStore.getState();        s.setImageryEnabled(!s.imageryEnabled);                          break; }
    case 'lighting':           { const s = useAppStore.getState();        s.setLightingEnabled(!s.lightingEnabled);                        break; }
    case 'place-labels':       { const s = useAppStore.getState();        s.setShowPlaceLabels(!s.showPlaceLabels);                        break; }
    case 'photoreal':          { const s = useAppStore.getState();        s.setPhotorealEnabled(!s.photorealEnabled);                      break; }
  }
}

// ─── Command item type ─────────────────────────────────────────────────────────

/** Camera fly-to heights (metres) per surface entity kind — match SearchBox. */
const FLIGHT_FLY_HEIGHT_M = 150_000;
const SHIP_FLY_HEIGHT_M = 50_000;
const PORT_FLY_HEIGHT_M = 50_000;

/** Row icon per searchable entity kind. */
const ENTITY_KIND_ICON: Record<EntityKind, LucideIcon> = {
  flight: Plane,
  ship: Ship,
  satellite: Satellite,
  port: Anchor,
};

/** Section header per searchable entity kind (grouped above the commands). */
const ENTITY_KIND_SECTION: Record<EntityKind, string> = {
  flight: 'FLIGHTS',
  ship: 'SHIPS',
  satellite: 'SATELLITES',
  port: 'PORTS',
};

type CommandKind = 'layer' | 'preset' | 'fly-city' | 'fly-coords' | 'action' | EntityKind;

interface CommandItem {
  id: string;
  kind: CommandKind;
  icon: LucideIcon;
  label: string;
  sublabel?: string;
  badge?: string;
  badgeOn?: boolean; // true = green, false = muted
  onSelect: () => void;
}

// ─── Helpers ───────────────────────────────────────────────────────────────────

function fuzzyMatch(haystack: string, needle: string): boolean {
  if (!needle) return true;
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  return h.includes(n);
}

// ─── Main component ────────────────────────────────────────────────────────────

/**
 * Global command palette (⌘K / Ctrl+K).
 *
 * Sections (a query filters all of them; entity matches rank first):
 * - **Entities** — live ships / flights / satellites / ports matched by name or
 *   identifier (MMSI / callsign / hex / NORAD id). Selecting one enables its
 *   layer if needed, sets that layer's selection (opening its inspector and
 *   cross-clearing the others), and flies the camera to its current position —
 *   completing the "copy an entity name from its inspector → paste here to
 *   re-find it" workflow.
 * - **Layers** — toggle any layer on/off (driven by LAYER_DEFS)
 * - **Camera presets** — fly to any named camera bookmark
 * - **Fly to** — coordinate string or city name
 * - **Actions** — open keyboard shortcuts overlay
 *
 * Entity matching is a pure, unit-tested helper ({@link searchEntities}) fed
 * candidate lists built from the live stores; it only searches already-loaded
 * data (never fetches) and runs on a short debounce so command/toggle filtering
 * stays instant.
 *
 * Keyboard navigation: ↑↓ navigate, Enter select, Esc close.
 * Communicates via the `omniscope:toggleCommandPalette` custom event (from
 * `useGlobalKeyboard`) and `omniscope:flyToPreset` / `omniscope:flyToCoords`
 * (via `useFlyTo`).
 */
export function CommandPalette() {
  const [open, setOpen]         = useState(false);
  const [query, setQuery]       = useState('');
  const [focusedIdx, setFocused] = useState(0);

  const inputRef    = useRef<HTMLInputElement>(null);
  const panelRef    = useRef<HTMLDivElement>(null);
  const listRef     = useRef<HTMLDivElement>(null);
  const itemRefs    = useRef<(HTMLButtonElement | null)[]>([]);

  const flyTo       = useFlyTo();
  const enabledMap  = useLayerEnabledMap();

  // ── Entity-search data: subscribed always, but only indexed while open so the
  //    flights/ships polls do no candidate work when the palette is closed. ──
  const aircraft   = useFlightsStore((s) => s.aircraft);
  const ships      = useShipsStore((s) => s.ships);
  const tleRecords = useSatellitesStore((s) => s.tleRecords);
  const ports      = usePortsStore((s) => s.ports);

  // Debounced query that drives entity search only; layer/command filtering
  // stays on the instant `query` so the palette never feels laggy.
  const [entityQuery, setEntityQuery] = useState('');

  // ── Open/close via global event ──
  useEffect(() => {
    const handler = () => {
      setOpen((v) => {
        if (!v) {
          // Reset on open
          setQuery('');
          setFocused(0);
        }
        return !v;
      });
    };
    window.addEventListener('omniscope:toggleCommandPalette', handler);
    return () => window.removeEventListener('omniscope:toggleCommandPalette', handler);
  }, []);

  // ── Trap focus within the palette while open; restore on close ──
  useFocusTrap({ active: open, containerRef: panelRef, initialFocusRef: inputRef });

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setEntityQuery('');
    setFocused(0);
  }, []);

  // ── Debounce the query feeding entity search (~120ms) so ranking thousands of
  //    candidates doesn't run on every keystroke. ──
  useEffect(() => {
    const t = setTimeout(() => setEntityQuery(query.trim()), 120);
    return () => clearTimeout(t);
  }, [query]);

  // ── Build entity candidate lists from the live stores, only while open. ──
  const flightCandidates = useMemo(
    () => (open ? buildFlightCandidates(aircraft.values()) : []),
    [open, aircraft],
  );
  const shipCandidates = useMemo(
    () => (open ? buildShipCandidates(ships.values()) : []),
    [open, ships],
  );
  const satelliteCandidates = useMemo(
    () => (open ? buildSatelliteCandidates(tleRecords) : []),
    [open, tleRecords],
  );
  const portCandidates = useMemo(
    () => (open ? buildPortCandidates(ports) : []),
    [open, ports],
  );

  // Ranked, grouped, per-category-capped entity matches for the debounced query.
  const entityGroups = useMemo(
    () =>
      searchEntities(
        entityQuery,
        {
          flights: flightCandidates,
          ships: shipCandidates,
          satellites: satelliteCandidates,
          ports: portCandidates,
        },
        DEFAULT_PER_GROUP_LIMIT,
      ),
    [entityQuery, flightCandidates, shipCandidates, satelliteCandidates, portCandidates],
  );

  // ── Select an entity result: enable its layer if off, set that layer's
  //    selection (which opens its inspector + triggers the cross-clear), enforce
  //    the single-panel invariant explicitly, and fly the camera to its current
  //    position. Mirrors the SearchBox selection wiring. ──
  const selectEntityResult = useCallback(
    (r: RankedEntity) => {
      switch (r.kind) {
        case 'flight': {
          const s = useFlightsStore.getState();
          if (!s.flightsEnabled) s.setFlightsEnabled(true);
          s.setSelectedAircraft(r.id);
          clearOtherSelections('flights');
          if (r.lat !== null && r.lon !== null) {
            flyTo({ longitude: r.lon, latitude: r.lat, height: FLIGHT_FLY_HEIGHT_M, pitch: -45 });
          }
          break;
        }
        case 'ship': {
          const s = useShipsStore.getState();
          if (!s.shipsEnabled) s.setShipsEnabled(true);
          s.setSelectedMmsi(r.id);
          clearOtherSelections('ships');
          if (r.lat !== null && r.lon !== null) {
            flyTo({ longitude: r.lon, latitude: r.lat, height: SHIP_FLY_HEIGHT_M, pitch: -45 });
          }
          break;
        }
        case 'satellite': {
          const s = useSatellitesStore.getState();
          if (!s.satellitesEnabled) s.setSatellitesEnabled(true);
          const noradId = Number(r.id);
          s.setSelectedSatellite(noradId);
          clearOtherSelections('satellites');
          // Live position is resolved lazily from the packed propagation array.
          const pos = getSatellitePosition(noradId, s.positions, s.positionCount);
          if (pos) {
            flyTo({
              longitude: pos.lon,
              latitude: pos.lat,
              height: satelliteFlyHeight(pos.altitudeKm),
            });
          }
          break;
        }
        case 'port': {
          const s = usePortsStore.getState();
          if (!s.portsEnabled) s.setPortsEnabled(true);
          s.setSelectedPortId(r.id);
          clearOtherSelections('ports');
          if (r.lat !== null && r.lon !== null) {
            flyTo({ longitude: r.lon, latitude: r.lat, height: PORT_FLY_HEIGHT_M, pitch: -45 });
          }
          break;
        }
      }
      close();
    },
    [flyTo, close],
  );

  // ── Build flat command list ──
  const items = useMemo<CommandItem[]>(() => {
    const q = query.trim();
    const result: CommandItem[] = [];

    // ENTITY results first — the paste-an-entity-name-to-re-find workflow makes a
    // matching ship/flight/satellite/port the most likely intent. Each group is
    // already ranked + capped by searchEntities; render them in group order.
    for (const group of entityGroups) {
      for (const r of group.results) {
        result.push({
          id: `entity-${r.kind}-${r.id}`,
          kind: r.kind,
          icon: ENTITY_KIND_ICON[r.kind],
          label: r.label,
          sublabel: r.sublabel,
          onSelect: () => selectEntityResult(r),
        });
      }
    }

    // LAYER commands
    for (const def of LAYER_DEFS) {
      if (def.placeholder) continue;
      const label = LAYER_LABELS[def.id] ?? def.id;
      if (!fuzzyMatch(label, q) && !fuzzyMatch(def.id, q)) continue;
      const Icon = LAYER_ICONS[def.id] ?? Layers;
      const enabled = enabledMap[def.id] ?? false;
      result.push({
        id: `layer-${def.id}`,
        kind: 'layer',
        icon: Icon,
        label,
        sublabel: def.section.toUpperCase(),
        badge: enabled ? 'ON' : 'OFF',
        badgeOn: enabled,
        onSelect: () => { toggleLayer(def.id); close(); },
      });
    }

    // CAMERA PRESET commands
    for (const preset of PRESETS) {
      if (!fuzzyMatch(preset.label, q) && !fuzzyMatch(preset.description ?? '', q)) continue;
      result.push({
        id: `preset-${preset.id}`,
        kind: 'preset',
        icon: Camera,
        label: preset.label,
        sublabel: preset.description,
        onSelect: () => {
          flyTo({ presetId: preset.id });
          close();
        },
      });
    }

    // FLY-TO CITY suggestions
    if (q.length >= 2) {
      const cities = matchCities(q, 4);
      for (const city of cities) {
        result.push({
          id: `city-${city.name}`,
          kind: 'fly-city',
          icon: MapPin,
          label: city.name,
          sublabel: `${city.lat.toFixed(2)}, ${city.lon.toFixed(2)}`,
          onSelect: () => {
            flyTo({ longitude: city.lon, latitude: city.lat, height: city.height, pitch: -45 });
            close();
          },
        });
      }
    }

    // FLY-TO COORD suggestion
    const coords = q ? parseCoordsString(q) : null;
    if (coords) {
      result.push({
        id: 'fly-coords',
        kind: 'fly-coords',
        icon: Navigation,
        label: `Fly to ${coords.lat.toFixed(4)}, ${coords.lon.toFixed(4)}`,
        sublabel: 'Coordinates',
        onSelect: () => {
          flyTo({ longitude: coords.lon, latitude: coords.lat, height: 200_000, pitch: -45 });
          close();
        },
      });
    }

    // ACTION — open keyboard shortcuts (only when query is empty or matches)
    if (fuzzyMatch('keyboard shortcuts help', q)) {
      result.push({
        id: 'action-shortcuts',
        kind: 'action',
        icon: Keyboard,
        label: 'Keyboard Shortcuts',
        sublabel: 'Show all keyboard shortcuts',
        onSelect: () => {
          window.dispatchEvent(new CustomEvent('omniscope:toggleShortcuts'));
          close();
        },
      });
    }

    return result;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, enabledMap, flyTo, close, entityGroups, selectEntityResult]);

  // Clamp focused index when items list changes
  useEffect(() => {
    setFocused((prev) => Math.min(prev, Math.max(0, items.length - 1)));
  }, [items.length]);

  // Scroll focused item into view
  useEffect(() => {
    itemRefs.current[focusedIdx]?.scrollIntoView({ block: 'nearest' });
  }, [focusedIdx]);

  // ── Keyboard navigation inside the input ──
  const handleInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setFocused((v) => (v + 1) % Math.max(1, items.length));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setFocused((v) => (v - 1 + Math.max(1, items.length)) % Math.max(1, items.length));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      items[focusedIdx]?.onSelect();
      return;
    }
  };

  // ── Section grouping for display ──
  const KIND_SECTION_LABEL: Record<CommandKind, string> = {
    ...ENTITY_KIND_SECTION,
    layer:      'LAYERS',
    preset:     'CAMERA PRESETS',
    'fly-city': 'FLY TO',
    'fly-coords': 'FLY TO',
    action:     'ACTIONS',
  };

  // Build sections: group consecutive items of the same section label
  const sections: { label: string; items: (CommandItem & { flatIdx: number })[] }[] = [];
  let flatIdx = 0;
  let currentSection: (typeof sections)[number] | undefined;
  for (const item of items) {
    const sLabel = KIND_SECTION_LABEL[item.kind];
    if (!currentSection || currentSection.label !== sLabel) {
      currentSection = { label: sLabel, items: [] };
      sections.push(currentSection);
    }
    currentSection.items.push({ ...item, flatIdx: flatIdx++ });
  }

  // The focused option's id, surfaced via the input's aria-activedescendant so
  // screen readers announce the active item while DOM focus stays in the input.
  const activeId =
    items.length > 0 && items[focusedIdx] ? `cp-item-${items[focusedIdx].id}` : undefined;

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop */}
          <motion.div
            key="cp-bd"
            className="fixed inset-0 z-[130] bg-black/60 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            onClick={close}
          />

          {/* Centering wrapper */}
          <div className="pointer-events-none fixed inset-0 z-[131] flex items-start justify-center pt-[12vh]">
            <motion.div
              key="cp-panel"
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-label="Command palette"
              aria-describedby="cp-footer-hint"
              className="pointer-events-auto mx-4 w-full max-w-[580px]"
              initial={{ opacity: 0, scale: 0.97, y: -10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: -10 }}
              transition={{ duration: 0.15, ease: 'easeOut' }}
            >
              <div className="overflow-hidden rounded border border-[--border-subtle] bg-[--bg-panel]/96 shadow-2xl backdrop-blur-xl">
                {/* Search input row */}
                <div className="flex items-center gap-3 border-b border-[--border-subtle] px-4 py-3">
                  <Search size={15} className="shrink-0 text-[--text-muted]" />
                  <input
                    ref={inputRef}
                    type="text"
                    value={query}
                    onChange={(e) => { setQuery(e.target.value); setFocused(0); }}
                    onKeyDown={handleInputKeyDown}
                    placeholder="Search ships, flights, satellites, ports, layers…"
                    className="flex-1 bg-transparent font-mono text-sm text-[--text-primary] placeholder:text-[--text-muted]/40 focus:outline-none"
                    aria-label="Command palette search"
                    role="combobox"
                    aria-expanded={true}
                    aria-controls="cp-listbox"
                    aria-activedescendant={activeId}
                    aria-autocomplete="list"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    onClick={close}
                    className="shrink-0 text-[--text-muted] transition-colors hover:text-[--text-primary]"
                    aria-label="Close command palette"
                  >
                    <X size={14} />
                  </button>
                </div>

                {/* Results list */}
                <div
                  ref={listRef}
                  id="cp-listbox"
                  className="max-h-[55vh] overflow-y-auto"
                  role="listbox"
                  aria-label="Commands"
                >
                  {items.length === 0 ? (
                    <div className="px-4 py-8 text-center font-mono text-xs text-[--text-muted]/50">
                      No results for "{query}"
                    </div>
                  ) : (
                    sections.map((section) => (
                      <div key={section.label + section.items[0]?.id}>
                        {/* Section header */}
                        <div className="sticky top-0 z-10 bg-[--bg-panel]/96 px-4 py-1.5 backdrop-blur-sm">
                          <span className="font-mono text-[10px] uppercase tracking-widest text-[--text-muted]/50">
                            {section.label}
                          </span>
                        </div>

                        {/* Section items */}
                        {section.items.map((item) => {
                          const Icon = item.icon;
                          const isFocused = item.flatIdx === focusedIdx;
                          return (
                            <button
                              key={item.id}
                              id={`cp-item-${item.id}`}
                              ref={(el) => { itemRefs.current[item.flatIdx] = el; }}
                              onClick={item.onSelect}
                              onMouseEnter={() => setFocused(item.flatIdx)}
                              role="option"
                              aria-selected={isFocused}
                              className={[
                                'flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors',
                                isFocused
                                  ? 'bg-[--accent-amber]/8 text-[--text-primary]'
                                  : 'text-[--text-muted] hover:text-[--text-primary]',
                              ].join(' ')}
                            >
                              <Icon
                                size={14}
                                className={[
                                  'shrink-0',
                                  isFocused ? 'text-[--accent-amber]' : 'opacity-50',
                                ].join(' ')}
                              />

                              <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate font-mono text-xs font-medium">
                                  {item.label}
                                </span>
                                {item.sublabel && (
                                  <span className="truncate font-mono text-[10px] opacity-50">
                                    {item.sublabel}
                                  </span>
                                )}
                              </div>

                              {/* Layer enabled badge */}
                              {item.badge !== undefined && (
                                <span
                                  className={[
                                    'shrink-0 rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider',
                                    item.badgeOn
                                      ? 'border-[#34d399]/40 text-[#34d399]'
                                      : 'border-[--border-subtle] text-[--text-muted]/40',
                                  ].join(' ')}
                                >
                                  {item.badge}
                                </span>
                              )}

                              {isFocused && (
                                <ChevronRight size={12} className="shrink-0 text-[--accent-amber]/60" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>

                {/* Footer — visual kbd hints are decorative (aria-hidden); the sr-only
                    sentence is what screen readers announce via the dialog's aria-describedby. */}
                <div
                  id="cp-footer-hint"
                  className="flex items-center gap-3 border-t border-[--border-subtle] px-4 py-2"
                >
                  <span className="sr-only">
                    Use the up and down arrow keys to navigate, Enter to select, and Escape to close.
                  </span>
                  <span aria-hidden="true" className="flex items-center gap-1 font-mono text-[10px] text-[--text-muted]/40">
                    <kbd className="rounded border border-[--border-subtle] bg-[--bg-base] px-1 py-0.5 text-[9px]">↑↓</kbd>
                    navigate
                  </span>
                  <span aria-hidden="true" className="flex items-center gap-1 font-mono text-[10px] text-[--text-muted]/40">
                    <kbd className="rounded border border-[--border-subtle] bg-[--bg-base] px-1 py-0.5 text-[9px]">↵</kbd>
                    select
                  </span>
                  <span aria-hidden="true" className="flex items-center gap-1 font-mono text-[10px] text-[--text-muted]/40">
                    <kbd className="rounded border border-[--border-subtle] bg-[--bg-base] px-1 py-0.5 text-[9px]">Esc</kbd>
                    close
                  </span>
                  <span aria-hidden="true" className="ml-auto flex items-center gap-1 font-mono text-[10px] text-[--text-muted]/30">
                    <CommandIcon size={10} />
                    K
                  </span>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
}
