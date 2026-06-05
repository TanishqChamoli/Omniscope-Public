import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { TfrStatusView, type TfrStatusViewProps } from '../TfrControls';

/**
 * The Active TFRs status line must ALWAYS lead with the total active count —
 * even when some or all TFRs carry null geometry and so paint nothing (a
 * legitimate, common case: counted but not drawn) — so the user always knows
 * how many are active. Rendered as the pure prop-driven view under SSR (the
 * repo's idiom; the store-coupled wrapper can't be driven via setState under
 * renderToStaticMarkup, which reads Zustand's getInitialState() defaults).
 */

const fmt = (n: number) => n.toLocaleString();

const base: TfrStatusViewProps = {
  total: 47,
  drawn: 31,
  lastError: null,
  isPlayback: false,
};

function render(props: Partial<TfrStatusViewProps> = {}): string {
  return renderToStaticMarkup(<TfrStatusView {...base} {...props} />);
}

describe('TfrStatusView — total active count always surfaced', () => {
  it('leads with the active total and shows the on-map count', () => {
    const html = render({ total: 47, drawn: 31 });
    expect(html).toContain(`${fmt(47)} active`);
    expect(html).toContain(`${fmt(31)} on map`);
  });

  it('STILL shows the active total when NONE are drawn (all null geometry)', () => {
    const html = render({ total: 47, drawn: 0 });
    expect(html).toContain(`${fmt(47)} active`);
    expect(html).toContain(`${fmt(0)} on map`);
  });

  it('shows the active total when ALL are drawn', () => {
    const html = render({ total: 12, drawn: 12 });
    expect(html).toContain(`${fmt(12)} active`);
    expect(html).toContain(`${fmt(12)} on map`);
  });

  it('renders the playback badge in playback mode', () => {
    const html = render({ isPlayback: true });
    expect(html.toLowerCase()).toContain('playback');
    expect(html).toContain(`${fmt(47)} active`);
  });

  it('shows the live empty-state when no TFRs are active', () => {
    const html = render({ total: 0, drawn: 0, isPlayback: false });
    expect(html).toContain('No active TFRs');
  });

  it('shows the playback empty-state when none are active at the scrubbed time', () => {
    const html = render({ total: 0, drawn: 0, isPlayback: true });
    expect(html).toContain('No TFRs active at this time');
  });

  it('surfaces an error state', () => {
    expect(render({ lastError: 'boom' })).toContain('Error loading TFRs');
  });
});
