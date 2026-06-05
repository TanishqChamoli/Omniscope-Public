import { useCallback, useEffect, useMemo, useRef } from 'react';
import { Waypoints, Locate } from 'lucide-react';
import { usePipelinesStore } from '@/store/usePipelinesStore';
import { clearOtherSelections } from '@/lib/selection/clearOtherSelections';
import { Button } from '@/components/ui/button';
import { DataCard, InspectorShell, InspectorHeader } from '@/components/inspector/shared';
import { SUBSTANCE_COLORS, SUBSTANCE_LABELS, STATUS_LABELS } from '@/lib/pipelines/types';

const EARTH_RADIUS_KM = 6371;
const KM_TO_MILES = 0.621371;

const ABOUT_PIPELINES =
  'Major oil & gas transmission pipelines as simplified route geometry. ' +
  'Routes are generalized to recognizable waypoints (not survey-grade alignments). ' +
  'Static curated dataset, cached locally — renders identically in live and playback.';

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

function haversineKm(lon1: number, lat1: number, lon2: number, lat2: number): number {
  const phi1 = toRadians(lat1);
  const phi2 = toRadians(lat2);
  const dPhi = toRadians(lat2 - lat1);
  const dLambda = toRadians(lon2 - lon1);
  const a =
    Math.sin(dPhi / 2) ** 2 + Math.cos(phi1) * Math.cos(phi2) * Math.sin(dLambda / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

interface PipelineGeometry {
  lengthKm: number;
  segmentCount: number;
  totalPoints: number;
  center: { lat: number; lon: number };
  diagonalKm: number;
}

/** Compute route length, segment count, geographic center, and bbox diagonal. */
function computeGeometry(coordinates: number[][][]): PipelineGeometry {
  let lengthKm = 0;
  let totalPoints = 0;
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  for (const seg of coordinates) {
    totalPoints += seg.length;
    for (let i = 0; i < seg.length; i++) {
      const [lon, lat] = seg[i] as [number, number];
      if (lon < minLon) minLon = lon;
      if (lat < minLat) minLat = lat;
      if (lon > maxLon) maxLon = lon;
      if (lat > maxLat) maxLat = lat;
      if (i > 0) {
        const [pLon, pLat] = seg[i - 1] as [number, number];
        lengthKm += haversineKm(pLon, pLat, lon, lat);
      }
    }
  }

  const center = {
    lat: Number.isFinite(minLat) ? (minLat + maxLat) / 2 : 0,
    lon: Number.isFinite(minLon) ? (minLon + maxLon) / 2 : 0,
  };
  const diagonalKm = Number.isFinite(minLat)
    ? haversineKm(minLon, minLat, maxLon, maxLat)
    : 0;

  return { lengthKm, segmentCount: coordinates.length, totalPoints, center, diagonalKm };
}

export function PipelineInspector() {
  const selectedPipelineId = usePipelinesStore((s) => s.selectedPipelineId);
  const pipelines = usePipelinesStore((s) => s.pipelines);
  const setSelectedPipeline = usePipelinesStore((s) => s.setSelectedPipeline);
  const panelRef = useRef<HTMLDivElement>(null);

  const pipeline = useMemo(
    () => (selectedPipelineId ? pipelines.find((p) => p.id === selectedPipelineId) ?? null : null),
    [selectedPipelineId, pipelines],
  );

  const geometry = useMemo(
    () => (pipeline ? computeGeometry(pipeline.coordinates) : null),
    [pipeline],
  );

  const close = useCallback(() => setSelectedPipeline(null), [setSelectedPipeline]);

  // Single-panel invariant: clear every other layer's selection on open.
  useEffect(() => {
    if (selectedPipelineId) clearOtherSelections('pipelines');
  }, [selectedPipelineId]);

  useEffect(() => {
    if (!selectedPipelineId) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [selectedPipelineId, close]);

  useEffect(() => {
    if (!selectedPipelineId) return;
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
  }, [selectedPipelineId, close]);

  const handleHighlight = useCallback(() => {
    if (!pipeline || !geometry) return;
    const height = Math.max(geometry.diagonalKm * 1000 * 1.1, 400_000);
    window.dispatchEvent(
      new CustomEvent('omniscope:flyToCoords', {
        detail: {
          latitude: geometry.center.lat,
          longitude: geometry.center.lon,
          height,
          pitch: -75,
        },
      }),
    );
  }, [pipeline, geometry]);

  const substanceColor = pipeline ? SUBSTANCE_COLORS[pipeline.substance] : SUBSTANCE_COLORS.oil;
  const lengthKm = pipeline?.lengthKm ?? geometry?.lengthKm ?? 0;

  return (
    <InspectorShell
      panelKey="pipeline-inspector-panel"
      isOpen={!!pipeline}
      panelRef={panelRef}
      ariaLabel="Oil & gas pipeline inspector"
      className="border-l-2 border-l-[#fb923c]"
    >
      {pipeline && geometry && (
        <>
          <InspectorHeader
            icon={Waypoints}
            eyebrow={`${SUBSTANCE_LABELS[pipeline.substance].toUpperCase()} PIPELINE`}
            accentColor={substanceColor}
            title={pipeline.name}
            subtitle={pipeline.operator ?? undefined}
            onClose={close}
          >
            <span
              className="rounded-sm px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-widest"
              style={{ color: substanceColor, border: `1px solid ${substanceColor}66` }}
            >
              {SUBSTANCE_LABELS[pipeline.substance]}
            </span>
            <span className="rounded-sm border border-[--border-subtle] px-2 py-0.5 font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
              {STATUS_LABELS[pipeline.status]}
            </span>
          </InspectorHeader>

          <div className="relative z-10 flex-1 overflow-y-auto px-4 py-3">
            <div className="grid grid-cols-2 gap-2">
              <DataCard
                label="Length"
                primary={`${Math.round(lengthKm).toLocaleString()} km`}
                secondary={`${Math.round(lengthKm * KM_TO_MILES).toLocaleString()} mi`}
              />
              <DataCard label="Substance" primary={SUBSTANCE_LABELS[pipeline.substance]} />
              <DataCard label="Status" primary={STATUS_LABELS[pipeline.status]} />
              <DataCard label="Segments" primary={`${geometry.segmentCount}`} />
              <DataCard
                label="Operator"
                primary={pipeline.operator ?? 'Unknown'}
                className="col-span-2"
              />
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                Route
              </span>
              <div className="mt-1.5 rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
                <p className="font-mono text-[10px] text-[--text-muted]">
                  {geometry.segmentCount} segment{geometry.segmentCount === 1 ? '' : 's'} ·{' '}
                  {geometry.totalPoints.toLocaleString()} points
                </p>
              </div>
            </div>

            <div className="mt-3">
              <span className="block font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted]">
                About this layer
              </span>
              <p className="mt-1.5 font-mono text-[10px] leading-relaxed text-[--text-muted]">
                {ABOUT_PIPELINES}
              </p>
            </div>
          </div>

          <footer className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[--border-subtle] px-4 py-3">
            <Button
              variant="outline"
              size="sm"
              onClick={handleHighlight}
              aria-label="Highlight pipeline on globe"
            >
              <Locate size={11} />
              <span>HIGHLIGHT ON GLOBE</span>
            </Button>
          </footer>
        </>
      )}
    </InspectorShell>
  );
}
