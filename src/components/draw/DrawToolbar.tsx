/**
 * DrawToolbar — bottom-left entry point for the line-drawing intel tools.
 *
 * Three mutually-exclusive toggle buttons (MEASURE / TRIPWIRE / GEOFENCE) drive
 * {@link useDrawStore.setMode}; clicking the active tool exits draw mode. While
 * a tool is active a hint card appears with the live vertex count and the
 * finish/undo/cancel affordances (the same actions also bound to globe
 * double-click / Enter / Backspace / Esc in Globe.tsx). The minimum vertices to
 * finish differ per tool ({@link MIN_VERTICES}: 2 for lines, 3 for the polygon).
 *
 * Always-visible HUD chrome, so it is mounted eagerly (not lazy-loaded).
 */

import { Ruler, Spline, Hexagon, Undo2, Check, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useDrawStore, MIN_VERTICES, type DrawMode } from '@/store/useDrawStore';

const MODE_LABEL: Record<Exclude<DrawMode, 'none'>, string> = {
  measure: 'Measure',
  tripwire: 'Tripwire',
  geofence: 'Geofence',
};

interface ToolButtonProps {
  icon: LucideIcon;
  label: string;
  accent: 'amber' | 'cyan';
  isActive: boolean;
  onClick: () => void;
}

function ToolButton({ icon: Icon, label, accent, isActive, onClick }: ToolButtonProps) {
  return (
    <button
      onClick={onClick}
      aria-pressed={isActive}
      className={cn(
        'flex items-center gap-1.5 rounded-sm px-2.5 py-1.5 font-mono text-xs font-medium uppercase tracking-wide transition-colors',
        'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-cyan]',
        isActive
          ? accent === 'amber'
            ? 'bg-[--accent-amber]/15 text-[--accent-amber]'
            : 'bg-[--accent-cyan]/15 text-[--accent-cyan]'
          : 'text-[--text-muted] hover:bg-[--border-subtle]/50 hover:text-[--text-primary]',
      )}
    >
      <Icon size={14} aria-hidden="true" />
      {label}
    </button>
  );
}

const HINT_BTN =
  'flex items-center gap-1 rounded-sm border border-[--border-subtle] px-2 py-1 text-[10px] uppercase tracking-wide text-[--text-muted] transition-colors hover:text-[--text-primary] hover:border-[--accent-cyan]/50 disabled:pointer-events-none disabled:opacity-40';

export function DrawToolbar() {
  const mode = useDrawStore((s) => s.mode);
  const draftLen = useDrawStore((s) => s.draft.length);
  const setMode = useDrawStore((s) => s.setMode);
  const undoVertex = useDrawStore((s) => s.undoVertex);
  const commitDraft = useDrawStore((s) => s.commitDraft);
  const prefersReduced = useReducedMotion();

  const active = mode !== 'none';
  const canFinish = mode !== 'none' && draftLen >= MIN_VERTICES[mode];
  const toggle = (m: DrawMode) => setMode(mode === m ? 'none' : m);

  const transition = prefersReduced ? { duration: 0 } : { duration: 0.2, ease: 'easeOut' };

  return (
    <div className="pointer-events-auto fixed bottom-4 left-4 z-40 flex flex-col gap-2">
      <AnimatePresence>
        {active && (
          <motion.div
            key="draw-hint"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={transition}
            className="hud-bracket panel-glass w-64 rounded-lg px-3 py-2.5"
          >
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-mono text-[11px] font-bold uppercase tracking-widest text-[--accent-amber]">
                {MODE_LABEL[mode]}
              </span>
              <span className="rounded-sm bg-[--accent-amber]/15 px-1.5 py-0.5 font-mono text-[10px] text-[--accent-amber]">
                {draftLen} pt{draftLen === 1 ? '' : 's'}
              </span>
            </div>
            <p className="font-mono text-[10px] leading-relaxed text-[--text-muted]">
              Click globe to add points · double-click or Enter to finish · Esc to cancel
            </p>
            <div className="mt-2 flex gap-1.5">
              <button onClick={undoVertex} disabled={draftLen === 0} className={HINT_BTN}>
                <Undo2 size={11} aria-hidden="true" /> Undo
              </button>
              <button onClick={commitDraft} disabled={!canFinish} className={HINT_BTN}>
                <Check size={11} aria-hidden="true" /> Finish
              </button>
              <button onClick={() => setMode('none')} className={HINT_BTN}>
                <X size={11} aria-hidden="true" /> Cancel
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="hud-bracket panel-glass flex items-center gap-1 rounded-lg p-1.5">
        <ToolButton
          icon={Ruler}
          label="Measure"
          accent="cyan"
          isActive={mode === 'measure'}
          onClick={() => toggle('measure')}
        />
        <ToolButton
          icon={Spline}
          label="Tripwire"
          accent="amber"
          isActive={mode === 'tripwire'}
          onClick={() => toggle('tripwire')}
        />
        <ToolButton
          icon={Hexagon}
          label="Geofence"
          accent="amber"
          isActive={mode === 'geofence'}
          onClick={() => toggle('geofence')}
        />
      </div>
    </div>
  );
}
