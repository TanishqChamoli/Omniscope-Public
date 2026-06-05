import { useState } from 'react';
import { Check, Share2 } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { buildShareUrl, copyToClipboard } from '@/lib/urlState';
import { toast } from '@/store/useToastStore';

/**
 * "Copy link" affordance for the HUD top bar.
 *
 * Builds a shareable URL capturing the current view + active layers + key
 * settings and copies it to the clipboard, with a toast + brief check-mark
 * confirmation. Mount inside `HudShell`'s top-bar right section.
 */
export function ShareButton() {
  const [copied, setCopied] = useState(false);

  async function handleClick() {
    const url = buildShareUrl();
    const ok = await copyToClipboard(url);
    if (ok) {
      toast('Link copied — opens this exact view', 'success');
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } else {
      toast('Could not copy link to clipboard', 'error');
    }
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={handleClick}
          aria-label="Copy shareable link"
          className="flex h-9 w-9 items-center justify-center rounded text-[--text-muted] transition-colors hover:bg-[--border-subtle] hover:text-[--accent-amber] focus-visible:outline-none"
        >
          {copied ? (
            <Check size={16} className="text-[--accent-cyan]" />
          ) : (
            <Share2 size={16} />
          )}
        </button>
      </TooltipTrigger>
      <TooltipContent>Copy shareable link</TooltipContent>
    </Tooltip>
  );
}
