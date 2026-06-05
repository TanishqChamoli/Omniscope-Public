import { usePlaybackStore } from '@/store/usePlaybackStore';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

/**
 * Labeled toggle switch: `LIVE ←[○━━━]→ PLAYBACK`
 *
 * A single sliding switch control flanked by mode labels. The active label is
 * emphasised with the corresponding accent colour (cyan = LIVE, amber = PLAYBACK).
 * Clicking either label directly sets that mode; clicking the switch track/thumb
 * toggles between the two.
 *
 * Reads/writes `mode`/`setMode` from `usePlaybackStore` — store API unchanged.
 */
export function PlaybackModeToggle() {
  const mode    = usePlaybackStore((s) => s.mode);
  const setMode = usePlaybackStore((s) => s.setMode);

  const isPlayback = mode === 'playback';

  return (
    <div
      className="flex items-center gap-3 rounded-md border border-[--border-subtle] bg-[--bg-base]/90 px-4 py-2 shadow-[0_0_24px_rgba(0,0,0,0.6)] backdrop-blur-md"
      role="group"
      aria-label="Data mode"
    >
      {/* LIVE label — left side, highlighted + pulsing dot when active */}
      <span
        onClick={() => setMode('live')}
        className={cn(
          'flex cursor-pointer select-none items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-[0.2em] transition-colors duration-200',
          !isPlayback
            ? 'text-[--accent-cyan]'
            : 'text-[--text-muted] hover:text-[--text-primary]',
        )}
        aria-hidden
      >
        <span
          className={cn(
            'inline-block h-1.5 w-1.5 rounded-full transition-all duration-300',
            !isPlayback
              ? 'bg-[--accent-cyan] animate-pulse-amber'
              : 'bg-[--text-muted]/30',
          )}
        />
        LIVE
      </span>

      {/* Toggle switch — track + sliding thumb */}
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            role="switch"
            aria-checked={isPlayback}
            aria-label="Toggle between live and playback mode"
            onClick={() => setMode(isPlayback ? 'live' : 'playback')}
            className={cn(
              'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full',
              'border-2 border-transparent',
              'transition-colors duration-300 ease-in-out',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[--bg-panel]',
              isPlayback
                ? 'bg-[--accent-amber]/80 focus-visible:ring-[--accent-amber]'
                : 'bg-[--accent-cyan]/50 focus-visible:ring-[--accent-cyan]',
            )}
          >
            <span
              className={cn(
                'pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-md ring-0',
                'transition-transform duration-300 ease-in-out',
                isPlayback ? 'translate-x-5' : 'translate-x-0.5',
              )}
            />
          </button>
        </TooltipTrigger>
        <TooltipContent>
          {isPlayback
            ? 'Playback — replay historical data with transport controls'
            : 'Live — real-time data feeds'}
        </TooltipContent>
      </Tooltip>

      {/* PLAYBACK label — right side, highlighted when active */}
      <span
        onClick={() => setMode('playback')}
        className={cn(
          'cursor-pointer select-none font-mono text-xs font-semibold uppercase tracking-[0.2em] transition-colors duration-200',
          isPlayback
            ? 'text-[--accent-amber]'
            : 'text-[--text-muted] hover:text-[--text-primary]',
        )}
        aria-hidden
      >
        PLAYBACK
      </span>
    </div>
  );
}
