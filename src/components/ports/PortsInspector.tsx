import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Anchor, Locate } from 'lucide-react';
import { usePortsStore } from '@/store/usePortsStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { harborSizeLabel, harborTypeLabel } from '@/lib/ports/types';

const ABOUT_PORTS =
  'Source: NGA World Port Index (Pub 150) — the standard reference catalogue of ' +
  "the world's ~3,700 significant ports and harbors, with their physical and " +
  'service characteristics.';

/** Format a lat/lon pair as e.g. `51.95°N, 4.13°E`. */
function formatCoord(lat: number, lon: number): string {
  const latH = lat >= 0 ? 'N' : 'S';
  const lonH = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latH}, ${Math.abs(lon).toFixed(2)}°${lonH}`;
}

export function PortsInspector() {
  const selectedPortId = usePortsStore((s) => s.selectedPortId);
  const ports = usePortsStore((s) => s.ports);
  const setSelectedPortId = usePortsStore((s) => s.setSelectedPortId);
  const panelRef = useRef<HTMLDivElement>(null);

  const port = useMemo(
    () => (selectedPortId ? ports.find((p) => p.id === selectedPortId) ?? null : null),
    [selectedPortId, ports],
  );

  const close = useCallback(() => setSelectedPortId(null), [setSelectedPortId]);

  // Single-panel invariant: opening this inspector clears every other layer's selection.
  useEffect(() => {
    if (selectedPortId) clearOtherSelections('ports');
  }, [selectedPortId]);

  useEffect(() => {
    if (!selectedPortId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedPortId, close]);

  useEffect(() => {
    if (!selectedPortId) return;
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
  }, [selectedPortId, close]);

  const handleFlyTo = useCallback(() => {
    if (!port) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: port.lat, longitude: port.lon, height: 120_000, pitch: -75 },
      }),
    );
  }, [port]);

  return (
    <InspectorShell
      panelKey="ports-inspector-panel"
      isOpen={!!port}
      panelRef={panelRef}
      ariaLabel="Seaport inspector"
      className="border-l-2 border-l-[--accent-cyan]"
    >
      {port && (
        <>
          <InspectorHeader
            icon={Anchor}
            eyebrow="SEAPORT"
            accentColor="var(--accent-cyan)"
            title={port.name ?? 'Unnamed Port'}
            subtitle={port.country ?? undefined}
            onClose={close}
          />

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="Harbor Size" primary={harborSizeLabel(port.harborSize)} highlight="cyan" />
              <DataCard label="Harbor Type" primary={harborTypeLabel(port.harborType)} />
              <DataCard label="Country" primary={port.country ?? 'Unknown'} />
              <DataCard label="Port ID" primary={port.id} />
              <DataCard
                label="Coordinates"
                primary={formatCoord(port.lat, port.lon)}
                className="col-span-2"
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About this dataset
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_PORTS}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to port on globe">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
