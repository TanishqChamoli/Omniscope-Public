import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Loader2, Plane } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Switch } from '@/components/ui/switch';
import { Slider } from '@/components/ui/slider';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useFlightsStore, MAX_GROUND_SPEED_KTS } from '@/store/useFlightsStore';
import type { FlightCategory } from '@/store/useFlightsStore';
import { COLOR_DEFAULT, COLOR_MILITARY, COLOR_INTERESTING } from '@/components/flights/icons';
import { LayerOpacitySlider } from '@/components/LayerOpacitySlider';
import { PollIntervalStepper } from '@/components/flights/PollIntervalStepper';
import { usePlaybackStore } from '@/store/usePlaybackStore';
import { useDisplaySettingsStore } from '@/store/useDisplaySettingsStore';
import { toast } from '@/store/useToastStore';
import { ktsToKmh, kmhToKts, formatSpeed } from '@/lib/units';
import {
  LayerControlShell,
  LayerRowShell,
  formatTimeAgo,
  formatIntervalShort,
  LayerInfoTooltip,
  PresetStepper,
  TRAIL_MIN_SPEED_PRESETS,
  formatTrailSpeed,
} from './shared';

/**
 * Max ground-speed slider value in km/h, derived from the canonical knots
 * clamp so the two never drift: `Math.round(ktsToKmh(594)) === 1100`.
 * A clean 1100 km/h covers all commercial jets (~900 km/h cruise) with
 * headroom. Because the displayed value at the clamp equals this max, the
 * slider thumb can never exceed its own range.
 */
const FLIGHT_MAX_KMH = Math.round(ktsToKmh(MAX_GROUND_SPEED_KTS));

// Trail window presets for the downsampled-trail window control (minutes).
const TRAIL_WINDOW_MIN_PRESETS = [30, 60, 90, 120, 180] as const;

// Trail detail (bucket size) presets in minutes — smaller = more points, finer trail.
const TRAIL_BUCKET_MIN_PRESETS = [1, 2, 15, 30, 60] as const;

/** Format a trail window value in minutes: "30min" / "2h" / "3h". */
function formatTrailWindow(min: number): string {
  if (min < 60) return `${min}min`;
  const h = min / 60;
  return Number.isInteger(h) ? `${h}h` : `${(h).toFixed(1)}h`;
}

/** Format a trail bucket size: "15min" / "30min" / "60min". */
function formatTrailBucket(min: number): string {
  return `${min}min`;
}

/** Maps FlightCategory → display label and swatch color. */
const CATEGORY_LEGEND: { category: FlightCategory; label: string; color: string }[] = [
  { category: 'military', label: 'Military', color: COLOR_MILITARY },
  { category: 'interesting', label: 'Interesting', color: COLOR_INTERESTING },
  { category: 'normal', label: 'Normal', color: COLOR_DEFAULT },
];

