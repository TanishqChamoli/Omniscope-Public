import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';

const HINT_KEY = 'omniscope-first-run-v1';

function HintRow({ keys, label }: { keys: string; label: string }) {
  return (
    <div className="flex items-center gap-2">
      <kbd className="inline-flex shrink-0 items-center rounded border border-[--border-subtle] bg-[--bg-base] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[--text-primary] shadow-sm">
        {keys}
      </kbd>
      <span className="font-mono text-[10px] text-[--text-muted]">{label}</span>
    </div>
  );
}

/**
 * One-time dismissible hint that surfaces key affordances on first load.
 *
 * Dismissal is persisted in `localStorage` under `HINT_KEY` — it never shows
 * again once dismissed. Appears at the bottom-center of the screen with a
 * Framer Motion slide-up entrance after a short delay.
 *
 * Mount once in `App.tsx`.
 */
export function FirstRunHint() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!localStorage.getItem(HINT_KEY)) setVisible(true);
  }, []);

  function dismiss() {
    localStorage.setItem(HINT_KEY, '1');
    setVisible(false);
  }

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          key="frh"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ delay: 1.2, duration: 0.35, ease: 'easeOut' }}
          className="pointer-events-auto fixed bottom-8 left-1/2 z-[60] -translate-x-1/2"
        >
          <div className="relative flex max-w-xs items-start gap-3 overflow-hidden rounded-lg border border-[--border-subtle] bg-[--bg-panel]/95 px-5 py-3.5 shadow-[0_0_40px_rgba(0,0,0,0.7)] backdrop-blur-xl">
            {/* Amber left accent strip */}
            <div
              className="absolute inset-y-0 left-0 w-[3px] rounded-l-lg"
              style={{ background: 'var(--accent-amber)' }}
            />

            <div className="flex flex-col gap-2.5">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.25em] text-[--accent-amber]">
                Getting Started
              </p>
              <div className="grid grid-cols-2 gap-x-5 gap-y-1.5">
                <HintRow keys="⌘K" label="Command palette" />
                <HintRow keys="⇧+Click" label="Area Scan" />
                <HintRow keys="?" label="All shortcuts" />
                <HintRow keys="R" label="Reset view" />
              </div>
              <p className="font-mono text-[10px] text-[--text-muted]/60">
                Use the{' '}
                <span className="text-[--text-muted]">LIVE · PLAYBACK</span>{' '}
                toggle at top to switch modes
              </p>
            </div>

            <button
              type="button"
              onClick={dismiss}
              aria-label="Dismiss hint"
              className="shrink-0 text-[--text-muted]/40 transition-colors hover:text-[--text-primary] focus-visible:outline-none"
            >
              <X size={13} />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
