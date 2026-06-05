import { useState, useEffect } from 'react';

/** Format an age in milliseconds as a human-readable string. */
function formatAge(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

/** Map staleness to Tailwind color classes plus a non-color status word. */
function getColors(ms: number): { dot: string; text: string; label: string } {
  const s = ms / 1000;
  if (s < 30)  return { dot: 'bg-[#34d399]', text: 'text-[#34d399]', label: 'LIVE' }; // fresh
  if (s < 120) return { dot: 'bg-[--accent-amber]', text: 'text-[--accent-amber]', label: 'STALE' }; // stale
  return { dot: 'bg-[--accent-red]', text: 'text-[--accent-red]', label: 'OLD' }; // very stale
}

interface DataFreshnessChipProps {
  /**
   * Unix millisecond timestamp of the most recent data update.
   * Pass `null` to render a neutral "—" placeholder (e.g. layer not yet loaded).
   */
  timestamp: number | null;
  className?: string;
}

/**
 * Self-contained freshness indicator. Ticks once per second.
 *
 * Each state pairs a color dot with a non-color status word (WCAG 1.4.1) so
 * the signal is legible to colorblind users:
 * - 🟢 green / "LIVE"  — updated < 30 s ago
 * - 🟡 amber / "STALE" — updated 30 s – 2 min ago
 * - 🔴 red   / "OLD"   — updated ≥ 2 min ago (stale / polling failure likely)
 *
 * @example
 * <DataFreshnessChip timestamp={lastFetchAt} />
 */
export function DataFreshnessChip({
  timestamp,
  className = '',
}: DataFreshnessChipProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  if (timestamp == null) {
    return (
      <span
        aria-label="Data freshness: no data yet"
        className={`inline-flex items-center gap-1 font-mono text-[10px] text-[--text-muted] ${className}`}
      >
        <span className="h-1.5 w-1.5 rounded-full bg-[--text-muted]/30" />
        —
      </span>
    );
  }

  const ageMs = Math.max(0, now - timestamp);
  const { dot, text, label } = getColors(ageMs);

  return (
    <span
      className={`inline-flex items-center gap-1 font-mono text-[10px] ${text} ${className}`}
      aria-label={`Data freshness: ${label}, updated ${formatAge(ageMs)} (${new Date(timestamp).toLocaleTimeString()})`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${dot}`} />
      <span className="font-semibold tracking-wide">{label}</span>
      <span className="opacity-60" aria-hidden="true">·</span>
      {formatAge(ageMs)}
    </span>
  );
}
