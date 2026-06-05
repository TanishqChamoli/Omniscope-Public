import { AnimatePresence, motion } from 'framer-motion';
import { usePlaybackStore } from '@/store/usePlaybackStore';

/**
 * Amber alert banner shown just below the top bar when in PLAYBACK mode.
 *
 * Makes it unmistakable that the user is viewing historical data rather than
 * a live feed. Shows "PLAYBACK MODE" plus the selected day's UTC date.
 *
 * Positioned `fixed top-12` so it sits immediately below the HUD header
 * without affecting normal document flow. Inherits `pointer-events-none`
 * from the HudShell container — purely informational.
 */
export function PlaybackBanner() {
  const mode        = usePlaybackStore((s) => s.mode);
  const selectedDay = usePlaybackStore((s) => s.selectedDay);

  const dateLabel = new Date(selectedDay).toLocaleDateString('en-US', {
    weekday: 'short',
    year:    'numeric',
    month:   'short',
    day:     'numeric',
    timeZone: 'UTC',
  });

  return (
    <AnimatePresence>
      {mode === 'playback' && (
        <motion.div
          key="playback-banner"
          initial={{ y: -40, opacity: 0 }}
          animate={{ y: 0,   opacity: 1 }}
          exit={{    y: -40, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 420, damping: 38 }}
          className="pointer-events-none fixed inset-x-0 top-12 z-[42] flex items-center justify-center gap-3 border-b border-[--accent-amber]/30 bg-[--accent-amber]/[0.07] py-1.5 backdrop-blur-sm"
          aria-live="polite"
          aria-label={`Playback mode — viewing ${dateLabel} UTC`}
        >
          <span className="font-mono text-[11px] font-bold uppercase tracking-[0.3em] text-[--accent-amber]">
            ◼ PLAYBACK MODE
          </span>
          <span className="text-[--accent-amber]/35 font-mono text-xs" aria-hidden>
            │
          </span>
          <span className="font-mono text-[11px] text-[--accent-amber]/75">
            {dateLabel} <span className="text-[--accent-amber]/50">UTC</span>
          </span>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
