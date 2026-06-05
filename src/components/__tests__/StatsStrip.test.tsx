// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Plane, Ship } from 'lucide-react';
import { StatChip } from '../StatsStrip';

/**
 * Headless render tests for StatsStrip's A2 (WCAG 1.4.1) fix, exercised through
 * the pure `StatChip` view (the store-connected `StatsStrip` wrapper only feeds
 * these props — and zustand v5's SSR snapshot can't be driven via setState, so
 * the view is the correct unit, matching the codebase's existing convention of
 * testing exported view components).
 *
 * Each chip is distinguished visually by an `aria-hidden` Lucide icon + accent
 * COLOR; the fix adds an `sr-only` text label so the chip carries a non-color,
 * screen-reader-legible name.
 */

describe('StatChip — accessible label (A2 / WCAG 1.4.1)', () => {
  it('exposes an sr-only entity name so the chip is not icon/color-only', () => {
    const html = renderToStaticMarkup(
      <StatChip icon={Plane} label="Flights" visible={2} total={2} colorClass="text-[--accent-amber]" />,
    );
    expect(html).toContain('sr-only');
    expect(html).toContain('Flights:');
    expect(html).toContain('2');
    // The color cue is retained — the label is redundant to, not a replacement
    // for, color.
    expect(html).toContain('text-[--accent-amber]');
    // The icon stays hidden from the a11y tree; the label carries the meaning.
    expect(html).toContain('aria-hidden="true"');
  });

  it('uses the provided entity name (ships → "Ships:")', () => {
    const html = renderToStaticMarkup(
      <StatChip icon={Ship} label="Ships" visible={3} total={3} colorClass="text-[--accent-cyan]" />,
    );
    expect(html).toContain('Ships:');
    expect(html).not.toContain('Flights:');
  });

  it('shows the muted total only when the visible count is filtered down', () => {
    const filtered = renderToStaticMarkup(
      <StatChip icon={Plane} label="Flights" visible={2} total={7} colorClass="text-[--accent-amber]" />,
    );
    expect(filtered).toContain('/ 7');

    const unfiltered = renderToStaticMarkup(
      <StatChip icon={Plane} label="Flights" visible={7} total={7} colorClass="text-[--accent-amber]" />,
    );
    expect(unfiltered).not.toContain('/ 7');
  });
});
