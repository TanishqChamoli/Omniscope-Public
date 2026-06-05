import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Server, Locate } from 'lucide-react';
import { usePeeringDbStore } from '@/store/usePeeringDbStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { PEERINGDB_COLOR } from '@/lib/marker/pinIcon';

const ABOUT_PEERINGDB =
  'Source: PeeringDB — a community-maintained, freely accessible database of ' +
  'internet-infrastructure facilities (data centers, colocation and ' +
  'interconnection sites). Counts reflect the networks, internet exchanges and ' +
  'carriers present at each facility. Only geolocated facilities are shown.';

/** Format a lat/lon pair as e.g. `51.95°N, 4.13°E`. */
function formatCoord(lat: number, lon: number): string {
  const latH = lat >= 0 ? 'N' : 'S';
  const lonH = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latH}, ${Math.abs(lon).toFixed(2)}°${lonH}`;
}

/** Compose a "City, Country" subtitle from the (nullable) parts. */
function locationLabel(city: string | null, country: string | null): string | undefined {
  const parts = [city, country].filter((p): p is string => !!p);
  return parts.length > 0 ? parts.join(', ') : undefined;
}

export function PeeringDbInspector() {
  const selectedFacilityId = usePeeringDbStore((s) => s.selectedFacilityId);
  const facilities = usePeeringDbStore((s) => s.facilities);
  const setSelectedFacilityId = usePeeringDbStore((s) => s.setSelectedFacilityId);
  const panelRef = useRef<HTMLDivElement>(null);

  const facility = useMemo(
    () =>
      selectedFacilityId
        ? facilities.find((f) => f.id === selectedFacilityId) ?? null
        : null,
    [selectedFacilityId, facilities],
  );

  const close = useCallback(() => setSelectedFacilityId(null), [setSelectedFacilityId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedFacilityId) clearOtherSelections('peeringdb');
  }, [selectedFacilityId]);

  useEffect(() => {
    if (!selectedFacilityId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedFacilityId, close]);

  useEffect(() => {
    if (!selectedFacilityId) return;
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
  }, [selectedFacilityId, close]);

  const handleFlyTo = useCallback(() => {
    if (!facility) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: facility.lat, longitude: facility.lon, height: 120_000, pitch: -75 },
      }),
    );
  }, [facility]);

  return (
    <InspectorShell
      panelKey="peeringdb-inspector-panel"
      isOpen={!!facility}
      panelRef={panelRef}
      ariaLabel="Internet infrastructure facility inspector"
      className="border-l-2 border-l-[#818cf8]"
    >
      {facility && (
        <>
          <InspectorHeader
            icon={Server}
            eyebrow="DATA CENTER"
            accentColor={PEERINGDB_COLOR}
            title={facility.name ?? 'Unnamed Facility'}
            subtitle={locationLabel(facility.city, facility.country)}
            onClose={close}
          />

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="Networks" primary={facility.netCount.toLocaleString()} highlight="cyan" />
              <DataCard label="Exchanges (IX)" primary={facility.ixCount.toLocaleString()} />
              <DataCard label="Carriers" primary={facility.carrierCount.toLocaleString()} />
              <DataCard label="Country" primary={facility.country ?? 'Unknown'} />
              <DataCard label="City" primary={facility.city ?? 'Unknown'} />
              <DataCard label="Region" primary={facility.region ?? 'Unknown'} />
              <DataCard label="Operator" primary={facility.org ?? 'Unknown'} className="col-span-2" />
              <DataCard label="Facility ID" primary={facility.id} />
              <DataCard label="Coordinates" primary={formatCoord(facility.lat, facility.lon)} />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About this dataset
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_PEERINGDB}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to facility on globe">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
