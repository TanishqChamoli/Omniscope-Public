// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { DataFreshnessChip } from '../DataFreshnessChip';

/**
 * Headless render tests for DataFreshnessChip's A2 (WCAG 1.4.1) fix: every
 * freshness state must carry a non-color status WORD (LIVE / STALE / OLD)
 * alongside its color dot, so the signal is legible to colorblind users.
 *
 * Rendered via react-dom/server (node env, no jsdom): the `useState(() =>
 * Date.now())` initializer runs at render time while the per-second interval
 * effect never fires, making the age→state mapping deterministic.
 */

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

function render(timestamp: number | null): string {
  return renderToStaticMarkup(<DataFreshnessChip timestamp={timestamp} />);
}

describe('DataFreshnessChip — non-color status word (A2 / WCAG 1.4.1)', () => {
  it('labels fresh data (< 30 s) as LIVE alongside the green dot', () => {
    const html = render(Date.now() - 5 * SECOND);
    expect(html).toContain('LIVE');
    expect(html).not.toContain('STALE');
    expect(html).not.toContain('OLD');
    // Green dot is still present — the word is *redundant* to, not a replacement
    // for, the color cue.
    expect(html).toContain('bg-[#34d399]');
  });

  it('labels 30 s – 2 min old data as STALE alongside the amber dot', () => {
    const html = render(Date.now() - MINUTE);
    expect(html).toContain('STALE');
    expect(html).not.toContain('LIVE');
    expect(html).toContain('bg-[--accent-amber]');
  });

  it('labels data ≥ 2 min old as OLD alongside the red dot', () => {
    const html = render(Date.now() - 5 * MINUTE);
    expect(html).toContain('OLD');
    expect(html).not.toContain('LIVE');
    expect(html).not.toContain('STALE');
    expect(html).toContain('bg-[--accent-red]');
  });

  it('still shows the relative age text next to the status word', () => {
    const html = render(Date.now() - MINUTE);
    expect(html).toContain('1m ago');
  });

  it('renders a neutral placeholder (no status word) when timestamp is null', () => {
    const html = render(null);
    expect(html).toContain('—');
    expect(html).not.toContain('LIVE');
    expect(html).not.toContain('STALE');
    expect(html).not.toContain('OLD');
  });
});
