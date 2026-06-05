/**
 * LoadingSplash — full-screen initialization overlay.
 *
 * Shown while the Cesium globe is setting up. Fades out the moment
 * `globeReady` flips to `true` in the app store, then fully unmounts.
 *
 * Visual design:
 *  - Dot-matrix grid texture on the background
 *  - Radial vignette to keep the eye centred
 *  - Single horizontal scan-sweep line (CSS, runs once on mount)
 *  - Radar widget: two static rings + rotating conic-gradient sweep arm
 *    + two staggered ping rings expanding outward
 *  - Staggered title / subtitle fade-up
 *  - Amber progress bar sweeping left→right
 *
 * All motion honours `prefers-reduced-motion` via Framer Motion's
 * `useReducedMotion()` hook. CSS animations are disabled by the
 * reduced-motion media query in globals.css.
 *
 * Mounting: already mounted in src/App.tsx — no changes needed there.
 */

import { useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { useAppStore } from '@/store/useAppStore';

export function LoadingSplash() {
  const globeReady = useAppStore((s) => s.globeReady);
  // Start hidden immediately if globe was already ready at mount (hot-reload).
  const [hidden, setHidden] = useState(() => globeReady);
  const prefersReducedMotion = useReducedMotion() ?? false;

  if (hidden) return null;

  return (
    <AnimatePresence onExitComplete={() => setHidden(true)}>
      {!globeReady && (
        <motion.div
          key="splash"
          className="pointer-events-none fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden bg-[--bg-base]"
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: prefersReducedMotion ? 0 : 0.65, ease: 'easeOut' }}
        >
          {/* ── Background layers ──────────────────────────────────────── */}
          {/* Dot-matrix grid texture */}
          <div className="app-grid-texture absolute inset-0 opacity-50" />
          {/* Vignette pushes darkness to edges */}
          <div className="vignette-overlay absolute inset-0" />

          {/* Scan-sweep line — single pass top → bottom on mount */}
          {!prefersReducedMotion && (
            <div
              className="animate-scan-sweep pointer-events-none absolute inset-x-0 h-px bg-gradient-to-r from-transparent via-[--accent-amber]/40 to-transparent"
              style={{ top: 0 }}
            />
          )}

          {/* ── Content ────────────────────────────────────────────────── */}
          <div className="relative z-10 flex flex-col items-center gap-7">

            {/* Radar widget */}
            <div className="relative flex h-28 w-28 items-center justify-center">
              {/* Expanding ping rings — staggered delays */}
              {!prefersReducedMotion && (
                <>
                  <div
                    className="animate-radar-ping absolute h-full w-full rounded-full border border-[--accent-amber]/25"
                    style={{ animationDelay: '0s' }}
                  />
                  <div
                    className="animate-radar-ping absolute h-full w-full rounded-full border border-[--accent-amber]/15"
                    style={{ animationDelay: '0.8s' }}
                  />
                </>
              )}

              {/* Static structural rings */}
              <div className="absolute inset-0 rounded-full border border-[--accent-amber]/20" />
              <div className="absolute inset-6 rounded-full border border-[--accent-amber]/12" />

              {/* Rotating sweep arm — conic-gradient gives the trail glow */}
              {!prefersReducedMotion && (
                <motion.div
                  className="absolute inset-0 rounded-full"
                  style={{
                    background:
                      'conic-gradient(from 0deg, transparent 0deg, rgba(245,158,11,0.20) 60deg, transparent 60deg)',
                  }}
                  animate={{ rotate: 360 }}
                  transition={{ duration: 3, ease: 'linear', repeat: Infinity }}
                />
              )}

              {/* Centre dot */}
              <div className="animate-pulse-amber h-2.5 w-2.5 rounded-full bg-[--accent-amber]" />
            </div>

            {/* Title block */}
            <motion.div
              className="flex flex-col items-center gap-1.5"
              initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.3, ease: 'easeOut' }}
            >
              <p className="font-mono text-2xl font-semibold tracking-[0.35em] text-[--text-primary]">
                OMNISCOPE
              </p>
              <p className="font-mono text-[11px] uppercase tracking-[0.2em] text-[--text-muted]/55">
                Initializing…
              </p>
            </motion.div>

            {/* Progress bar */}
            <div className="h-px w-56 overflow-hidden bg-[--border-subtle]">
              <motion.div
                className="h-full bg-gradient-to-r from-[--accent-amber]/20 via-[--accent-amber] to-[--accent-amber]/20"
                initial={prefersReducedMotion ? false : { scaleX: 0 }}
                animate={{ scaleX: 1 }}
                transition={{
                  duration: 1.8,
                  delay: 0.45,
                  ease: [0.25, 0.46, 0.45, 0.94],
                }}
                style={{ transformOrigin: 'left' }}
              />
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
