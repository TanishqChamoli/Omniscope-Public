import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LayerControlShell, CollapsibleSection } from '../shared';

/**
 * Contract test for the shared expanded-controls card.
 *
 * Every layer's expanded controls are routed through LayerControlShell so they
 * read as one consistent framed card (the fix for "layers don't have borders").
 * This locks in that the shell always renders a bordered + filled + rounded box
 * and that caller layout classes are merged onto it rather than replacing the
 * frame. The actual border COLOR comes from the --border-subtle token in
 * globals.css (bumped to #374151 so the frame is visible against the panel).
 */
describe('LayerControlShell — shared bordered card for expanded layer controls', () => {
  it('wraps children in a bordered, filled, rounded card', () => {
    const html = renderToStaticMarkup(<LayerControlShell>body-content</LayerControlShell>);
    expect(html).toContain('body-content');
    // Border width + token-driven border color = the visible frame.
    expect(html).toContain('border');
    expect(html).toContain('border-[--border-subtle]');
    // Subtle fill so the card reads as distinct from the panel behind it.
    expect(html).toContain('bg-[--bg-base]/40');
    expect(html).toContain('rounded-md');
  });

  it('merges a caller className (e.g. flex layout) without dropping the frame', () => {
    const html = renderToStaticMarkup(
      <LayerControlShell className="flex flex-col gap-2">x</LayerControlShell>,
    );
    expect(html).toContain('flex');
    expect(html).toContain('flex-col');
    // Frame survives the merge.
    expect(html).toContain('border-[--border-subtle]');
    expect(html).toContain('bg-[--bg-base]/40');
  });
});

/**
 * Contract test for the collapsed-by-default behavior's key UX guarantee: a
 * collapsed section header must STILL surface its active-count badge, so a user
 * can see which domains have active layers without expanding everything. The
 * body (layer rows) is hidden while collapsed; the header chrome is not.
 */
describe('CollapsibleSection — active-count badge stays visible when collapsed', () => {
  it('renders the title + "N of M active" badge in the header while collapsed, body hidden', () => {
    const html = renderToStaticMarkup(
      <CollapsibleSection
        id="aviation"
        title="Aviation"
        totalLayers={4}
        activeLayers={2}
        collapsed
        onToggle={() => {}}
      >
        <span>body-layer-rows</span>
      </CollapsibleSection>,
    );
    // Header chrome (title + count badge) is always rendered, even collapsed.
    expect(html).toContain('Aviation');
    expect(html).toContain('2 of 4 active');
    expect(html).toContain('aria-expanded="false"');
    // Collapsed ⇒ the section body (layer rows) is not rendered.
    expect(html).not.toContain('body-layer-rows');
  });

  it('renders the body and badge when expanded', () => {
    const html = renderToStaticMarkup(
      <CollapsibleSection
        id="aviation"
        title="Aviation"
        totalLayers={4}
        activeLayers={0}
        collapsed={false}
        onToggle={() => {}}
      >
        <span>body-layer-rows</span>
      </CollapsibleSection>,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('0 of 4 active');
    expect(html).toContain('body-layer-rows');
  });
});
