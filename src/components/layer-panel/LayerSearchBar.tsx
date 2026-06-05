import { useCallback } from 'react';
import { Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface LayerSearchBarProps {
  /** Current query text (controlled by the LayerPanel). */
  value: string;
  /**
   * Called with the new query on every keystroke, and with `''` when the user
   * clears the field via the ✕ button or the Escape key.
   */
  onChange: (value: string) => void;
  /**
   * Number of layers matching the current query. Drives the inline result-count
   * chip and the screen-reader status line. Ignored while the query is blank.
   */
  resultCount: number;
  /** Optional id of the results region, wired via `aria-controls` for a11y. */
  resultsId?: string;
}

/**
 * The dark-themed type-to-filter search box pinned at the top of the LayerPanel.
 *
 * Renders a leading magnifier, a controlled text input, a result-count chip,
 * and a clear (✕) affordance. Keyboard + screen-reader support:
 *   - `Escape` clears a non-empty query (and is swallowed so it doesn't bubble
 *     to any ancestor Escape handler); on an already-empty field it bubbles.
 *   - the input carries an `aria-label` and `aria-controls` (when `resultsId`
 *     is supplied), and a visually-hidden `role="status"` line announces the
 *     live match count as the user types.
 *
 * Purely presentational/controlled — the LayerPanel owns the query state, the
 * collapse/auto-expand behaviour, and the matching (via `searchLayers`).
 */
export function LayerSearchBar({ value, onChange, resultCount, resultsId }: LayerSearchBarProps) {
  const hasQuery = value.length > 0;

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      // Escape clears a non-empty field; let an empty-field Escape bubble so it
      // can still close an enclosing panel/overlay if one is listening.
      if (e.key === 'Escape' && value.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        onChange('');
      }
    },
    [value, onChange],
  );

  return (
    <div className="border-b border-[--border-subtle] px-4 py-2">
      <div
        className={cn(
          'flex items-center gap-2 rounded border border-[--border-subtle] bg-[--bg-panel]/60 px-2.5 py-1.5 transition-colors',
          'focus-within:border-[--accent-amber]/60',
        )}
      >
        <Search size={12} aria-hidden="true" className="shrink-0 text-[--text-muted]/50" />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Filter layers…"
          aria-label="Filter layers by name"
          aria-controls={resultsId}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          className="flex-1 bg-transparent font-mono text-xs text-[--text-primary] placeholder:text-[--text-muted]/40 focus:outline-none"
        />
        {/* Result-count chip — only while filtering and there are matches. */}
        {hasQuery && resultCount > 0 && (
          <span
            className="shrink-0 rounded-sm bg-[--accent-amber]/10 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-[--accent-amber]"
            aria-hidden="true"
          >
            {resultCount}
          </span>
        )}
        {hasQuery && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Clear layer filter"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-sm text-[--text-muted]/60 transition-colors hover:text-[--accent-amber] focus-visible:outline-none focus-visible:text-[--accent-amber]"
          >
            <X size={12} />
          </button>
        )}
      </div>
      {/* Visually-hidden live region so screen-reader users hear the match count
          update as they type, without a visible layout shift. */}
      <span className="sr-only" role="status" aria-live="polite">
        {hasQuery
          ? resultCount === 0
            ? `No layers match ${value}`
            : `${resultCount} ${resultCount === 1 ? 'layer' : 'layers'} matching ${value}`
          : ''}
      </span>
    </div>
  );
}
