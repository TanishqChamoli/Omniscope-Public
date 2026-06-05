import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, ExternalLink, Locate, Wind } from 'lucide-react';
import { useCyclonesStore } from '@/store/useCyclonesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { formatLatitude, formatLongitude } from '@/lib/shared/labels';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import {
  type Storm,
  categoryMeta,
  shortCategoryLabel,
  formatIntensity,
  formatPressure,
  formatMovement,
} from '@/lib/cyclones/types';

/** Format an advisory timestamp as an absolute UTC date-time, or a dash. */
function formatAdvisory(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-GB', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    timeZoneName: 'short',
  });
}

/** Compose the subtitle, e.g. `"Atlantic · al092024"`. */
function subtitleFor(storm: Storm): string {
  return [storm.basin, storm.id].filter(Boolean).join(' · ');
}

function StormRemovedState({ onClear }: { onClear: () => void }) {
  return (
    <div className="relative z-10 flex flex-1 flex-col items-center justify-center px-6 text-center">
      <p className="font-mono text-xs text-[--text-muted]">
        This storm is no longer active. The advisory feed may have been refreshed
        after it dissipated or moved out of the basin.
      </p>
      <Button variant="outline" size="sm" onClick={onClear} className="mt-2">
        CLEAR SELECTION
      </Button>
    </div>
  );
}

export function CycloneInspector() {
  const selectedStormId = useCyclonesStore((s) => s.selectedStormId);
  const storms = useCyclonesStore((s) => s.storms);
  const setSelectedStorm = useCyclonesStore((s) => s.setSelectedStorm);
  const panelRef = useRef<HTMLDivElement>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);

  const storm = useMemo<Storm | null>(
    () => (selectedStormId ? storms.find((s) => s.id === selectedStormId) ?? null : null),
    [selectedStormId, storms],
  );

  const close = useCallback(() => {
    setSelectedStorm(null);
  }, [setSelectedStorm]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedStormId) clearOtherSelections('cyclones');
  }, [selectedStormId]);

  useEffect(() => {
    if (!selectedStormId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedStormId, close]);

  useEffect(() => {
    if (!selectedStormId) return;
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
  }, [selectedStormId, close]);

  const handleFlyTo = useCallback(() => {
    if (!storm) return;
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: { latitude: storm.lat, longitude: storm.lon, altitude: 1_200_000 },
      }),
    );
  }, [storm]);

  const handleCopyCoords = useCallback(() => {
    if (!storm) return;
    navigator.clipboard
      .writeText(`${storm.lat.toFixed(4)}, ${storm.lon.toFixed(4)}`)
      .then(() => {
        setCopiedCoords(true);
        setTimeout(() => setCopiedCoords(false), 2000);
      })
      .catch(() => {});
  }, [storm]);

  const meta = storm ? categoryMeta(storm.saffirSimpson) : categoryMeta('other');
  const catLabel = storm ? shortCategoryLabel(storm) : '';

  return (
    <InspectorShell
      panelKey="cyclone-inspector-panel"
      isOpen={!!selectedStormId}
      panelRef={panelRef}
      ariaLabel="Cyclone inspector"
    >
      {storm === null ? (
        <StormRemovedState onClear={close} />
      ) : (
        <>
          <InspectorHeader
            icon={Wind}
            eyebrow="TROPICAL CYCLONE"
            accentColor={meta.color}
            title={storm.name ?? 'Unnamed Storm'}
            subtitle={subtitleFor(storm) || undefined}
            onClose={close}
          >
            <span
              className="inline-flex items-center gap-1.5 rounded-sm border px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider"
              style={{ borderColor: `${meta.color}66`, color: meta.color }}
            >
              <span
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: meta.color }}
              />
              {storm.category ?? catLabel}
            </span>
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard label="INTENSITY" primary={formatIntensity(storm.intensityKt)} secondary={catLabel} />
              <DataCard label="PRESSURE" primary={formatPressure(storm.pressureMb)} />
              <DataCard label="MOVEMENT" primary={formatMovement(storm.movement)} className="col-span-2" />
              <DataCard
                label="POSITION"
                primary={formatLatitude(storm.lat)}
                secondary={formatLongitude(storm.lon)}
                className="col-span-2"
              />
              <DataCard label="ADVISORY (UTC)" primary={formatAdvisory(storm.advisoryTime)} className="col-span-2" />
            </div>

            {storm.forecastTrack.length > 0 && (
              <p className="mt-3 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                Forecast track shows {storm.forecastTrack.length} projected
                {' '}position{storm.forecastTrack.length === 1 ? '' : 's'}
                {storm.cone ? ', with the cone of uncertainty shaded in amber.' : '.'}
              </p>
            )}

            <p className="mt-3 font-mono text-[10px] leading-relaxed text-[--text-muted]/70">
              Authoritative current position, intensity and forecast from NOAA's
              National Hurricane Center; refreshed every ~15 minutes. Always defer
              to official advisories for safety decisions.
            </p>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3 shrink-0">
            <Button variant="outline" size="sm" onClick={handleFlyTo} aria-label="Fly to storm center">
              <Locate size={11} />
              <span>FLY TO</span>
            </Button>
            <Button variant="outline" size="sm" onClick={handleCopyCoords} aria-label="Copy storm coordinates">
              <Copy size={11} />
              <span>{copiedCoords ? 'Copied!' : 'COPY COORDS'}</span>
            </Button>
            {storm.advisoryUrl && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => window.open(storm.advisoryUrl!, '_blank', 'noopener,noreferrer')}
                aria-label="Open latest NHC advisory"
              >
                <ExternalLink size={11} />
                <span>ADVISORY ↗</span>
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={() => window.open('https://www.nhc.noaa.gov/', '_blank', 'noopener,noreferrer')}
              aria-label="Open data source"
            >
              <ExternalLink size={11} />
              <span>NHC ↗</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
