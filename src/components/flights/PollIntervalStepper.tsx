import { useCallback, useEffect, useRef, useState } from 'react';
import { Minus, Plus } from 'lucide-react';

const MIN_MS = 1_000;
const MAX_MS = 300_000;
const DEFAULT_MS = 15_000;

/**
 * Format milliseconds into a human-readable interval string.
 * Examples: "5s", "15s", "1m 30s", "5m"
 */
function formatInterval(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  if (sec === 0) return `${min}m`;
  return `${min}m ${sec}s`;
}

/**
 * Compute the smart step size based on current value:
 * - Below 10s: step 1s
 * - 10s–60s: step 5s
 * - Above 60s: step 30s
 */
function stepSize(ms: number): number {
  if (ms < 10_000) return 1_000;
  if (ms <= 60_000) return 5_000;
  return 30_000;
}

function stepUp(ms: number): number {
  const step = stepSize(ms);
  return Math.min(MAX_MS, ms + step);
}

function stepDown(ms: number): number {
  const step = stepSize(ms - 1);
  return Math.max(MIN_MS, ms - step);
}

export interface PollIntervalStepperProps {
  value: number;
  onChange: (ms: number) => void;
}

/**
 * Plus/minus stepper for controlling polling interval.
 * Center display is clickable for direct input.
 */
export function PollIntervalStepper({ value, onChange }: PollIntervalStepperProps) {
  const [editing, setEditing] = useState(false);
  const [inputValue, setInputValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const isDefault = value === DEFAULT_MS;
  const atMin = value <= MIN_MS;
  const atMax = value >= MAX_MS;

  const handleIncrement = useCallback(() => {
    if (!atMax) onChange(stepUp(value));
  }, [value, atMax, onChange]);

  const handleDecrement = useCallback(() => {
    if (!atMin) onChange(stepDown(value));
  }, [value, atMin, onChange]);

  const handleStartEdit = useCallback(() => {
    setInputValue(String(Math.round(value / 1000)));
    setEditing(true);
  }, [value]);

  const commitEdit = useCallback(() => {
    setEditing(false);
    const raw = inputValue.replace(/[^0-9]/g, '');
    const sec = parseInt(raw, 10);
    if (!Number.isNaN(sec) && sec > 0) {
      onChange(Math.max(MIN_MS, Math.min(MAX_MS, sec * 1000)));
    }
  }, [inputValue, onChange]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        commitEdit();
      } else if (e.key === 'Escape') {
        setEditing(false);
      }
    },
    [commitEdit]
  );

  const handleContainerKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (editing) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
        e.preventDefault();
        handleIncrement();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
        e.preventDefault();
        handleDecrement();
      }
    },
    [editing, handleIncrement, handleDecrement]
  );

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  return (
    <div
      className="inline-flex items-center gap-0"
      tabIndex={0}
      onKeyDown={handleContainerKeyDown}
      role="group"
      aria-label="Polling interval"
    >
      {/* Decrement button */}
      <button
        type="button"
        onClick={handleDecrement}
        disabled={atMin}
        className="flex h-7 w-7 items-center justify-center rounded-l border border-[--border-subtle] bg-[--bg-panel] text-[--text-muted] transition-colors hover:border-[--accent-amber]/60 hover:text-[--accent-amber] disabled:opacity-30 disabled:pointer-events-none"
        aria-label="Decrease interval"
      >
        <Minus size={12} />
      </button>

      {/* Center display / input */}
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onBlur={commitEdit}
          onKeyDown={handleKeyDown}
          className="h-7 w-[60px] border-y border-[--border-subtle] bg-[--bg-panel] text-center font-mono text-xs text-[--text-primary] outline-none focus:border-[--accent-amber]"
          aria-label="Type interval in seconds"
        />
      ) : (
        <button
          type="button"
          onClick={handleStartEdit}
          className={`flex h-7 w-[60px] items-center justify-center border-y border-[--border-subtle] bg-[--bg-panel] font-mono text-xs transition-colors hover:border-[--accent-amber]/60 ${
            isDefault ? 'text-[--text-muted]' : 'text-[--accent-amber]'
          }`}
          title="Click to type a custom value"
          aria-label={`Polling every ${formatInterval(value)}. Click to edit.`}
        >
          {formatInterval(value)}
        </button>
      )}

      {/* Increment button */}
      <button
        type="button"
        onClick={handleIncrement}
        disabled={atMax}
        className="flex h-7 w-7 items-center justify-center rounded-r border border-[--border-subtle] bg-[--bg-panel] text-[--text-muted] transition-colors hover:border-[--accent-amber]/60 hover:text-[--accent-amber] disabled:opacity-30 disabled:pointer-events-none"
        aria-label="Increase interval"
      >
        <Plus size={12} />
      </button>
    </div>
  );
}
