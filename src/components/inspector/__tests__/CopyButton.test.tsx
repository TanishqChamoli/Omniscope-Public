// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CopyButton } from '../CopyButton';

/**
 * Headless render tests for CopyButton. Uses react-dom/server
 * renderToStaticMarkup so they run in the Node environment without jsdom —
 * deterministic, no clipboard, no effects.
 *
 * These assert the idle (un-clicked) render contract: an accessible button with
 * a stable, label-derived aria-label, the Copy icon present, and no "Copied"
 * confirmation leaking before a click. The runtime click → clipboard → "Copied"
 * behaviour is plain React state and is exercised by the production build.
 */

describe('CopyButton — static render', () => {
  it('renders an accessible button with a label-derived aria-label', () => {
    const html = renderToStaticMarkup(<CopyButton value="QTR651" label="callsign" />);
    expect(html).toContain('<button');
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-label="Copy callsign"');
    // The Copy icon (an SVG) renders in the idle state.
    expect(html).toContain('<svg');
  });

  it('defaults the aria-label noun to "value" when no label is given', () => {
    const html = renderToStaticMarkup(<CopyButton value="123456789" />);
    expect(html).toContain('aria-label="Copy value"');
  });

  it('does not surface the copied "Copied" confirmation before any click', () => {
    const html = renderToStaticMarkup(<CopyButton value="QTR651" label="callsign" />);
    expect(html).not.toContain('Copied');
  });

  it('never renders the raw value as visible button text (idle state)', () => {
    // The value is written to the clipboard on click only — never shown inline.
    const html = renderToStaticMarkup(<CopyButton value="SECRET-IDENT-9000" label="callsign" />);
    expect(html).not.toContain('SECRET-IDENT-9000');
  });
});
