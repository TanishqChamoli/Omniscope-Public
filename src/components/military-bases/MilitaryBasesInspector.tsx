import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Shield, Locate } from 'lucide-react';
import { useMilitaryBasesStore } from '@/store/useMilitaryBasesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { militaryKindLabel } from '@/lib/military-bases/types';

const ABOUT_BASES =
  'Source: OpenStreetMap (Overpass) — features tagged `military=*` or ' +
  '`landuse=military`. Coverage and naming vary by region; this is an open, ' +
  'community-mapped dataset, not an authoritative order of battle.';

/** Format a lat/lon pair as e.g. `35.14°N, 79.00°W`. */
function formatCoord(lat: number, lon: number): string {
  const latH = lat >= 0 ? 'N' : 'S';
  const lonH = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}°${latH}, ${Math.abs(lon).toFixed(2)}°${lonH}`;
}

/** Build the OpenStreetMap permalink for an `<osmType>/<osmId>` id. */
function osmUrl(id: string): string | null {
  const slash = id.indexOf('/');
  if (slash <= 0) return null;
  const type = id.slice(0, slash);
  const ref = id.slice(slash + 1);
  if (!ref) return null;
  return `https://www.openstreetmap.org/${type}/${ref}`;
}

export function MilitaryBasesInspector() {
  const selectedBaseId = useMilitaryBasesStore((s) => s.selectedBaseId);
  const bases = useMilitaryBasesStore((s) => s.bases);
  const setSelectedBaseId = useMilitaryBasesStore((s) => s.setSelectedBaseId);
  const panelRef = useRef<HTMLDivElement>(null);

  const base = useMemo(
    () => (selectedBaseId ? bases.find((b) => b.id === selectedBaseId) ?? null : null),
    [selectedBaseId, bases],
  );

  const close = useCallback(() => setSelectedBaseId(null), [setSelectedBaseId]);

  // Single-panel invariant: opening this inspector clears every other layer's selection.
  useEffect(() => {
    if (selectedBaseId) clearOtherSelections('military-bases');
  }, [selectedBaseId]);

  useEffect(() => {
    if (!selectedBaseId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedBaseId, close]);

  useEffect(() => {
    if (!selectedBaseId) return;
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
  }, [selectedBaseId, close]);

  const handleFlyTo = useCallback(() => {
    if (!base) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: base.lat, longitude: base.lon, height: 80_000, pitch: -75 },
      }),
    );
  }, [base]);

  const handleOpenOsm = useCallback(() => {
    if (!base) return;
    const url = osmUrl(base.id);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }, [base]);

  return (
    <InspectorShell
      panelKey="military-bases-inspector-panel"
      isOpen={!!base}
      panelRef={panelRef}
      ariaLabel="Military installation inspector"
      className="border-l-2 border-l-[--accent-green]"
    >
      {base && (
        <>
          <InspectorHeader
            icon={Shield}
            eyebrow="MILITARY INSTALLATION"
            accentColor="var(--accent-green)"
            title={base.name ?? 'Unnamed Installation'}
            subtitle={militaryKindLabel(base.kind)}
            onClose={close}
          />

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="Type" primary={militaryKindLabel(base.kind)} highlight="green" />
              <DataCard label="OSM Feature" primary={base.id} />
              <DataCard
                label="Coordinates"
                primary={formatCoord(base.lat, base.lon)}
                className="col-span-2"
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About this dataset
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_BASES}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to installation on globe">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            {osmUrl(base.id) && (
              <Button variant="outline" size="sm" onClick={handleOpenOsm} aria-label="Open on OpenStreetMap">
                <span>OPENSTREETMAP ↗</span>
              </Button>
            )}
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
