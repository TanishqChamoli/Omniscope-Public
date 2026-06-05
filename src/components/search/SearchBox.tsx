import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Search,
  X,
  Plane,
  Ship,
  Satellite,
  Anchor,
  MapPin,
  CornerDownLeft,
  type LucideIcon,
} from 'lucide-react';
import { useFlyTo } from '@/components/camera/useFlyTo';
import { useFocusTrap } from '@/hooks/useFocusTrap';
import { useFlightsStore } from '@/store/useFlightsStore';
import { useShipsStore } from '@/store/useShipsStore';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import {
  buildFlightCandidates,
  buildShipCandidates,
  buildSatelliteCandidates,
  getSatellitePosition,
  rankEntities,
  searchPlaces,
  heightForPlace,
  satelliteFlyHeight,
  MIN_PLACE_QUERY_LENGTH,
  type RankedEntity,
  type PlaceResult,
  type EntityKind,
} from '@/lib/search';

/** Debounce window (ms) before a Nominatim places request fires. */
const PLACES_DEBOUNCE_MS = 400;
/** Max ranked entities shown per group. */
const PER_GROUP_LIMIT = 6;

/** Fly-to camera heights (metres) per surface entity kind. */
const FLIGHT_FLY_HEIGHT_M = 150_000;
const SHIP_FLY_HEIGHT_M = 50_000;

/** Per-kind presentation: section label, row icon, and accent colour. */
const GROUP_META: Record<
  EntityKind | 'place',
  { label: string; icon: LucideIcon; color: string }
> = {
  flight: { label: 'FLIGHTS', icon: Plane, color: 'var(--accent-amber)' },
  ship: { label: 'SHIPS', icon: Ship, color: 'var(--accent-cyan)' },
  satellite: { label: 'SATELLITES', icon: Satellite, color: 'var(--accent-purple)' },
  port: { label: 'PORTS', icon: Anchor, color: '#38bdf8' },
  place: { label: 'PLACES', icon: MapPin, color: '#34d399' },
};

/** Compact `lat, lon` for a result row, or empty string when unknown. */
function fmtCoord(lat: number | null, lon: number | null): string {
  if (lat === null || lon === null) return '';
  return `${lat.toFixed(1)}, ${lon.toFixed(1)}`;
}

/**
 * Spotlight-style unified search overlay.
 *
 * Opens via the `/` hotkey or the `omniscope:toggleSearch` event (dispatched by
 * the HudShell search icon); Esc / backdrop click / close button dismiss it.
 * Entity search (flights / ships / satellites) is instant and in-memory —
 * candidates are built from the live stores and ranked on every keystroke.
 * Places are geocoded via Nominatim, debounced and gated behind a minimum query
 * length so the public endpoint isn't spammed. Results are grouped with type
 * icons; ↑/↓ move a single flat selection across all groups and Enter activates
 * it. Selecting an entity calls that store's `setSelected*` (mirroring a globe
 * click, which triggers the existing cross-inspector clear) and flies the camera
 * to it; selecting a place flies the camera there, fitting its bounding box.
 *
 * Mounted once by HudShell. Reuses {@link useFocusTrap} for modal accessibility.
 */
