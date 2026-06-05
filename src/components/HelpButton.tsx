import { HelpCircle } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * Persistent `?` button rendered in the HUD top bar.
 *
 * Dispatches `omniscope:toggleShortcuts` so the keyboard-shortcuts overlay is
 * always reachable by mouse — not just via the `?` key.
 *
 * Mount inside `HudShell`'s top-bar right section.
 */
export function HelpButton() {
  function handleClick() {
    window.dispatchEvent(new Event('omniscope:toggleShortcuts'));
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={handleClick}
          aria-label="Keyboard shortcuts"
          className="flex h-9 w-9 items-center justify-center rounded text-[--text-muted] transition-colors hover:bg-[--border-subtle] hover:text-[--accent-amber] focus-visible:outline-none"
        >
          <HelpCircle size={16} />
        </button>
      </TooltipTrigger>
      <TooltipContent>Keyboard shortcuts (?)</TooltipContent>
    </Tooltip>
  );
}
