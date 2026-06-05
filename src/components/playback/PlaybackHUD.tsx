/**
 * PlaybackHUD — unified transport bar for playback mode.
 *
 * Visible only when `mode === 'playback'`. Groups all playback controls into a
 * single cohesive media-player transport bar at the bottom of the viewport.
 *
 * Rows (top → bottom):
 *  1. Day picker    — quick-select for the last 5 days + date label + reset
 *  2. Transport     — play/pause · prominent scrubber · current timestamp
 *  3. Speed control — segmented preset selector with dominant active state + readout
 */

import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { usePlaybackStore, SPEED_PRESETS, dayStartMs, MAX_RETENTION_DAYS, FLIGHT_TRAIL_MINUTE_OPTIONS, SHIP_TRAIL_MINUTE_OPTIONS } from '@/store/usePlaybackStore';
import type { SpeedPreset } from '@/store/usePlaybackStore';
import { cn } from '@/lib/utils';

const MS_PER_DAY = 24 * 60 * 60 * 1_000;

/** Keyboard scrubber step: Left/Right arrows move the cursor ±15 minutes. */
const SCRUB_STEP_MS = 15 * 60 * 1_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Format epoch ms as HH:MM:SS UTC. */
function fmtTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/** Format epoch ms as short weekday "MON", "TUE", … */
function fmtDay(ms: number): string {
  return new Date(ms).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).toUpperCase();
}

