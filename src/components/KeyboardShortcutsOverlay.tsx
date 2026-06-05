import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Keyboard, X } from 'lucide-react';
import { useFocusTrap } from '@/hooks/useFocusTrap';

interface ShortcutEntry {
  keys: string[];
  label: string;
  category: string;
}

const SHORTCUTS: ShortcutEntry[] = [
  // Navigation
  { keys: ['⌘K', 'Ctrl+K'], label: 'Open / close command palette', category: 'Navigation' },
  { keys: ['?'],             label: 'Show keyboard shortcuts',       category: 'Navigation' },
  { keys: ['R'],             label: 'Reset camera to globe view',    category: 'Navigation' },
  { keys: ['B'],             label: 'Toggle camera preset palette',  category: 'Navigation' },
  {
    keys: ['1', '2', '3', '4'],
    label: 'Jump camera region: World / Cities / Geopolitical / Natural',
    category: 'Navigation',
  },

  // Globe interactions
  {
    keys: ['Shift + Click'],
    label: 'Place area-scan center (Area Scan must be enabled)',
    category: 'Globe',
  },

  // Playback
  { keys: ['Space'], label: 'Play / pause (Playback mode only)', category: 'Playback' },
];

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex items-center rounded border border-[--border-subtle] bg-[--bg-base] px-2 py-1 font-mono text-[11px] text-[--text-primary] shadow-sm">
      {children}
    </kbd>
  );
}

const CATEGORIES = Array.from(new Set(SHORTCUTS.map((s) => s.category)));

/**
 * Pure presentational view for the keyboard-shortcuts modal: a blurred
 * full-screen scrim plus a centered glass panel listing every shortcut.
 *
 * Stateless by design — visibility and the open/close animation lifecycle are
 * owned by {@link KeyboardShortcutsOverlay}. Exported separately so the markup
 * (centering, sizing, content) can be exercised by headless render tests
 * without needing to drive the parent's internal state.
 *
 * Layout: a `fixed inset-0 flex items-center justify-center` container centers
 * the panel on the whole viewport (so it is never offset by side panels). The
 * scrim sits below and intercepts outside clicks; the centering layer is
 * `pointer-events-none` so empty-area clicks fall through to it.
 *
 * @param onClose Invoked when the scrim or the close (×) button is clicked.
 */
export function KeyboardShortcutsOverlayView({ onClose }: { onClose: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);

  // Trap focus within the dialog while it is mounted; restore to the trigger on close.
  useFocusTrap({ active: true, containerRef: panelRef });

  return (
    <>
      {/* Blurred dark scrim — clicking anywhere outside the panel closes it. */}
      <motion.div
        key="ks-bd"
        className="fixed inset-0 z-[120] bg-black/60 backdrop-blur-md"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.15 }}
        onClick={onClose}
      />

      {/* Full-screen flex container centers the panel on the whole viewport.
          pointer-events-none lets clicks in the empty area fall through to the
          scrim above; the panel re-enables pointer events for itself. */}
      <div className="pointer-events-none fixed inset-0 z-[121] flex items-center justify-center p-4">
        <motion.div
          key="ks-panel"
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Keyboard shortcuts"
          className="panel-glass hud-bracket pointer-events-auto relative w-full max-w-3xl rounded-lg"
          initial={{ opacity: 0, scale: 0.96, y: 8 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.96, y: 8 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
        >
          {/* Palantir scanline atmosphere */}
          <div className="scanline-overlay pointer-events-none absolute inset-0 rounded-lg" />

          {/* Header */}
          <div className="relative flex items-center gap-3 border-b border-[--border-subtle] px-8 py-5">
            <Keyboard size={18} className="shrink-0 text-[--accent-amber]" />
            <span className="flex-1 font-mono text-sm font-semibold uppercase tracking-widest text-[--text-primary]">
              Keyboard Shortcuts
            </span>
            <button
              onClick={onClose}
              className="text-[--text-muted] transition-colors hover:text-[--text-primary]"
              aria-label="Close shortcuts overlay"
            >
              <X size={16} />
            </button>
          </div>

          {/* Body — categories balanced across two columns to fill the wider panel */}
          <div className="relative max-h-[70vh] overflow-y-auto px-8 py-7">
            <div className="columns-1 gap-x-12 sm:columns-2">
              {CATEGORIES.map((cat) => (
                <div key={cat} className="mb-7 break-inside-avoid last:mb-0">
                  <p className="mb-3 font-mono text-[11px] uppercase tracking-[0.2em] text-[--accent-cyan]/70">
                    {cat}
                  </p>
                  <div className="space-y-3">
                    {SHORTCUTS.filter((s) => s.category === cat).map((s, i) => (
                      <div key={i} className="flex items-start justify-between gap-4">
                        <span className="font-mono text-[13px] leading-relaxed text-[--text-muted]">
                          {s.label}
                        </span>
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                          {s.keys.map((k, ki) => (
                            <span key={ki} className="flex items-center gap-1.5">
                              {ki > 0 && (
                                <span className="text-[10px] text-[--text-muted]/40">/</span>
                              )}
                              <Kbd>{k}</Kbd>
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Footer */}
          <div className="relative border-t border-[--border-subtle] px-8 py-4">
            <p className="font-mono text-[11px] text-[--text-muted]/50">
              Press <Kbd>?</Kbd> or <Kbd>Esc</Kbd> to close
            </p>
          </div>
        </motion.div>
      </div>
    </>
  );
}

/**
 * Modal listing all registered keyboard shortcuts.
 *
 * Opens/closes via the `omniscope:toggleShortcuts` custom window event
 * (fired by `useGlobalKeyboard` when `?` is pressed, or by the HUD help button)
 * and also closes on `Esc` or a click on the blurred backdrop.
 *
 * Mount once in App.tsx alongside `<CommandPalette />`.
 */
export function KeyboardShortcutsOverlay() {
  const [open, setOpen] = useState(false);

  // Listen for global toggle event
  useEffect(() => {
    const handler = () => setOpen((v) => !v);
    window.addEventListener('omniscope:toggleShortcuts', handler);
    return () => window.removeEventListener('omniscope:toggleShortcuts', handler);
  }, []);

  // Esc closes
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [open]);

  return (
    <AnimatePresence>
      {open && <KeyboardShortcutsOverlayView key="ks-overlay" onClose={() => setOpen(false)} />}
    </AnimatePresence>
  );
}
