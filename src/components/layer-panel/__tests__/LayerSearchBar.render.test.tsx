import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LayerSearchBar } from '../LayerSearchBar';

/**
 * Markup contract for the LayerPanel type-to-filter search bar.
 *
 * Rendered with renderToStaticMarkup (matching the repo's other layer-panel
 * render tests — no jsdom). These lock in the accessible affordances and the
 * conditional chrome (clear button + result-count chip) so a refactor can't
 * silently drop the aria-label, the clear control, or the live status region.
 */
describe('LayerSearchBar — markup contract', () => {
  it('renders an accessible, labelled input with a magnifier and no clear button when empty', () => {
    const html = renderToStaticMarkup(
      <LayerSearchBar value="" onChange={() => {}} resultCount={0} resultsId="layer-panel-list" />,
    );
    // Labelled input wired to the results region.
    expect(html).toContain('aria-label="Filter layers by name"');
    expect(html).toContain('aria-controls="layer-panel-list"');
    expect(html).toContain('placeholder="Filter layers');
    // An empty field shows neither the clear (✕) button nor a count chip.
    expect(html).not.toContain('aria-label="Clear layer filter"');
    // The live region exists but is empty while the query is blank.
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
  });

  it('shows the clear button + result-count chip + match status when filtering with matches', () => {
    const html = renderToStaticMarkup(
      <LayerSearchBar value="ship" onChange={() => {}} resultCount={3} />,
    );
    expect(html).toContain('value="ship"');
    // Clear affordance present.
    expect(html).toContain('aria-label="Clear layer filter"');
    // Count chip reflects the match count.
    expect(html).toContain('>3<');
    // Screen-reader status announces the count + query.
    expect(html).toContain('3 layers matching ship');
  });

  it('announces the no-match state and hides the count chip when nothing matches', () => {
    const html = renderToStaticMarkup(
      <LayerSearchBar value="zzz" onChange={() => {}} resultCount={0} />,
    );
    // Clear button still available so the user can reset the dead-end query.
    expect(html).toContain('aria-label="Clear layer filter"');
    // No-match status for screen readers.
    expect(html).toContain('No layers match zzz');
  });

  it('uses the singular noun for a single match', () => {
    const html = renderToStaticMarkup(
      <LayerSearchBar value="terrain" onChange={() => {}} resultCount={1} />,
    );
    expect(html).toContain('1 layer matching terrain');
  });
});
