// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { KeyboardShortcutsOverlayView } from '../KeyboardShortcutsOverlay';

/**
 * Headless render tests for the keyboard-shortcuts overlay view. Uses
 * react-dom/server renderToStaticMarkup so tests run in the Node environment
 * without jsdom — no effects, no window events, fully deterministic.
 *
 * The stateful wrapper (`KeyboardShortcutsOverlay`) only orchestrates open/close
 * via window events + Esc; correctness of the layout/markup lives in the view.
 */

function render(): string {
  return renderToStaticMarkup(<KeyboardShortcutsOverlayView onClose={() => {}} />);
}

describe('KeyboardShortcutsOverlayView — centering & sizing', () => {
  it('centers the panel on the full viewport via a fixed flex container', () => {
    const html = render();
    expect(html).toContain('fixed inset-0');
    expect(html).toContain('items-center');
    expect(html).toContain('justify-center');
  });

  it('uses a large max-width panel (max-w-3xl), not the old small max-w-md', () => {
    const html = render();
    expect(html).toContain('max-w-3xl');
    expect(html).not.toContain('max-w-md');
  });

  it('drops the old transform-based centering (left-1/2 / top-1/2)', () => {
    const html = render();
    expect(html).not.toContain('left-1/2');
    expect(html).not.toContain('top-1/2');
  });

  it('uses generous padding on the panel sections', () => {
    const html = render();
    // header / body / footer all use px-8
    expect(html).toContain('px-8');
  });
});

describe('KeyboardShortcutsOverlayView — Palantir styling', () => {
  it('reuses the glass panel + HUD bracket treatment', () => {
    const html = render();
    expect(html).toContain('panel-glass');
    expect(html).toContain('hud-bracket');
    expect(html).toContain('rounded-lg');
  });

  it('keeps a blurred dark scrim behind the panel', () => {
    const html = render();
    expect(html).toContain('backdrop-blur');
    expect(html).toContain('bg-black/60');
  });

  it('lays the shortcut groups out in two balanced columns', () => {
    const html = render();
    expect(html).toContain('columns-2'); // sm:columns-2
    expect(html).toContain('break-inside-avoid');
  });
});

describe('KeyboardShortcutsOverlayView — content', () => {
  it('renders every category heading', () => {
    const html = render();
    expect(html).toContain('Navigation');
    expect(html).toContain('Globe');
    expect(html).toContain('Playback');
  });

  it('renders the shortcut labels', () => {
    const html = render();
    expect(html).toContain('Open / close command palette');
    expect(html).toContain('Show keyboard shortcuts');
    expect(html).toContain('Reset camera to globe view');
    expect(html).toContain('Place area-scan center');
    expect(html).toContain('Play / pause');
  });
});

describe('KeyboardShortcutsOverlayView — close affordances', () => {
  it('marks the panel as a dialog', () => {
    const html = render();
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
  });

  it('exposes a labelled close button', () => {
    const html = render();
    expect(html).toContain('aria-label="Close shortcuts overlay"');
  });

  it('shows the "Press ? or Esc to close" footer hint', () => {
    const html = render();
    expect(html).toContain('to close');
  });
});