/** Build the list of selectable day starts (newest first). */
function buildDayOptions(): { label: string; title: string; dayStart: number }[] {
  const todayStart = dayStartMs(Date.now());
  const options: { label: string; title: string; dayStart: number }[] = [];
  for (let i = 0; i <= MAX_RETENTION_DAYS; i++) {
    const ds = todayStart - i * MS_PER_DAY;
    const fullDate = new Date(ds).toLocaleDateString('en-US', {
      weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC',
    });
    let label: string;
    let title: string;
    if (i === 0)      { label = 'TODAY'; title = `Today — ${fullDate}`; }
    else if (i === 1) { label = 'YEST';  title = `Yesterday — ${fullDate}`; }
    else              { label = fmtDay(ds); title = fullDate; }
    options.push({ label, title, dayStart: ds });
  }
  return options;
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function PlaybackHUD() {
  const mode           = usePlaybackStore((s) => s.mode);
  const selectedDay    = usePlaybackStore((s) => s.selectedDay);
  const currentTime    = usePlaybackStore((s) => s.currentTime);
  const playing        = usePlaybackStore((s) => s.playing);
  const speedMinPerSec = usePlaybackStore((s) => s.speedMinPerSec);
  const dataLoading    = usePlaybackStore((s) => s.dataLoading);

  const toggle         = usePlaybackStore((s) => s.toggle);
  const setCurrentTime = usePlaybackStore((s) => s.setCurrentTime);
  const setSpeed       = usePlaybackStore((s) => s.setSpeed);
  const setSelectedDay = usePlaybackStore((s) => s.setSelectedDay);
  const pause          = usePlaybackStore((s) => s.pause);

  const prefersReducedMotion = useReducedMotion() ?? false;

  // Ghost-hover position along the scrubber track (fraction 0–1, null = hidden).
  const [ghostFrac, setGhostFrac] = useState<number | null>(null);
  const handleScrubHover = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setGhostFrac(Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
  };

  // Trail settings
  const playbackFlightTrailsEnabled    = usePlaybackStore((s) => s.playbackFlightTrailsEnabled);
  const playbackShipTrailsEnabled      = usePlaybackStore((s) => s.playbackShipTrailsEnabled);
  const playbackFlightTrailMinutes     = usePlaybackStore((s) => s.playbackFlightTrailMinutes);
  const playbackShipTrailMinutes       = usePlaybackStore((s) => s.playbackShipTrailMinutes);
  const setPlaybackFlightTrailsEnabled = usePlaybackStore((s) => s.setPlaybackFlightTrailsEnabled);
  const setPlaybackShipTrailsEnabled   = usePlaybackStore((s) => s.setPlaybackShipTrailsEnabled);
  const setPlaybackFlightTrailMinutes  = usePlaybackStore((s) => s.setPlaybackFlightTrailMinutes);
  const setPlaybackShipTrailMinutes    = usePlaybackStore((s) => s.setPlaybackShipTrailMinutes);

  const dayStart  = selectedDay;
  const daySpanMs = MS_PER_DAY;

  // Fraction of the day consumed: 0 (00:00) → 1 (24:00)
  const progress = Math.max(0, Math.min(1, (currentTime - dayStart) / daySpanMs));
  const pct      = (progress * 100).toFixed(2);

  const dayOptions = buildDayOptions();

  const handleScrubChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fraction = Number(e.target.value) / 86_400_000;
    setCurrentTime(dayStart + fraction * daySpanMs);
  };

  const handleReset = () => {
    pause();
    setCurrentTime(dayStart);
  };

  // Step the cursor ±15 min with Left/Right arrows when the HUD/scrubber is focused.
  const handleHudKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    setCurrentTime(currentTime + dir * SCRUB_STEP_MS); // store clamps to the selected day
  };

  const scrubTrackStyle: React.CSSProperties = {
    background: `linear-gradient(to right, var(--accent-amber) ${pct}%, var(--border-subtle) ${pct}%)`,
  };

  return (
    <AnimatePresence>
      {mode === 'playback' && (
        <motion.div
          key="playback-hud"
          // Use Framer Motion's x so it composes correctly with the y animation
          style={{ x: '-50%' }}
          initial={{ y: 80, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: 80, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 380, damping: 34 }}
          className={cn(
            'pointer-events-auto fixed bottom-4 left-1/2 z-45',
            'w-[min(860px,calc(100vw-2rem))]',
            'rounded border border-[--border-subtle] bg-[--bg-panel]/90',
            'shadow-[0_0_32px_rgba(0,0,0,0.7)] backdrop-blur-md',
            'font-mono text-xs text-[--text-muted]',
          )}
          role="region"
          aria-label="Playback controls"
          onKeyDown={handleHudKeyDown}
        >
          {/* ── Row 1: Day picker ──────────────────────────────────────── */}
          <div className="flex flex-wrap items-center gap-2 border-b border-[--border-subtle] px-3 py-1.5">
            <span className="mr-1 text-[10px] uppercase tracking-widest text-[--text-muted]">Day</span>

            {dayOptions.map(({ label, title, dayStart: ds }) => (
              <button
                key={ds}
                onClick={() => setSelectedDay(ds)}
                title={title}
                aria-label={title}
                className={cn(
                  'rounded px-2 py-0.5 text-[10px] uppercase tracking-wider transition-colors',
                  ds === selectedDay
                    ? 'border border-[--accent-amber]/50 bg-[--accent-amber]/20 text-[--accent-amber]'
                    : 'border border-transparent text-[--text-muted] hover:border-[--border-subtle] hover:text-[--text-primary]',
                )}
              >
                {label}
              </button>
            ))}

            <div className="flex-1" />

            <span className="text-[10px] tabular-nums text-[--text-muted]/60">
              {new Date(selectedDay).toISOString().slice(0, 10)} UTC
            </span>

            <button
              onClick={handleReset}
              title="Jump to start of day"
              className="rounded border border-[--border-subtle] px-2 py-0.5 text-[10px] text-[--text-muted] transition-colors hover:border-[--accent-amber]/50 hover:text-[--accent-amber]"
            >
              ↩ RESET
            </button>
          </div>

          {/* ── Row 2: Transport — play/pause · scrubber · timestamp ───── */}
          <div className="flex items-center gap-3 px-3 py-3">
            {/* Play / Pause */}
            <motion.button
              onClick={toggle}
              whileTap={prefersReducedMotion ? undefined : { scale: 0.88 }}
              whileHover={prefersReducedMotion ? undefined : { scale: 1.08 }}
              transition={{ type: 'spring', stiffness: 420, damping: 22 }}
              className={cn(
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 transition-colors',
                playing
                  ? 'border-[--accent-amber] bg-[--accent-amber]/15 text-[--accent-amber] shadow-[0_0_10px_rgba(245,158,11,0.45)]'
                  : 'border-[--border-subtle] text-[--text-muted] hover:border-[--accent-amber]/60 hover:text-[--accent-amber]',
              )}
              aria-label={playing ? 'Pause playback' : 'Play playback'}
              aria-pressed={playing}
            >
              <span className="text-sm leading-none">{playing ? '⏸' : '▶'}</span>
            </motion.button>

            {/* Start label */}
            <span className="shrink-0 text-[10px] tabular-nums text-[--text-muted]">00:00</span>

            {/* Scrubber — prominent, fills available space */}
            <div
              className="relative flex flex-1 items-center"
              onMouseMove={handleScrubHover}
              onMouseLeave={() => setGhostFrac(null)}
            >
              <input
                type="range"
                min={0}
                max={86_400_000}
                step={1_000}
                value={currentTime - dayStart}
                onChange={handleScrubChange}
                style={scrubTrackStyle}
                className={cn(
                  'h-2 w-full cursor-pointer appearance-none rounded-full',
                  // Webkit thumb — bigger for easier grabbing
                  '[&::-webkit-slider-thumb]:appearance-none',
                  '[&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4',
                  '[&::-webkit-slider-thumb]:rounded-full',
                  '[&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-[--bg-panel]',
                  '[&::-webkit-slider-thumb]:bg-[--accent-amber]',
                  '[&::-webkit-slider-thumb]:shadow-[0_0_8px_rgba(245,158,11,0.8)]',
                  '[&::-webkit-slider-thumb]:cursor-grab',
                  '[&::-webkit-slider-thumb:active]:cursor-grabbing',
                  // Firefox thumb
                  '[&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4',
                  '[&::-moz-range-thumb]:rounded-full',
                  '[&::-moz-range-thumb]:border-none',
                  '[&::-moz-range-thumb]:bg-[--accent-amber]',
                )}
                aria-label="Playback position — use the left and right arrow keys to step 15 minutes"
                aria-keyshortcuts="ArrowLeft ArrowRight"
              />

              {/* Ghost hover marker — faint line + projected time tooltip */}
              {ghostFrac !== null && (
                <div
                  className="pointer-events-none absolute inset-y-0 flex items-center"
                  style={{ left: `${ghostFrac * 100}%` }}
                >
                  <div className="absolute h-5 w-px -translate-x-1/2 rounded-full bg-[--accent-amber]/45" />
                  <div className="absolute bottom-full mb-2 -translate-x-1/2 whitespace-nowrap rounded border border-[--accent-amber]/25 bg-[--bg-panel]/95 px-1.5 py-0.5 font-mono text-[9px] text-[--accent-amber]/75 backdrop-blur-sm">
                    {fmtTime(dayStart + ghostFrac * daySpanMs)}
                  </div>
                </div>
              )}
            </div>

            {/* End label — end-of-day midnight, shown as 23:59 (the conventional last clock minute) */}
            <span
              className="shrink-0 text-[10px] tabular-nums text-[--text-muted]"
              title="End of day (24:00 UTC)"
            >
              23:59
            </span>

            {/* Current timestamp — prominent */}
            <span className="ml-1 min-w-[7.5rem] shrink-0 text-right font-semibold tabular-nums text-[--accent-amber]">
              {fmtTime(currentTime)}{' '}
              <span className="font-normal text-[--accent-amber]/60">UTC</span>
            </span>
          </div>

          {/* ── Row 3: Speed segmented control ──────────────────────────── */}
          <div className="flex flex-wrap items-center gap-3 border-t border-[--border-subtle] px-3 py-2">
            <span className="text-[10px] uppercase tracking-widest text-[--text-muted]">Speed</span>

            {/* Segmented control — joined buttons, one rounded border around the group */}
            <div className="flex overflow-hidden rounded border border-[--border-subtle]">
              {(SPEED_PRESETS as readonly SpeedPreset[]).map((s) => {
                const isActive = s === speedMinPerSec;
                return (
                  <button
                    key={s}
                    onClick={() => setSpeed(s)}
                    className={cn(
                      'border-r border-[--border-subtle] px-3 py-1 text-[11px] last:border-r-0',
                      'transition-[background-color,color,box-shadow] duration-100',
                      isActive
                        ? 'bg-[--accent-amber] font-bold text-[--bg-base] shadow-[0_0_14px_rgba(245,158,11,0.55)]'
                        : 'bg-transparent text-[--text-muted] hover:bg-[--border-subtle]/40 hover:text-[--text-primary]',
                    )}
                    aria-pressed={isActive}
                    aria-label={`Set speed to ${s}×`}
                  >
                    {s}×
                  </button>
                );
              })}
            </div>

            {/* Active speed readout — unambiguous text indicator */}
            <span className="flex items-center gap-1 text-[10px]">
              <span className="text-[--accent-amber]">▶</span>
              <span className="font-semibold tabular-nums text-[--accent-amber]">{speedMinPerSec} min/s</span>
            </span>

            <div className="flex-1" />

            {/* Scrubber keyboard hint — accessible version lives on the slider's aria-label */}
            <span
              className="hidden items-center gap-1 text-[10px] text-[--text-muted]/50 sm:flex"
              title="Step the timeline ±15 minutes using the arrow keys"
              aria-hidden="true"
            >
              <kbd className="rounded border border-[--border-subtle] bg-[--bg-base] px-1 py-0.5 text-[9px] leading-none">←</kbd>
              <kbd className="rounded border border-[--border-subtle] bg-[--bg-base] px-1 py-0.5 text-[9px] leading-none">→</kbd>
              <span className="uppercase tracking-wider">scrub 15m</span>
            </span>

            {/* Loading indicator */}
            {dataLoading && (
              <span className="flex items-center gap-1 text-[10px] text-[--accent-cyan]">
                <span className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-[--accent-cyan]" />
                FETCHING
              </span>
            )}
          </div>

          {/* ── Row 4: Trail settings ────────────────────────────────────── */}
          <div className="flex flex-wrap items-center gap-3 border-t border-[--border-subtle] px-3 py-2">
            <span className="text-[10px] uppercase tracking-widest text-[--text-muted]">Trails</span>

            {/* ── Flight trails ── */}
            <div className="flex items-center gap-1.5">
              {/* Toggle */}
              <button
                onClick={() => setPlaybackFlightTrailsEnabled(!playbackFlightTrailsEnabled)}
                className={cn(
                  'flex h-6 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-all',
                  playbackFlightTrailsEnabled
                    ? 'border-[--accent-cyan]/50 bg-[--accent-cyan]/20'
                    : 'border-[--border-subtle] bg-transparent',
                )}
                aria-pressed={playbackFlightTrailsEnabled}
                aria-label="Toggle flight trails in playback"
              >
                <span className={cn(
                  'inline-block h-3.5 w-3.5 rounded-full border transition-all',
                  playbackFlightTrailsEnabled
                    ? 'translate-x-[18px] border-[--accent-cyan] bg-[--accent-cyan]'
                    : 'translate-x-0.5 border-[--border-subtle] bg-[--text-muted]/30',
                )} />
              </button>

              <span
                role="img"
                aria-label="Flight trails"
                className={cn(
                  'text-[10px] tabular-nums',
                  playbackFlightTrailsEnabled ? 'text-[--accent-cyan]' : 'text-[--text-muted]',
                )}
              >
                ✈
              </span>

              {/* Flight trail length picker */}
              <div className="flex overflow-hidden rounded border border-[--border-subtle]">
                {(FLIGHT_TRAIL_MINUTE_OPTIONS as readonly number[]).map((m) => (
                  <button
                    key={m}
                    onClick={() => setPlaybackFlightTrailMinutes(m)}
                    disabled={!playbackFlightTrailsEnabled}
                    className={cn(
                      'border-r border-[--border-subtle] px-2.5 py-1 text-[10px] transition-all last:border-r-0',
                      m === playbackFlightTrailMinutes && playbackFlightTrailsEnabled
                        ? 'bg-[--accent-cyan] font-bold text-[--bg-base] shadow-[0_0_14px_rgba(34,211,238,0.55)]'
                        : 'bg-transparent text-[--text-muted] hover:bg-[--border-subtle]/40 hover:text-[--text-primary]',
                      !playbackFlightTrailsEnabled && 'cursor-not-allowed opacity-40',
                    )}
                    aria-pressed={m === playbackFlightTrailMinutes}
                    aria-label={`Flight trail ${m} min`}
                  >
                    {m}m
                  </button>
                ))}
              </div>
            </div>

            <span className="text-[--border-subtle]">|</span>

            {/* ── Ship trails ── */}
            <div className="flex items-center gap-1.5">
              {/* Toggle */}
              <button
                onClick={() => setPlaybackShipTrailsEnabled(!playbackShipTrailsEnabled)}
                className={cn(
                  'flex h-6 w-9 shrink-0 cursor-pointer items-center rounded-full border transition-all',
                  playbackShipTrailsEnabled
                    ? 'border-[--accent-amber]/50 bg-[--accent-amber]/20'
                    : 'border-[--border-subtle] bg-transparent',
                )}
                aria-pressed={playbackShipTrailsEnabled}
                aria-label="Toggle ship trails in playback"
              >
                <span className={cn(
                  'inline-block h-3.5 w-3.5 rounded-full border transition-all',
                  playbackShipTrailsEnabled
                    ? 'translate-x-[18px] border-[--accent-amber] bg-[--accent-amber]'
                    : 'translate-x-0.5 border-[--border-subtle] bg-[--text-muted]/30',
                )} />
              </button>

              <span
                role="img"
                aria-label="Ship trails"
                className={cn(
                  'text-[10px] tabular-nums',
                  playbackShipTrailsEnabled ? 'text-[--accent-amber]' : 'text-[--text-muted]',
                )}
              >
                ⛴
              </span>

              {/* Ship trail length picker */}
              <div className="flex overflow-hidden rounded border border-[--border-subtle]">
                {(SHIP_TRAIL_MINUTE_OPTIONS as readonly number[]).map((m) => (
                  <button
                    key={m}
                    onClick={() => setPlaybackShipTrailMinutes(m)}
                    disabled={!playbackShipTrailsEnabled}
                    className={cn(
                      'border-r border-[--border-subtle] px-2.5 py-1 text-[10px] transition-all last:border-r-0',
                      m === playbackShipTrailMinutes && playbackShipTrailsEnabled
                        ? 'bg-[--accent-amber] font-bold text-[--bg-base] shadow-[0_0_14px_rgba(245,158,11,0.55)]'
                        : 'bg-transparent text-[--text-muted] hover:bg-[--border-subtle]/40 hover:text-[--text-primary]',
                      !playbackShipTrailsEnabled && 'cursor-not-allowed opacity-40',
                    )}
                    aria-pressed={m === playbackShipTrailMinutes}
                    aria-label={`Ship trail ${m >= 60 ? `${m / 60}h` : `${m}m`}`}
                  >
                    {m >= 60 ? `${m / 60}h` : `${m}m`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
