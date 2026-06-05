import { useCallback, useEffect, useMemo, useRef } from 'react';
import { TowerControl, Locate } from 'lucide-react';
import { useAirportsStore } from '@/store/useAirportsStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import {
  airportCategory,
  airportCategoryColor,
  airportTypeLabel,
} from '@/lib/airports/types';

const ABOUT_AIRPORTS =
  'Source: OurAirports — a free, public-domain catalogue of the world\u2019s ' +
  '~80,000 airfields, from major international hubs down to small airstrips, ' +
  'heliports and seaplane bases. Closed fields are excluded.';

/** Format a lat/lon pair as e.g. `40.64°N, 73.78°W`. */
function formatCoord(lat: number, lon: number): string {
  const latH = lat >= 0 ? 'N' : 'S';
  const lonH = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latH}, ${Math.abs(lon).toFixed(2)}°${lonH}`;
}

/** Compose a "Municipality, Country" subtitle from the (nullable) parts. */
function locationLabel(municipality: string | null, country: string | null): string | undefined {
  const parts = [municipality, country].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

/** Format an elevation in feet as a "1,234 ft" primary, or "—" when unknown. */
function elevationPrimary(ft: number | null): string {
  return ft === null ? '—' : `${ft.toLocaleString()} ft`;
}

/** Secondary metres value for an elevation, or undefined when unknown. */
function elevationSecondary(ft: number | null): string | undefined {
  return ft === null ? undefined : `${Math.round(ft * 0.3048).toLocaleString()} m`;
}

export function AirportInspector() {
  const selectedAirportId = useAirportsStore((s) => s.selectedAirportId);
  const airports = useAirportsStore((s) => s.airports);
  const setSelectedAirportId = useAirportsStore((s) => s.setSelectedAirportId);
  const panelRef = useRef<HTMLDivElement>(null);

  const airport = useMemo(
    () =>
      selectedAirportId
        ? airports.find((a) => a.id === selectedAirportId) ?? null
        : null,
    [selectedAirportId, airports],
  );

  const close = useCallback(() => setSelectedAirportId(null), [setSelectedAirportId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedAirportId) clearOtherSelections('airports');
  }, [selectedAirportId]);

  useEffect(() => {
    if (!selectedAirportId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedAirportId, close]);

  useEffect(() => {
    if (!selectedAirportId) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        close();
      }
    };
    const timeout = setTimeout(() => document.addEventListener('mousedown', handler), 100);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('mousedown', handler);
    };
  }, [selectedAirportId, close]);

  const handleFlyTo = useCallback(() => {
    if (!airport) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: airport.lat, longitude: airport.lon, height: 80_000, pitch: -75 },
      }),
    );
  }, [airport]);

  // Accent the header by the selected airfield's category (blue→teal ramp).
  const accent = airport ? airportCategoryColor(airportCategory(airport.type)) : '#38bdf8';

  return (
    <InspectorShell
      panelKey="airports-inspector-panel"
      isOpen={!!airport}
      panelRef={panelRef}
      ariaLabel="Airport inspector"
      className="border-l-2 border-l-[#38bdf8]"
    >
      {airport && (
        <>
          <InspectorHeader
            icon={TowerControl}
            eyebrow="AIRFIELD"
            accentColor={accent}
            title={airport.name ?? airport.ident ?? 'Unnamed Airfield'}
            subtitle={locationLabel(airport.municipality, airport.country)}
            onClose={close}
          />

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="Type" primary={airportTypeLabel(airport.type)} highlight="cyan" />
              <DataCard
                label="Elevation"
                primary={elevationPrimary(airport.elevationFt)}
                secondary={elevationSecondary(airport.elevationFt)}
              />
              <DataCard label="ICAO" primary={airport.icao ?? '—'} />
              <DataCard label="IATA" primary={airport.iata ?? '—'} />
              <DataCard label="Municipality" primary={airport.municipality ?? 'Unknown'} />
              <DataCard label="Country" primary={airport.country ?? 'Unknown'} />
              <DataCard
                label="Coordinates"
                primary={formatCoord(airport.lat, airport.lon)}
                className="col-span-2"
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About this dataset
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_AIRPORTS}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to airfield on globe">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
