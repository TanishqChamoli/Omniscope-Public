import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AirspaceStatusView, type AirspaceStatusViewProps } from '../AirspaceControls';

/**
 * The Restricted Airspace status line must ALWAYS surface the global dataset
 * total once loaded — even when the view is zoomed out (nothing drawn) or no
 * airspace falls in the current viewport — so the user always knows data
 * exists. These render the pure prop-driven view under SSR (the repo's idiom,
 * since Zustand uses getInitialState() defaults under renderToStaticMarkup and
 * the store-coupled wrapper can't be driven via setState there).
 */

/** Match the component's own locale formatting so assertions are ICU-agnostic. */
const fmt = (n: number) => n.toLocaleString();

const base: AirspaceStatusViewProps = {
  loadingState: 'loaded',
  total: 1234,
  visibleCount: 0,
  zoomedOut: false,
  lastError: null,
  fetchedAt: 1_700_000_000_000,
};

function render(props: Partial<AirspaceStatusViewProps> = {}): string {
  return renderToStaticMarkup(<AirspaceStatusView {...base} {...props} />);
}

describe('AirspaceStatusView — total always surfaced once loaded', () => {
  it('shows the total when ZOOMED OUT (nothing drawn) with the zoom-in hint', () => {
    const html = render({ zoomedOut: true, visibleCount: 0 });
    expect(html).toContain('0 in view');
    expect(html).toContain(`${fmt(1234)} total`);
    expect(html).toContain('zoom in to see');
  });

  it('shows the total when zoomed in but NO airspace falls in the view', () => {
    const html = render({ zoomedOut: false, visibleCount: 0 });
    expect(html).toContain('0 in view');
    expect(html).toContain(`${fmt(1234)} total`);
    // Not the zoomed-out branch — no "zoom in to see" hint here.
    expect(html).not.toContain('zoom in to see');
  });

  it('shows BOTH the in-view count and the total when geometry is drawn', () => {
    const html = render({ zoomedOut: false, visibleCount: 56 });
    expect(html).toContain(`${fmt(56)} in view`);
    expect(html).toContain(`${fmt(1234)} total`);
    expect(html).toContain('cached 24 h');
    // Category legend still rendered in the populated state.
    expect(html).toContain('prohibited');
    expect(html).toContain('restricted');
    expect(html).toContain('danger');
  });

  it('formats large totals with locale grouping (matches component)', () => {
    const html = render({ total: 12_345, zoomedOut: true });
    expect(html).toContain(`${fmt(12_345)} total`);
  });

  it('shows an empty-list hint (no total) when the dataset is empty', () => {
    const html = render({ total: 0, fetchedAt: null });
    expect(html).toContain('No airspaces');
    expect(html).toContain('(no API key)');
  });

  it('distinguishes an empty list WITH a successful fetch (no API-key note)', () => {
    const html = render({ total: 0, fetchedAt: 1_700_000_000_000 });
    expect(html).toContain('No airspaces');
    expect(html).not.toContain('(no API key)');
  });

  it('surfaces a loading state', () => {
    expect(render({ loadingState: 'loading' })).toContain('Loading airspaces');
  });

  it('surfaces an error state', () => {
    expect(render({ lastError: 'boom' })).toContain('Error loading airspaces');
  });

  it('renders nothing before the first load resolves', () => {
    expect(render({ loadingState: 'idle' })).toBe('');
  });
});