export function SearchBox() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<PlaceResult[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const flyTo = useFlyTo();

  // Build candidates only while open so the store-change churn (flights poll
  // every few seconds) does no work when the palette is closed.
  const aircraft = useFlightsStore((s) => s.aircraft);
  const ships = useShipsStore((s) => s.ships);
  const tleRecords = useSatellitesStore((s) => s.tleRecords);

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

  const flightResults = useMemo(
    () => rankEntities(query, flightCandidates, PER_GROUP_LIMIT),
    [query, flightCandidates],
  );
  const shipResults = useMemo(
    () => rankEntities(query, shipCandidates, PER_GROUP_LIMIT),
    [query, shipCandidates],
  );
  const satelliteResults = useMemo(
    () => rankEntities(query, satelliteCandidates, PER_GROUP_LIMIT),
    [query, satelliteCandidates],
  );

  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
    setPlaces([]);
    setPlacesLoading(false);
    setActiveIndex(0);
  }, []);

  // ── Open via the "/" hotkey + the HudShell search-icon toggle event ──
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== '/') return;
      const t = e.target as HTMLElement;
      const editable =
        t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable;
      if (editable) return; // let "/" type normally inside any field
      e.preventDefault();
      setOpen((v) => {
        if (!v) {
          setQuery('');
          setPlaces([]);
          setPlacesLoading(false);
          setActiveIndex(0);
        }
        return true;
      });
    };
    const onToggle = () => {
      setOpen((v) => {
        const next = !v;
        if (next) {
          setQuery('');
          setPlaces([]);
          setPlacesLoading(false);
          setActiveIndex(0);
        }
        return next;
      });
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('omniscope:toggleSearch', onToggle);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('omniscope:toggleSearch', onToggle);
    };
  }, []);

  // ── Trap focus within the panel while open; restore focus on close ──
  useFocusTrap({ active: open, containerRef: panelRef, initialFocusRef: inputRef });

  // ── Debounced, polite Nominatim places lookup ──
  useEffect(() => {
    if (!open) return;
    const q = query.trim();
    if (q.length < MIN_PLACE_QUERY_LENGTH) {
      setPlaces([]);
      setPlacesLoading(false);
      return;
    }
    setPlacesLoading(true);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchPlaces(q, controller.signal).then((results) => {
        if (controller.signal.aborted) return;
        setPlaces(results);
        setPlacesLoading(false);
      });
    }, PLACES_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, open]);

  // ── Select handlers — mirror a globe click (setSelected* drives cross-clear) ──
  const selectEntity = useCallback(
    (r: RankedEntity) => {
      if (r.kind === 'flight') {
        useFlightsStore.getState().setSelectedAircraft(r.id);
        if (r.lat !== null && r.lon !== null) {
          flyTo({ longitude: r.lon, latitude: r.lat, height: FLIGHT_FLY_HEIGHT_M, pitch: -45 });
        }
      } else if (r.kind === 'ship') {
        useShipsStore.getState().setSelectedMmsi(r.id);
        if (r.lat !== null && r.lon !== null) {
          flyTo({ longitude: r.lon, latitude: r.lat, height: SHIP_FLY_HEIGHT_M, pitch: -45 });
        }
      } else {
        const noradId = Number(r.id);
        useSatellitesStore.getState().setSelectedSatellite(noradId);
        // Resolve the live position lazily from the packed propagation array.
        const sat = useSatellitesStore.getState();
        const pos = getSatellitePosition(noradId, sat.positions, sat.positionCount);
        if (pos) {
          flyTo({
            longitude: pos.lon,
            latitude: pos.lat,
            height: satelliteFlyHeight(pos.altitudeKm),
          });
        }
      }
      close();
    },
    [flyTo, close],
  );

  const selectPlace = useCallback(
    (p: PlaceResult) => {
      flyTo({ longitude: p.lon, latitude: p.lat, height: heightForPlace(p), pitch: -45 });
      close();
    },
    [flyTo, close],
  );

  // Flat, ordered list of selectable items for ↑/↓/Enter navigation. Order MUST
  // match the rendered group order below (flights → ships → satellites → places).
  const flatItems = useMemo(() => {
    const items: { key: string; select: () => void }[] = [];
    for (const r of flightResults) items.push({ key: `flight-${r.id}`, select: () => selectEntity(r) });
    for (const r of shipResults) items.push({ key: `ship-${r.id}`, select: () => selectEntity(r) });
    for (const r of satelliteResults) items.push({ key: `sat-${r.id}`, select: () => selectEntity(r) });
    for (const p of places) items.push({ key: `place-${p.id}`, select: () => selectPlace(p) });
    return items;
  }, [flightResults, shipResults, satelliteResults, places, selectEntity, selectPlace]);

  const total = flatItems.length;
  const hasQuery = query.trim().length > 0;

  // Reset selection to the top whenever the query changes.
  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  // Keep the active index in range as results stream in / shrink.
  useEffect(() => {
    setActiveIndex((i) => Math.min(i, Math.max(0, total - 1)));
  }, [total]);

  // Scroll the active row into view.
  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const onInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (total > 0) setActiveIndex((v) => (v + 1) % total);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (total > 0) setActiveIndex((v) => (v - 1 + total) % total);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      flatItems[activeIndex]?.select();
    }
  };

  // Build display groups in the same order as flatItems; assign each row its
  // flat index so highlight + Enter stay in sync.
  let runningIndex = 0;
  const groups: {
    kind: EntityKind | 'place';
    rows: { key: string; label: string; sublabel: string; coord: string; flatIdx: number; select: () => void }[];
  }[] = [];

  const pushEntityGroup = (kind: EntityKind, results: RankedEntity[]) => {
    if (results.length === 0) return;
    groups.push({
      kind,
      rows: results.map((r) => {
        const flatIdx = runningIndex++;
        return {
          key: `${kind}-${r.id}`,
          label: r.label,
          sublabel: r.sublabel,
          coord: fmtCoord(r.lat, r.lon),
          flatIdx,
          select: () => selectEntity(r),
        };
      }),
    });
  };

  pushEntityGroup('flight', flightResults);
  pushEntityGroup('ship', shipResults);
  pushEntityGroup('satellite', satelliteResults);

  if (places.length > 0) {
    groups.push({
      kind: 'place',
      rows: places.map((p) => {
        const flatIdx = runningIndex++;
        return {
          key: `place-${p.id}`,
          label: p.label,
          sublabel: p.bbox ? 'Region' : 'Location',
          coord: fmtCoord(p.lat, p.lon),
          flatIdx,
          select: () => selectPlace(p),
        };
      }),
    });
  }

  const activeId = total > 0 ? `search-item-${activeIndex}` : undefined;
  const showSearchingPlaces =
    placesLoading && places.length === 0 && query.trim().length >= MIN_PLACE_QUERY_LENGTH;

  return (
    <AnimatePresence>
      {open && (
        <>
          {/* Backdrop — pointer-events-auto so it works inside HudShell's
              pointer-events-none chrome layer. */}
          <motion.div
            key="search-bd"
            className="pointer-events-auto fixed inset-0 z-[130] bg-black/60 backdrop-blur-sm"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.12 }}
            onClick={close}
          />

          {/* Centering wrapper */}
          <div className="pointer-events-none fixed inset-0 z-[131] flex items-start justify-center pt-[12vh]">
            <motion.div
              key="search-panel"
              ref={panelRef}
              role="dialog"
              aria-modal="true"
              aria-label="Unified search"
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
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={onInputKeyDown}
                    placeholder="Search flights, ships, satellites, places…"
                    className="flex-1 bg-transparent font-mono text-sm text-[--text-primary] placeholder:text-[--text-muted]/40 focus:outline-none"
                    aria-label="Unified search"
                    role="combobox"
                    aria-expanded={true}
                    aria-controls="search-listbox"
                    aria-activedescendant={activeId}
                    aria-autocomplete="list"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <button
                    onClick={close}
                    className="shrink-0 text-[--text-muted] transition-colors hover:text-[--text-primary]"
                    aria-label="Close search"
                  >
                    <X size={14} />
                  </button>
                </div>

                {/* Results list */}
                <div
                  id="search-listbox"
                  className="max-h-[55vh] overflow-y-auto"
                  role="listbox"
                  aria-label="Search results"
                >
                  {!hasQuery ? (
                    <div className="px-4 py-8 text-center font-mono text-xs text-[--text-muted]/60">
                      <p>Search live flights, ships, satellites, and places.</p>
                      <p className="mt-2 text-[10px] text-[--text-muted]/40">
                        ↑↓ navigate · ↵ select · esc close
                      </p>
                    </div>
                  ) : total === 0 && !showSearchingPlaces ? (
                    <div className="px-4 py-8 text-center font-mono text-xs text-[--text-muted]/50">
                      No matches for "{query.trim()}"
                    </div>
                  ) : (
                    <>
                      {groups.map((group) => {
                        const meta = GROUP_META[group.kind];
                        const GroupIcon = meta.icon;
                        return (
                          <div key={group.kind}>
                            <div className="sticky top-0 z-10 flex items-center gap-1.5 bg-[--bg-panel]/96 px-4 py-1.5 backdrop-blur-sm">
                              <GroupIcon size={10} style={{ color: meta.color }} className="shrink-0" />
                              <span className="font-mono text-[10px] uppercase tracking-widest text-[--text-muted]/50">
                                {meta.label}
                              </span>
                            </div>
                            {group.rows.map((row) => {
                              const isActive = row.flatIdx === activeIndex;
                              return (
                                <button
                                  key={row.key}
                                  id={`search-item-${row.flatIdx}`}
                                  ref={(el) => {
                                    itemRefs.current[row.flatIdx] = el;
                                  }}
                                  role="option"
                                  aria-selected={isActive}
                                  onClick={row.select}
                                  onMouseEnter={() => setActiveIndex(row.flatIdx)}
                                  className={`flex w-full items-center gap-3 px-4 py-2 text-left transition-colors ${
                                    isActive ? 'bg-[--accent-cyan]/10' : 'hover:bg-[--border-subtle]/40'
                                  }`}
                                >
                                  <GroupIcon
                                    size={13}
                                    style={{ color: meta.color }}
                                    className="shrink-0 opacity-80"
                                  />
                                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-[--text-primary]">
                                    {row.label}
                                  </span>
                                  <span className="shrink-0 font-mono text-[10px] text-[--text-muted]/60">
                                    {row.sublabel}
                                  </span>
                                  {row.coord && (
                                    <span className="hidden shrink-0 font-mono text-[10px] text-[--text-muted]/40 sm:inline">
                                      {row.coord}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}

                      {showSearchingPlaces && (
                        <div className="flex items-center gap-1.5 px-4 py-2 font-mono text-[10px] text-[--text-muted]/40">
                          <MapPin size={10} className="shrink-0" />
                          Searching places…
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Footer hint */}
                <div className="flex items-center justify-between border-t border-[--border-subtle] px-4 py-2 font-mono text-[10px] text-[--text-muted]/40">
                  <span className="flex items-center gap-1">
                    <CornerDownLeft size={11} /> select
                  </span>
                  <span>flights · ships · satellites · places</span>
                </div>
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  );
}
