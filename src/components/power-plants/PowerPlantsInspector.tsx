import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Factory, Locate } from 'lucide-react';
import { usePowerPlantsStore } from '@/store/usePowerPlantsStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { fuelColor, fuelLabel } from '@/lib/power-plants/types';

const ABOUT_POWER_PLANTS =
  'Source: WRI Global Power Plant Database — an open dataset of ~34,000 power ' +
  'plants worldwide, with capacity, fuel type, ownership and (where known) ' +
  'commissioning year. Markers are coloured by primary fuel.';

/** Format a lat/lon pair as e.g. `51.95°N, 4.13°E`. */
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

export function PowerPlantsInspector() {
  const selectedPlantId = usePowerPlantsStore((s) => s.selectedPlantId);
  const plants = usePowerPlantsStore((s) => s.plants);
  const setSelectedPlantId = usePowerPlantsStore((s) => s.setSelectedPlantId);
  const panelRef = useRef<HTMLDivElement>(null);

  const plant = useMemo(
    () => (selectedPlantId ? plants.find((p) => p.id === selectedPlantId) ?? null : null),
    [selectedPlantId, plants],
  );

  const close = useCallback(() => setSelectedPlantId(null), [setSelectedPlantId]);

  // Single-panel invariant: opening this inspector clears every other layer's selection.
  useEffect(() => {
    if (selectedPlantId) clearOtherSelections('power-plants');
  }, [selectedPlantId]);

  useEffect(() => {
    if (!selectedPlantId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedPlantId, close]);

  useEffect(() => {
    if (!selectedPlantId) return;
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
  }, [selectedPlantId, close]);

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
      panelKey="power-plants-inspector-panel"
      isOpen={!!plant}
      panelRef={panelRef}
      ariaLabel="Power plant inspector"
      className="border-l-2 border-l-[--accent-amber]"
    >
      {plant && (
        <>
          <InspectorHeader
            icon={Factory}
            eyebrow="POWER PLANT"
            accentColor={fuelColor(plant.fuel)}
            title={plant.name ?? 'Unnamed Plant'}
            subtitle={plant.country ?? undefined}
            onClose={close}
          >
            <span className="inline-flex items-center gap-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-1.5 py-0.5 font-mono text-[10px] text-[--text-muted]">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: fuelColor(plant.fuel) }}
                aria-hidden="true"
              />
              {fuelLabel(plant.fuel)}
            </span>
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="Primary Fuel" primary={fuelLabel(plant.fuel)} highlight="amber" />
              <DataCard label="Capacity" primary={formatCapacity(plant.capacityMw)} />
              <DataCard label="Country" primary={plant.country ?? 'Unknown'} />
              <DataCard
                label="Commissioned"
                primary={plant.commissioningYear != null ? String(plant.commissioningYear) : 'Unknown'}
              />
              <DataCard label="Owner" primary={plant.owner ?? 'Unknown'} className="col-span-2" />
              <DataCard label="Plant ID" primary={plant.id} />
              <DataCard label="Coordinates" primary={formatCoord(plant.lat, plant.lon)} />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About this dataset
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_POWER_PLANTS}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to power plant on globe">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
