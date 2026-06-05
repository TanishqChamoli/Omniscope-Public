import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { CategoryChips, type CategoryChip } from '../CategoryChips';

/**
 * SSR render assertions for the shared CategoryChips sub-control. Uses
 * renderToStaticMarkup (the repo idiom — no jsdom) to verify the controlled,
 * presentation-only chip row: a labelled button per category, the per-chip
 * `aria-pressed` state derived from the enabled set, the group `aria-label`,
 * and the optional legend colour dot.
 */

type Cat = 'alpha' | 'beta' | 'gamma';

const CATS: ReadonlyArray<CategoryChip<Cat>> = [
  { key: 'alpha', label: 'Alpha', color: '#ef4444' },
  { key: 'beta', label: 'Beta', color: '#38bdf8' },
  { key: 'gamma', label: 'Gamma' }, // no color → no legend dot
];

function render(enabled: Cat[], ariaLabel?: string): string {
  return renderToStaticMarkup(
    <CategoryChips
      categories={CATS}
      enabled={new Set<Cat>(enabled)}
      onToggle={() => {}}
      ariaLabel={ariaLabel}
    />,
  );
}

describe('CategoryChips', () => {
  it('renders a labelled button for every category', () => {
    const html = render(['alpha']);
    expect(html).toContain('Alpha');
    expect(html).toContain('Beta');
    expect(html).toContain('Gamma');
    expect(html.match(/<button/g) ?? []).toHaveLength(3);
  });

  it('reflects the enabled set via aria-pressed (on=true, off=false)', () => {
    const html = render(['alpha', 'gamma']);
    expect(html.match(/aria-pressed="true"/g) ?? []).toHaveLength(2);
    expect(html.match(/aria-pressed="false"/g) ?? []).toHaveLength(1);
  });

  it('marks every chip off when the enabled set is empty', () => {
    const html = render([]);
    expect(html.match(/aria-pressed="false"/g) ?? []).toHaveLength(3);
    expect(html).not.toContain('aria-pressed="true"');
  });

  it('uses a per-chip aria-label that flips with state (Hide when on, Show when off)', () => {
    const html = render(['alpha']);
    expect(html).toContain('aria-label="Hide Alpha"');
    expect(html).toContain('aria-label="Show Beta"');
  });

  it('renders a role="group" with the provided aria-label', () => {
    const html = render(['alpha'], 'Test filters');
    expect(html).toContain('role="group"');
    expect(html).toContain('aria-label="Test filters"');
  });

  it('defaults the group aria-label when none is supplied', () => {
    expect(render(['alpha'])).toContain('aria-label="Category filters"');
  });

  it('renders a legend colour dot only for chips that define a color', () => {
    // alpha + beta have colors (2 dots); gamma has none. The dot is the only
    // aria-hidden node in the component.
    const html = render(['alpha']);
    expect(html.match(/aria-hidden="true"/g) ?? []).toHaveLength(2);
  });

  it('tints an active coloured chip with its color via inline style', () => {
    const html = render(['alpha']);
    expect(html).toContain('#ef4444');
  });
});
