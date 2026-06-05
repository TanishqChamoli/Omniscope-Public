import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Bookmark, BookmarkPlus, Check, Clock, Layers, Pencil, Trash2, X } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAppStore } from '@/store/useAppStore';
import { useSavedViewsStore } from '@/store/useSavedViewsStore';
import { toast } from '@/store/useToastStore';
import type { SavedView } from '@/lib/savedViews/types';
import { cn } from '@/lib/utils';

/** Compact "x ago" formatter for a saved view's creation time. */
function formatRelativeTime(ts: number, now: number): string {
  const sec = Math.max(0, Math.round((now - ts) / 1000));
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 7) return `${day}d ago`;
  return new Date(ts).toLocaleDateString();
}

interface SavedViewRowProps {
  view: SavedView;
  isEditing: boolean;
  onApply: (id: string) => void;
  onStartRename: (view: SavedView) => void;
  onCommitRename: (id: string, name: string) => void;
  onCancelRename: () => void;
  onDelete: (id: string) => void;
}

function SavedViewRow({
  view,
  isEditing,
  onApply,
  onStartRename,
  onCommitRename,
  onCancelRename,
  onDelete,
}: SavedViewRowProps) {
  const [draft, setDraft] = useState(view.name);
  const inputRef = useRef<HTMLInputElement>(null);

  // Re-seed the draft + focus whenever this row enters edit mode.
  useEffect(() => {
    if (isEditing) {
      setDraft(view.name);
      // Focus + select after the input mounts.
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      });
    }
  }, [isEditing, view.name]);

  if (isEditing) {
    return (
      <li className="border-b border-[--border-subtle]/40 last:border-b-0">
        <div className="flex items-center gap-1.5 px-2.5 py-2">
          <input
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onCommitRename(view.id, draft);
              else if (e.key === 'Escape') {
                e.stopPropagation();
                onCancelRename();
              }
            }}
            aria-label={`Rename ${view.name}`}
            className="min-w-0 flex-1 rounded-none border border-[--accent-amber]/60 bg-[--bg-base]/60 px-2 py-1 font-mono text-[11px] text-[--text-primary] outline-none placeholder:text-[--text-muted]/50 focus:border-[--accent-amber]"
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onCommitRename(view.id, draft)}
                aria-label="Confirm rename"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-none border border-[--border-subtle] text-[--accent-amber] transition-colors hover:border-[--accent-amber]"
              >
                <Check size={12} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="font-mono text-[10px]">Save name</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onCancelRename}
                aria-label="Cancel rename"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-none border border-[--border-subtle] text-[--text-muted] transition-colors hover:border-[--accent-red] hover:text-[--accent-red]"
              >
                <X size={12} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="font-mono text-[10px]">Cancel</TooltipContent>
          </Tooltip>
        </div>
      </li>
    );
  }

  const layerCount = view.enabledLayers.length;
  const mode = view.playback?.mode ?? 'live';

  return (
    <li className="group border-b border-[--border-subtle]/40 last:border-b-0">
      <div className="flex items-stretch">
        {/* Apply — the whole left block is the click target */}
        <button
          type="button"
          onClick={() => onApply(view.id)}
          title={`Restore "${view.name}"`}
          className="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-2.5 py-2 text-left transition-colors hover:bg-[--accent-amber]/10"
        >
          <span className="w-full truncate font-mono text-[12px] text-[--text-primary] group-hover:text-[--accent-amber]">
            {view.name}
          </span>
          <span className="flex items-center gap-2 font-mono text-[9px] uppercase tracking-wider text-[--text-muted]">
            <span className="flex items-center gap-1">
              <Layers size={9} />
              {layerCount}
            </span>
            <span
              className={cn(
                'rounded-none border px-1 py-px text-[8px]',
                mode === 'playback'
                  ? 'border-[--accent-amber]/50 text-[--accent-amber]'
                  : 'border-[--accent-cyan]/40 text-[--accent-cyan]',
              )}
            >
              {mode}
            </span>
            <span className="flex items-center gap-1 text-[--text-muted]/70">
              <Clock size={9} />
              {formatRelativeTime(view.createdAt, Date.now())}
            </span>
          </span>
        </button>

        {/* Row actions */}
        <div className="flex items-center gap-1 px-2 opacity-60 transition-opacity group-hover:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onStartRename(view)}
                aria-label={`Rename ${view.name}`}
                className="flex h-6 w-6 items-center justify-center rounded-none border border-transparent text-[--text-muted] transition-colors hover:border-[--border-subtle] hover:text-[--accent-amber]"
              >
                <Pencil size={12} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="font-mono text-[10px]">Rename</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onDelete(view.id)}
                aria-label={`Delete ${view.name}`}
                className="flex h-6 w-6 items-center justify-center rounded-none border border-transparent text-[--text-muted] transition-colors hover:border-[--accent-red]/50 hover:text-[--accent-red]"
              >
                <Trash2 size={12} />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top" className="font-mono text-[10px]">Delete</TooltipContent>
          </Tooltip>
        </div>
      </div>
    </li>
  );
}

/**
 * SavedViewsControl — HUD bookmark control for camera + layers + playback views.
 *
 * A compact button on the right rail (beneath the reset-view control) opens a
 * popover to capture the current scene as a named view and to apply / rename /
 * delete previously saved views. Saved views persist across reloads via
 * {@link useSavedViewsStore}.
 *
 * Mount once in `HudShell` — it self-positions (fixed) and renders nothing else.
 */
