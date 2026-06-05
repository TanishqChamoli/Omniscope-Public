import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { MousePointerClick, X } from 'lucide-react';
import { useAreaScanStore } from '@/store/useAreaScanStore';

const HINT_KEY = 'omniscope-area-scan-hint-v1';

/**
 * One-time contextual hint that surfaces the Shift+Click affordance the first
 * time Area Scan is enabled (I5). Mirrors the global `FirstRunHint` visual
 * treatment — bottom-center glass card with an amber accent — but is scoped to
 * the Area Scan tool and persists its own dismissal flag.
 *
 * Lifecycle:
 *   - Shows once, the first time `areaScanEnabled` flips true (and the flag is
 *     not already set in `localStorage`).
 *   - Auto-dismisses (and persists) as soon as the user places a scan center,
 *     since the affordance has clearly been discovered.
 *   - Manually dismissable via the close button.
 *
 * Rendered by {@link AreaScanPanel}; safe to mount unconditionally.
 */
export function FirstRunHint() {
  const areaScanEnabled = useAreaScanStore((s) => s.areaScanEnabled);
  const scanPoint = useAreaScanStore((s) => s.scanPoint);
  const [visible, setVisible] = useState(false);

  // Surface the hint the first time Area Scan is enabled.
  useEffect(() => {
    if (!areaScanEnabled) return;
    if (localStorage.getItem(HINT_KEY)) return;
    setVisible(true);
  }, [areaScanEnabled]);

  // Once the user drops a scan center, the affordance is discovered — retire it.
  useEffect(() => {
    if (visible && scanPoint) dismiss();
  }, [visible, scanPoint]);

  function dismiss() {
    localStorage.setItem(HINT_KEY, '1');
    setVisible(false);
  }

  return (
    <AnimatePresence>
      {visible && areaScanEnabled && (
        <motion.div
          key="area-scan-frh"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 12 }}
          transition={{ delay: 0.4, duration: 0.35, ease: 'easeOut' }}
          className="pointer-events-auto fixed bottom-8 left-1/2 z-[60] -translate-x-1/2"
        >
          <div className="relative flex max-w-sm items-start gap-3 overflow-hidden rounded-lg border border-[--border-subtle] bg-[--bg-panel]/95 px-5 py-3.5 shadow-[0_0_40px_rgba(0,0,0,0.7)] backdrop-blur-xl">
            {/* Amber left accent strip — matches the Area Scan tool identity. */}
            <div
              className="absolute inset-y-0 left-0 w-[3px] rounded-l-lg"
              style={{ background: 'var(--accent-amber)' }}
            />

            <MousePointerClick
              size={18}
              className="mt-0.5 shrink-0 text-[--accent-amber]"
              aria-hidden="true"
            />

            <div className="flex flex-col gap-1.5">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.25em] text-[--accent-amber]">
                Area Scan
              </p>
              <p className="font-mono text-xs leading-relaxed text-[--text-primary]">
                Hold{' '}
                <kbd className="inline-flex items-center rounded border border-[--border-subtle] bg-[--bg-base] px-1.5 py-0.5 font-mono text-[10px] leading-none text-[--text-primary] shadow-sm">
                  ⇧ Shift
                </kbd>{' '}
                and click anywhere on the globe to set the scan center.
              </p>
            </div>

            <button
              type="button"
              onClick={dismiss}
              aria-label="Dismiss Area Scan hint"
              className="shrink-0 text-[--text-muted]/40 transition-colors hover:text-[--text-primary] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[--accent-amber] focus-visible:ring-offset-1 focus-visible:ring-offset-[--bg-panel]"
            >
              <X size={13} />
            </button>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