function FlightsStatus() {
  const aircraft = useFlightsStore((s) => s.aircraft);
  const lastFetchAt = useFlightsStore((s) => s.lastFetchAt);
  const lastError = useFlightsStore((s) => s.lastError);
  const isPaused = useFlightsStore((s) => s.isPaused);
  const resumePolling = useFlightsStore((s) => s.resumePolling);
  const pollIntervalMs = useFlightsStore((s) => s.pollIntervalMs);
  const flightMode = useFlightsStore((s) => s.flightMode);
  const [, forceUpdate] = useState(0);
  // Tracks an in-progress manual "Resume?" retry. resumePolling() clears
  // isPaused instantly, so without this the paused UI (and its button) would
  // vanish before the user sees any feedback about whether the retry worked.
  const [isResuming, setIsResuming] = useState(false);
  const resumeBaselineRef = useRef<number | null>(null);

  useEffect(() => {
    const id = setInterval(() => forceUpdate((n) => n + 1), 3_000);
    return () => clearInterval(id);
  }, []);

  const handleResume = useCallback(() => {
    // Snapshot the pre-resume fetch time so the effect can detect a *new* one.
    resumeBaselineRef.current = useFlightsStore.getState().lastFetchAt;
    setIsResuming(true);
    resumePolling();
  }, [resumePolling]);

  // Resolve the retry with feedback: success when a fresh snapshot lands,
  // failure when the upstream errors again. A timeout clears the spinner if
  // neither resolves (e.g. the tab is backgrounded and polling is deferred).
  useEffect(() => {
    if (!isResuming) return;

    if (lastFetchAt !== null && lastFetchAt !== resumeBaselineRef.current) {
      setIsResuming(false);
      toast('Live flight feed resumed', 'success');
      return;
    }
    if (lastError !== null) {
      setIsResuming(false);
      toast('Still unreachable — retrying in the background', 'error');
      return;
    }

    const id = setTimeout(() => setIsResuming(false), 12_000);
    return () => clearTimeout(id);
  }, [isResuming, lastFetchAt, lastError]);

  if (isResuming) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <Loader2 className="h-3 w-3 animate-spin text-[--accent-cyan]" aria-hidden="true" />
        Reconnecting…
      </span>
    );
  }

  if (isPaused) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" />
        Upstream unreachable · paused.{' '}
        <button
          onClick={handleResume}
          className="text-[--accent-cyan] underline underline-offset-2 hover:text-[--accent-cyan]/80"
        >
          Resume?
        </button>
      </span>
    );
  }

  if (lastError) {
    return (
      <span className="flex items-center gap-1 font-mono text-xs text-[--text-muted]">
        <span className="inline-block h-1.5 w-1.5 rounded-full bg-red-500/70" title={lastError} />
        Error · backing off
      </span>
    );
  }

  if (!lastFetchAt) return null;

  const count = aircraft.size.toLocaleString();
  const ago = formatTimeAgo(lastFetchAt);
  const interval = formatIntervalShort(pollIntervalMs);
  const modeLabel =
    flightMode === 'military' ? 'military' : flightMode === 'global' ? 'global' : 'nearby';
  const source = flightMode === 'global' ? 'adsb.lol' : 'airplanes.live';

  return (
    <span className="font-mono text-xs tabular-nums text-[--text-muted]">
      {count} {modeLabel} · polling {interval} · {ago}
      <span className="ml-1 opacity-60">· {source}</span>
    </span>
  );
}

