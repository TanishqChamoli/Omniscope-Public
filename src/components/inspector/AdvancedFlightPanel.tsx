import { useEffect, useState } from 'react';
import { ChevronDown, ExternalLink } from 'lucide-react';
import { z } from 'zod';
import type { Aircraft } from '@/lib/flights/types';
import { lookupSquawk } from '@/lib/flights/squawk';
import { cn } from '@/lib/utils';
import { Sparkline } from './Sparkline';

// Reuse the same flight API base + dev-proxy hop as the rest of `/api/flights/*`.
const FLIGHTS_API_BASE = import.meta.env.VITE_FLIGHTS_API_BASE ?? '/api/flights';

/** Lookback window for the inspector's altitude/speed sparklines. */
const ADVANCED_HISTORY_MINUTES = 60;

// `/api/flights/history` returns alt (feet) + gs (knots) per point, but the
// shared `parseHistoryResponse` drops them (it only keeps lat/lon for the map
// trail). We parse the same endpoint here keeping alt/gs — no new backend route.
const historyAltSpeedSchema = z
  .object({
    hex: z.string(),
    points: z
      .array(
        z
          .object({
            ts: z.number(),
            alt: z.number().nullable().optional(),
            gs: z.number().nullable().optional(),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

interface AltSpeedPoint {
  ts: number;
  alt: number | null;
  gs: number | null;
}

async function fetchAltSpeedHistory(hex: string, signal?: AbortSignal): Promise<AltSpeedPoint[]> {
  const url = `${FLIGHTS_API_BASE}/history?hex=${encodeURIComponent(hex)}&minutes=${ADVANCED_HISTORY_MINUTES}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`history API ${res.status}`);
  const json: unknown = await res.json();
  const parsed = historyAltSpeedSchema.parse(json);
  return parsed.points.map((p) => ({ ts: p.ts, alt: p.alt ?? null, gs: p.gs ?? null }));
}

function finiteValues(points: AltSpeedPoint[], key: 'alt' | 'gs'): number[] {
  const out: number[] = [];
  for (const p of points) {
    const v = p[key];
    if (v != null && Number.isFinite(v)) out.push(v);
  }
  return out;
}

interface SeriesStats {
  min: number;
  max: number;
  latest: number;
}

function seriesStats(values: number[]): SeriesStats | null {
  if (values.length === 0) return null;
  const latest = values[values.length - 1];
  if (latest === undefined) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max, latest };
}

function MetricSparkline({
  label,
  unit,
  stats,
  values,
  color,
}: {
  label: string;
  unit: string;
  stats: SeriesStats;
  values: number[];
  color: string;
}) {
  const lo = Math.round(stats.min).toLocaleString();
  const hi = Math.round(stats.max).toLocaleString();
  const latest = Math.round(stats.latest).toLocaleString();
  return (
    <div className="rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
      <div className="flex items-center justify-between">
        <span className="font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
          {label}
        </span>
        <span className="font-mono text-[11px] font-semibold text-[--text-primary]">
          {latest} {unit}
        </span>
      </div>
      <Sparkline
        values={values}
        color={color}
        height={34}
        ariaLabel={`${label} over the last hour: low ${lo} ${unit}, high ${hi} ${unit}, latest ${latest} ${unit}`}
        className="mt-1.5 block"
      />
      <div className="mt-0.5 flex items-center justify-between font-mono text-[9px] text-[--text-muted]">
        <span>▼ {lo}</span>
        <span>▲ {hi}</span>
      </div>
    </div>
  );
}

function DeepLink({ href, label }: { href: string; label: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 rounded-sm border border-[--border-subtle] bg-transparent px-2 py-1 font-mono text-[10px] uppercase tracking-wider text-[--text-muted] transition-colors hover:border-[--accent-cyan]/50 hover:text-[--accent-cyan]"
    >
      <ExternalLink size={10} />
      {label}
    </a>
  );
}

export interface AdvancedFlightPanelProps {
  aircraft: Aircraft;
  /** Initial expand state. Defaults to `false` so the base inspector stays clean. */
  defaultExpanded?: boolean;
}

/**
 * Collapsible "Advanced" section for the flight inspector. Collapsed by default
 * so the always-visible Tier-1 info stays clean; on expand it lazily loads
 * altitude/speed sparklines (reusing `/api/flights/history`), surfaces an
 * emergency-squawk badge, and provides external deep links. Every sub-feature
 * degrades gracefully when its data is absent.
 *
 * Aircraft photo has moved to the inspector header ({@link AircraftPhotoThumbnail}).
 */
export function AdvancedFlightPanel({
  aircraft,
  defaultExpanded = false,
}: AdvancedFlightPanelProps) {
  const { icao24, squawk, registration, callsign } = aircraft;
  const [expanded, setExpanded] = useState(defaultExpanded);

  const [history, setHistory] = useState<AltSpeedPoint[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Lazy altitude/speed history fetch for the sparklines.
  useEffect(() => {
    if (!expanded || !icao24) return;
    let active = true;
    const controller = new AbortController();
    setHistory([]);
    setHistoryLoading(true);
    fetchAltSpeedHistory(icao24, controller.signal)
      .then((pts) => {
        if (active) setHistory(pts);
      })
      .catch(() => {
        // network / abort / parse error → leave empty; sparklines stay hidden.
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [expanded, icao24]);

  const emergency = lookupSquawk(squawk);

  const altValues = finiteValues(history, 'alt');
  const gsValues = finiteValues(history, 'gs');
  const altStats = altValues.length >= 2 ? seriesStats(altValues) : null;
  const gsStats = gsValues.length >= 2 ? seriesStats(gsValues) : null;

  const planespottersUrl = `https://www.planespotters.net/hex/${icao24.toUpperCase()}`;
  const fr24Url = registration?.trim()
    ? `https://www.flightradar24.com/data/aircraft/${registration.trim().toLowerCase()}`
    : null;
  const flightAwareUrl = callsign?.trim()
    ? `https://flightaware.com/live/flight/${encodeURIComponent(callsign.trim().toUpperCase())}`
    : null;

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
        className="flex w-full items-center justify-between rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 font-mono text-[10px] font-medium uppercase tracking-widest text-[--text-muted] transition-colors hover:border-[--accent-amber]/40 hover:text-[--accent-amber]"
      >
        <span>Advanced</span>
        <ChevronDown size={14} className={cn('transition-transform', expanded && 'rotate-180')} />
      </button>

      {expanded && (
        <div className="mt-2 space-y-2.5">
          {/* Squawk interpretation — prominent badge for emergency codes. */}
          {emergency ? (
            <div className="flex items-center gap-2.5 rounded-sm border border-[--accent-red]/60 bg-[--accent-red]/10 px-3 py-2.5">
              <span className="text-lg leading-none" aria-hidden="true">
                {emergency.emoji}
              </span>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="inline-block animate-pulse rounded-sm bg-[--accent-red]/25 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider text-[--accent-red]">
                    {emergency.label}
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-[--accent-red]">
                    {emergency.code}
                  </span>
                </div>
                <p className="mt-0.5 font-mono text-[10px] text-[--text-muted]">
                  {emergency.description}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2">
              <span className="font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
                Squawk
              </span>
              <span className="font-mono text-[11px] text-[--text-primary]">
                {squawk?.trim() || '—'}
              </span>
            </div>
          )}

          {/* Altitude + ground-speed sparklines (last hour). */}
          {(altStats || gsStats) && (
            <div className="space-y-2">
              {altStats && (
                <MetricSparkline
                  label="Altitude"
                  unit="ft"
                  stats={altStats}
                  values={altValues}
                  color="var(--accent-amber)"
                />
              )}
              {gsStats && (
                <MetricSparkline
                  label="Ground speed"
                  unit="kts"
                  stats={gsStats}
                  values={gsValues}
                  color="var(--accent-cyan)"
                />
              )}
            </div>
          )}
          {historyLoading && !altStats && !gsStats && (
            <div className="rounded-sm border border-[--border-subtle] bg-[--bg-panel]/40 px-3 py-2 text-center font-mono text-[10px] uppercase tracking-widest text-[--text-muted]">
              Loading history…
            </div>
          )}

          {/* External deep links — open in a new tab. */}
          <div className="flex flex-wrap gap-1.5">
            <DeepLink href={planespottersUrl} label="Planespotters" />
            {fr24Url && <DeepLink href={fr24Url} label="FR24" />}
            {flightAwareUrl && <DeepLink href={flightAwareUrl} label="FlightAware" />}
          </div>
        </div>
      )}
    </div>
  );
}
