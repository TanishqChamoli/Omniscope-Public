/**
 * MeasurePanel — readout for the finished MEASURE path.
 *
 * Subscribes to {@link useMeasureStore}; renders (via the shared draggable
 * {@link InspectorShell}) only when a committed path of ≥ 2 vertices exists.
 * Shows total walked distance, the direct great-circle chord, the overall A→B
 * bearing, and a per-segment breakdown. Closing the panel clears the
 * measurement. All numbers come from the pure geometry in `@/lib/draw`.
 */

import { useMemo } from 'react';
import { Ruler, Trash2 } from 'lucide-react';
import { InspectorShell, InspectorHeader, DataCard } from '@/components/inspector/shared';
import { Button } from '@/components/ui/button';
import {
  pathDistanceKm,
  greatCircleKm,
  pathSegments,
  bearingBetween,
  cardinal8,
  kmToNm,
} from '@/lib/draw';
import { useMeasureStore } from '@/store/useMeasureStore';

function fmtKm(km: number): string {
  if (km >= 1000) return `${Math.round(km).toLocaleString()} km`;
  if (km >= 10) return `${km.toFixed(1)} km`;
  return `${km.toFixed(2)} km`;
}

function fmtNm(km: number): string {
  const nm = kmToNm(km);
  if (nm >= 1000) return `${Math.round(nm).toLocaleString()} nm`;
  if (nm >= 10) return `${nm.toFixed(1)} nm`;
  return `${nm.toFixed(2)} nm`;
}

function fmtBearing(deg: number): string {
  return `${deg.toFixed(0)}° ${cardinal8(deg)}`;
}

export function MeasurePanel() {
  const path = useMeasureStore((s) => s.path);
  const clear = useMeasureStore((s) => s.clear);

  const data = useMemo(() => {
    if (!path || path.length < 2) return null;
    return {
      total: pathDistanceKm(path),
      direct: greatCircleKm(path),
      segs: pathSegments(path),
      overall: bearingBetween(path[0]!, path[path.length - 1]!),
      vertices: path.length,
    };
  }, [path]);

  return (
    <InspectorShell panelKey="measure-panel" isOpen={!!data} ariaLabel="Measurement results">
      {data && (
        <>
          <InspectorHeader
            icon={Ruler}
            eyebrow="MEASURE"
            accentColor="var(--accent-cyan)"
            title="Path Measurement"
            subtitle={`${data.vertices} vertices · ${data.segs.length} segment${data.segs.length === 1 ? '' : 's'}`}
            onClose={clear}
          />
          <div className="relative z-10 flex-1 space-y-3 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="TOTAL DISTANCE"
                primary={fmtKm(data.total)}
                secondary={fmtNm(data.total)}
                highlight="cyan"
              />
              <DataCard
                label="GREAT CIRCLE"
                primary={fmtKm(data.direct)}
                secondary={fmtNm(data.direct)}
              />
              <DataCard label="BEARING A→B" primary={fmtBearing(data.overall)} />
              <DataCard label="SEGMENTS" primary={String(data.segs.length)} />
            </div>

            <div>
              <div className="mb-1 font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
                Per-segment
              </div>
              <div className="space-y-1">
                {data.segs.map((s, i) => (
                  <div
                    key={i}
                    className="flex items-center justify-between gap-2 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/60 px-2.5 py-1.5 font-mono text-xs"
                  >
                    <span className="text-[--text-muted]">#{i + 1}</span>
                    <span className="flex-1 text-right text-[--text-primary]">{fmtKm(s.km)}</span>
                    <span className="w-20 text-right text-[--accent-cyan]">
                      {fmtBearing(s.bearing)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <Button variant="ghost" size="sm" onClick={clear} className="w-full gap-1.5">
              <Trash2 size={13} aria-hidden="true" /> Clear measurement
            </Button>
          </div>
        </>
      )}
    </InspectorShell>
  );
}