/** Full "Flights" layer row including mode tabs, interval stepper, trails controls. */
export function FlightControls() {
  const flightsEnabled = useFlightsStore((s) => s.flightsEnabled);
  const setFlightsEnabled = useFlightsStore((s) => s.setFlightsEnabled);
  const flightMode = useFlightsStore((s) => s.flightMode);
  const setFlightMode = useFlightsStore((s) => s.setFlightMode);
  const pollIntervalMs = useFlightsStore((s) => s.pollIntervalMs);
  const setPollIntervalMs = useFlightsStore((s) => s.setPollIntervalMs);
  const trailWindowMin = useFlightsStore((s) => s.trailWindowMin);
  const setTrailWindowMin = useFlightsStore((s) => s.setTrailWindowMin);
  const trailBucketMin = useFlightsStore((s) => s.trailBucketMin);
  const setTrailBucketMin = useFlightsStore((s) => s.setTrailBucketMin);
  const trailMinSpeedKts = useFlightsStore((s) => s.trailMinSpeedKts);
  const setTrailMinSpeed = useFlightsStore((s) => s.setTrailMinSpeed);
  const globalTrailsEnabled = useFlightsStore((s) => s.globalTrailsEnabled);
  const setGlobalTrailsEnabled = useFlightsStore((s) => s.setGlobalTrailsEnabled);
  const flightLabelsEnabled = useFlightsStore((s) => s.flightLabelsEnabled);
  const setFlightLabelsEnabled = useFlightsStore((s) => s.setFlightLabelsEnabled);
  const flightTypeFilter = useFlightsStore((s) => s.flightTypeFilter);
  const setFlightTypeFilter = useFlightsStore((s) => s.setFlightTypeFilter);
  const isPolling = useFlightsStore((s) => s.isPolling);
  const isPlayback = usePlaybackStore((s) => s.mode === 'playback');
  const minGroundSpeedKts = useFlightsStore((s) => s.minGroundSpeedKts);
  const setMinGroundSpeedKts = useFlightsStore((s) => s.setMinGroundSpeedKts);
  const aircraftCount = useFlightsStore((s) => s.aircraft.size);
  const speedUnit = useDisplaySettingsStore((s) => s.speedUnit);

  const handleSetFlightMode = useCallback(
    (mode: typeof flightMode) => () => setFlightMode(mode),
    [setFlightMode]
  );

  return (
    <LayerRowShell
      label="Flights"
      icon={Plane}
      enabled={flightsEnabled}
      onToggle={setFlightsEnabled}
      loading={isPolling}
      toggleDisabled={isPolling}
      badges={
        <>
          {flightsEnabled && aircraftCount > 0 && (
            <span
              className="rounded-sm bg-[--accent-amber]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-amber]"
              style={{ boxShadow: 'var(--shadow-glow-amber)' }}
            >
              {aircraftCount.toLocaleString()}
            </span>
          )}
          <LayerInfoTooltip
            label="Flights"
            tooltip="Live aircraft positions from airplanes.live. Updates every 5s by default."
          />
          {flightsEnabled && pollIntervalMs <= 1_000 && !isPlayback && (
            <span className="group relative">
              <AlertTriangle
                size={12}
                className="text-[--accent-amber]"
              />
              <span
                className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-1 -translate-x-1/2 whitespace-nowrap rounded border border-[--border-subtle] bg-[--bg-panel] px-2 py-1 font-mono text-xs text-[--text-muted] opacity-0 transition-opacity group-hover:opacity-100"
              >
                airplanes.live allows max 1 req/sec. Polling at minimum interval.
              </span>
            </span>
          )}
        </>
      }
      status={!isPlayback ? <FlightsStatus /> : null}
    >
      {flightsEnabled && (
        <LayerControlShell className="flex flex-col gap-2">
          {!isPlayback && (
            <>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-[--text-muted]">Mode</span>
                <div className="flex items-center gap-1.5">
                  {/* Active accent mirrors the globe palette: military = red,
                      viewport = primary amber, global = cyan. */}
                  <button
                    type="button"
                    onClick={handleSetFlightMode('military')}
                    className={cn(
                      'rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
                      flightMode === 'military'
                        ? 'border-red-500/60 bg-red-500/20 text-red-400'
                        : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]',
                    )}
                  >
                    Military
                  </button>
                  <button
                    type="button"
                    onClick={handleSetFlightMode('viewport')}
                    className={cn(
                      'rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
                      flightMode === 'viewport'
                        ? 'border-[--accent-amber]/60 bg-[--accent-amber]/20 text-[--accent-amber]'
                        : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]',
                    )}
                  >
                    Viewport
                  </button>
                  <button
                    type="button"
                    onClick={handleSetFlightMode('global')}
                    className={cn(
                      'rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider transition-colors',
                      flightMode === 'global'
                        ? 'border-[--accent-cyan]/60 bg-[--accent-cyan]/20 text-[--accent-cyan]'
                        : 'border-[--border-subtle] text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--accent-amber]',
                    )}
                  >
                    Global
                  </button>
                </div>
              </div>
              {flightMode === 'global' && (
                <span className="font-mono text-[10px] text-[--text-muted] opacity-70">
                  Data from adsb.lol (ODbL)
                </span>
              )}
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-[--text-muted]">Interval</span>
                <PollIntervalStepper value={pollIntervalMs} onChange={setPollIntervalMs} />
              </div>
            </>
          )}
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Global trails</span>
            <Switch
              checked={globalTrailsEnabled}
              onCheckedChange={setGlobalTrailsEnabled}
            />
          </div>
          <div className="flex items-center justify-between">
            <span className="font-mono text-xs text-[--text-muted]">Labels</span>
            <Switch
              checked={flightLabelsEnabled}
              onCheckedChange={setFlightLabelsEnabled}
            />
          </div>
          {/* ─── Color legend + per-category filter ─────────────────────── */}
          <div className="flex flex-col gap-1">
            <span className="font-mono text-xs text-[--text-muted]">Filter</span>
            {CATEGORY_LEGEND.map(({ category, label, color }) => (
              <div key={category} className="flex items-center justify-between pl-1">
                <div className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-2 w-2 flex-shrink-0 rounded-full"
                    style={{ backgroundColor: color }}
                    aria-hidden="true"
                  />
                  <span
                    className={`font-mono text-xs transition-colors ${
                      flightTypeFilter[category]
                        ? 'text-[--text-primary]'
                        : 'text-[--text-muted] opacity-50'
                    }`}
                  >
                    {label}
                  </span>
                </div>
                <Switch
                  checked={flightTypeFilter[category]}
                  onCheckedChange={(enabled) => setFlightTypeFilter(category, enabled)}
                  aria-label={`Show ${label.toLowerCase()} aircraft`}
                />
              </div>
            ))}
          </div>
          {/* ─── Minimum ground speed filter ─────────────────────────────── */}
          {/* Visible in both live and playback modes — hides parked/taxiing  */}
          {/* aircraft (gs ≈ 0). Applies to billboard visibility immediately. */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Tooltip>
                <TooltipTrigger asChild>
                  <span className="cursor-default font-mono text-xs text-[--text-muted]">Min ground speed</span>
                </TooltipTrigger>
                <TooltipContent>
                  {speedUnit === 'kmh'
                    ? 'Hide aircraft slower than this speed. Set ≥ 56 km/h to filter out taxiing & parked aircraft. Range: 0–1100 km/h.'
                    : 'Hide aircraft slower than this speed. Set ≥ 30 kn to filter out taxiing & parked aircraft. Range: 0–594 kn.'}
                </TooltipContent>
              </Tooltip>
              <span className="font-mono text-xs tabular-nums text-[--accent-amber]">
                {minGroundSpeedKts === 0
                  ? `≥ 0 ${speedUnit === 'kmh' ? 'km/h' : 'kn'} (show all)`
                  : `≥ ${formatSpeed(minGroundSpeedKts, speedUnit)}`}
              </span>
            </div>
            <Slider
              min={0}
              max={speedUnit === 'kmh' ? FLIGHT_MAX_KMH : MAX_GROUND_SPEED_KTS}
              step={speedUnit === 'kmh' ? 25 : 15}
              value={[speedUnit === 'kmh' ? Math.round(ktsToKmh(minGroundSpeedKts)) : minGroundSpeedKts]}
              onValueChange={([v]) => {
                if (v !== undefined) {
                  setMinGroundSpeedKts(speedUnit === 'kmh' ? kmhToKts(v) : v);
                }
              }}
              aria-label="Minimum ground speed filter"
            />
            <div className="flex justify-between font-mono text-[10px] text-[--text-muted]/60">
              {speedUnit === 'kmh' ? (
                <>
                  <span>0 km/h</span>
                  <span>550 km/h</span>
                  <span>1100 km/h</span>
                </>
              ) : (
                <>
                  <span>0 kn</span>
                  <span>300 kn</span>
                  <span>594 kn</span>
                </>
              )}
            </div>
          </div>
          {globalTrailsEnabled && (
            <>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-[--text-muted]">Trail window</span>
                <PresetStepper
                  value={trailWindowMin}
                  presets={TRAIL_WINDOW_MIN_PRESETS}
                  onChange={setTrailWindowMin}
                  format={formatTrailWindow}
                  ariaLabel="Trail window"
                  decrementLabel="Shorter trail window"
                  incrementLabel="Longer trail window"
                />
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-[--text-muted]">Trail detail</span>
                <PresetStepper
                  value={trailBucketMin}
                  presets={TRAIL_BUCKET_MIN_PRESETS}
                  onChange={setTrailBucketMin}
                  format={formatTrailBucket}
                  ariaLabel="Trail point spacing"
                  decrementLabel="Finer trail detail"
                  incrementLabel="Coarser trail detail"
                />
              </div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-xs text-[--text-muted]">Min speed</span>
                <PresetStepper
                  value={trailMinSpeedKts}
                  presets={TRAIL_MIN_SPEED_PRESETS}
                  onChange={setTrailMinSpeed}
                  format={formatTrailSpeed}
                  ariaLabel="Trail minimum speed"
                  decrementLabel="Lower minimum speed"
                  incrementLabel="Higher minimum speed"
                />
              </div>
            </>
          )}
          <LayerOpacitySlider layerId="flights" disabled={!flightsEnabled} />
        </LayerControlShell>
      )}
    </LayerRowShell>
  );
}