export function SavedViewsControl() {
  const reducedMotion = useReducedMotion();
  const globeReady = useAppStore((s) => s.globeReady);

  const views = useSavedViewsStore((s) => s.views);
  const saveCurrent = useSavedViewsStore((s) => s.saveCurrent);
  const apply = useSavedViewsStore((s) => s.apply);
  const remove = useSavedViewsStore((s) => s.remove);
  const rename = useSavedViewsStore((s) => s.rename);

  const [open, setOpen] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);

  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    setEditingId(null);
  }, []);

  // Close on outside click + Escape (Escape during rename is handled by the row).
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      const target = e.target as Node;
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      close();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && !editingId) close();
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, editingId, close]);

  const handleSave = useCallback(() => {
    if (!globeReady) return;
    const fallback = `View ${useSavedViewsStore.getState().views.length + 1}`;
    const name = nameInput.trim() || fallback;
    saveCurrent(name);
    setNameInput('');
    toast(`Saved view "${name}"`, 'success');
  }, [globeReady, nameInput, saveCurrent]);

  const handleApply = useCallback(
    (id: string) => {
      const view = useSavedViewsStore.getState().views.find((v) => v.id === id);
      apply(id);
      if (view) toast(`Applied "${view.name}"`, 'info');
      close();
    },
    [apply, close],
  );

  const handleCommitRename = useCallback(
    (id: string, name: string) => {
      rename(id, name);
      setEditingId(null);
    },
    [rename],
  );

  const handleDelete = useCallback(
    (id: string) => {
      remove(id);
      setEditingId((cur) => (cur === id ? null : cur));
    },
    [remove],
  );

  const panelTransition = reducedMotion
    ? { duration: 0 }
    : { type: 'spring' as const, stiffness: 320, damping: 30 };

  return (
    <>
      {/* Trigger — right rail, beneath the reset-view button (top-[58px]) */}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-label="Saved views"
            aria-expanded={open}
            className={cn(
              'pointer-events-auto fixed right-4 top-[96px] z-40 flex h-8 w-8 items-center justify-center rounded border bg-[--bg-panel]/90 backdrop-blur-sm transition-colors',
              open
                ? 'border-[--accent-amber] text-[--accent-amber]'
                : 'border-[--border-subtle] text-[--text-muted] hover:border-[--accent-amber] hover:text-[--accent-amber]',
            )}
          >
            <Bookmark size={14} />
            {views.length > 0 && (
              <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[--accent-amber] px-0.5 font-mono text-[8px] font-bold text-[--bg-base]">
                {views.length}
              </span>
            )}
          </button>
        </TooltipTrigger>
        <TooltipContent side="left">Saved views</TooltipContent>
      </Tooltip>

      {/* Popover panel */}
      <AnimatePresence>
        {open && (
          <motion.div
            ref={panelRef}
            initial={{ opacity: 0, x: 12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 12 }}
            transition={panelTransition}
            className="hud-bracket panel-glass pointer-events-auto fixed right-4 top-[136px] z-50 flex w-[304px] flex-col rounded-lg"
            role="dialog"
            aria-label="Saved views"
          >
            {/* Header */}
            <div className="flex items-center justify-between gap-2 border-b border-[--border-subtle] px-3 py-2">
              <span className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-[0.2em] text-[--text-muted]">
                <Bookmark size={11} className="text-[--accent-amber]" />
                Saved Views
                <span className="text-[--text-muted]/50">{views.length}</span>
              </span>
              <button
                type="button"
                onClick={close}
                aria-label="Close saved views"
                className="flex h-6 w-6 items-center justify-center rounded-none text-[--text-muted] transition-colors hover:text-[--accent-amber]"
              >
                <X size={13} />
              </button>
            </div>

            {/* Save row */}
            <div className="flex items-center gap-1.5 border-b border-[--border-subtle] px-2.5 py-2">
              <input
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSave();
                }}
                placeholder={globeReady ? 'Name this view…' : 'Globe loading…'}
                disabled={!globeReady}
                aria-label="Name for the new saved view"
                className="min-w-0 flex-1 rounded-none border border-[--border-subtle] bg-[--bg-base]/40 px-2 py-1.5 font-mono text-[11px] text-[--text-primary] outline-none placeholder:text-[--text-muted]/50 focus:border-[--accent-amber] disabled:cursor-not-allowed disabled:opacity-50"
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={!globeReady}
                    aria-label="Save current view"
                    className="flex h-[30px] shrink-0 items-center gap-1 rounded-none border border-[--border-subtle] px-2 font-mono text-[10px] uppercase tracking-widest text-[--text-muted] transition-colors hover:border-[--accent-amber] hover:text-[--accent-amber] disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-[--border-subtle] disabled:hover:text-[--text-muted]"
                  >
                    <BookmarkPlus size={12} />
                    Save
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" className="font-mono text-[10px]">
                  Capture camera + layers + time
                </TooltipContent>
              </Tooltip>
            </div>

            {/* List */}
            {views.length === 0 ? (
              <div className="px-3 py-6 text-center font-mono text-[10px] leading-relaxed text-[--text-muted]/60">
                No saved views yet.
                <br />
                Capture the current camera, layers &amp; time.
              </div>
            ) : (
              <ul className="max-h-[40vh] overflow-y-auto">
                {views.map((view) => (
                  <SavedViewRow
                    key={view.id}
                    view={view}
                    isEditing={editingId === view.id}
                    onApply={handleApply}
                    onStartRename={(v) => setEditingId(v.id)}
                    onCommitRename={handleCommitRename}
                    onCancelRename={() => setEditingId(null)}
                    onDelete={handleDelete}
                  />
                ))}
              </ul>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
