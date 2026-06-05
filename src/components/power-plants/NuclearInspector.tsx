import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Radiation, Locate } from 'lucide-react';
import { useNuclearStore } from '@/store/useNuclearStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';

const NUCLEAR_ACCENT = '#fde047';

const ABOUT_NUCLEAR =
  'Source: WRI Global Power Plant Database, filtered to plants whose primary ' +
  'fuel is nuclear (~200 facilities worldwide). Capacity, ownership and (where ' +
  'known) commissioning year are shown.';

/** Format a lat/lon pair as e.g. `48.81°N, 2.35°E`. */
function formatCoord(lat: number, lon: number): string {
  const latH = lat >= 0 ? 'N' : 'S';
  const lonH = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latH}, ${Math.abs(lon).toFixed(2)}°${lonH}`;
}

/** Format capacity in MW with thousands separators, or a dash when unknown. */
function formatCapacity(mw: number | null): string {
  if (mw == null) return '—';
  return `${mw.toLocaleString(undefined, { maximumFractionDigits: 1 })} MW`;
}

export function NuclearInspector() {
  const selectedNuclearId = useNuclearStore((s) => s.selectedNuclearId);
  const plants = useNuclearStore((s) => s.plants);
  const setSelectedNuclearId = useNuclearStore((s) => s.setSelectedNuclearId);
  const panelRef = useRef<HTMLDivElement>(null);

  const plant = useMemo(
    () => (selectedNuclearId ? plants.find((p) => p.id === selectedNuclearId) ?? null : null),
    [selectedNuclearId, plants],
  );

  const close = useCallback(() => setSelectedNuclearId(null), [setSelectedNuclearId]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedNuclearId) clearOtherSelections('nuclear');
  }, [selectedNuclearId]);

  useEffect(() => {
    if (!selectedNuclearId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedNuclearId, close]);

  useEffect(() => {
    if (!selectedNuclearId) return;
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
  }, [selectedNuclearId, close]);

  const handleFlyTo = useCallback(() => {
    if (!plant) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: plant.lat, longitude: plant.lon, height: 120_000, pitch: -75 },
      }),
    );
  }, [plant]);

  return (
    <InspectorShell
      panelKey="nuclear-inspector-panel"
      isOpen={!!plant}
      panelRef={panelRef}
      ariaLabel="Nuclear facility inspector"
      className="border-l-2 border-l-[#fde047]"
    >
      {plant && (
        <>
          <InspectorHeader
            icon={Radiation}
            eyebrow="NUCLEAR FACILITY"
            accentColor={NUCLEAR_ACCENT}
            title={plant.name ?? 'Unnamed Facility'}
            subtitle={plant.country ?? undefined}
            onClose={close}
          />

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="Capacity" primary={formatCapacity(plant.capacityMw)} highlight="amber" />
              <DataCard
                label="Commissioned"
                primary={plant.commissioningYear != null ? String(plant.commissioningYear) : 'Unknown'}
              />
              <DataCard label="Country" primary={plant.country ?? 'Unknown'} />
              <DataCard label="Plant ID" primary={plant.id} />
              <DataCard label="Owner" primary={plant.owner ?? 'Unknown'} className="col-span-2" />
              <DataCard
                label="Coordinates"
                primary={formatCoord(plant.lat, plant.lon)}
                className="col-span-2"
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About this dataset
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_NUCLEAR}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to nuclear facility on globe">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
