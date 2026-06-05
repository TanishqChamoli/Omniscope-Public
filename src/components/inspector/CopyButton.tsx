/**
 * CopyButton — a tiny, reusable "copy to clipboard" icon button.
 *
 * Designed to sit inline beside an entity's primary identifier in an inspector
 * header (callsign, vessel name, satellite name, …), so users can grab the value
 * and paste it back into the Cmd+K command palette or anywhere else. Renders a
 * compact {@link Copy} icon button that, on click, writes `value` to the
 * clipboard via `navigator.clipboard.writeText`, then briefly swaps to a
 * {@link Check} icon plus a "Copied" confirmation for ~1.5s before reverting.
 *
 * Accessibility: it is a real `<button type="button">` with a stable
 * `aria-label` ("Copy {label}"), is fully keyboard operable, and announces the
 * success state through a `role="status"` live region. Placed inside an
 * {@link InspectorHeader} (the drag handle), it never initiates a panel drag —
 * the shell excludes `button` elements from the drag gesture.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface CopyButtonProps {
  /** The exact string written to the clipboard when the button is pressed. */
  value: string;
  /**
   * Noun describing what is being copied, used to build the accessible label
   * and tooltip (e.g. `"callsign"` → `aria-label="Copy callsign"`).
   * Defaults to `"value"`.
   */
  label?: string;
  /** Extra className merged onto the button (use sparingly). */
  className?: string;
}

/** How long the "Copied" confirmation stays visible after a successful copy. */
const COPIED_FEEDBACK_MS = 1_500;

/**
 * Small icon button that copies {@link CopyButtonProps.value} to the clipboard
 * and shows transient "Copied" feedback.
 *
 * @example
 * <CopyButton value={ship.name} label="vessel name" />
 */
export function CopyButton({ value, label, className }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Avoid a state update after unmount if the panel closes mid-feedback.
  useEffect(
    () => () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    },
    [],
  );

  const what = label ?? 'value';

  const handleCopy = useCallback(() => {
    if (!value) return;
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        setCopied(true);
        if (timeoutRef.current) clearTimeout(timeoutRef.current);
        timeoutRef.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
      })
      .catch(() => {
        // Clipboard unavailable (insecure context / permission denied) — no-op.
      });
  }, [value]);

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={`Copy ${what}`}
      title={`Copy ${what}`}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-sm px-1 py-0.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[--text-muted] transition-colors hover:bg-white/5 hover:text-[--text-primary] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[--accent-cyan]/60',
        copied && 'text-[--accent-green] hover:text-[--accent-green]',
        className,
      )}
    >
      {copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
      {copied && <span role="status">Copied</span>}
    </button>
  );
}
