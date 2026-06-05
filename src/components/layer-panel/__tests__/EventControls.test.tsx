import { describe, it, expect, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { EventControls, EventControlsBody } from '../EventControls';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useEventsStore } from '@/store/useEventsStore';

/**
 * These tests verify the SIMPLIFIED Events card: there is no collapse chevron,
 * and the sub-controls (opacity slider + ACLED/GDACS/GDELT source toggles)
 * render ONLY when the Events layer is ENABLED. When Events is off they are
 * hidden entirely — no dimmed always-on state, no separate collapse toggle.
 *
 * Rendering note (Zustand + SSR): under `renderToStaticMarkup` Zustand uses its
 * *server snapshot* = `getInitialState()` (the store DEFAULTS), so `setState`
 * does NOT change what a component reading the store sees. The default is
 * `eventsEnabled: false`, so the FULL `EventControls` always renders in the
 * disabled (sub-controls hidden) state here. To exercise BOTH gate branches
 * deterministically, we render the presentational `EventControlsBody` directly
 * and drive the gate via its `eventsEnabled` PROP — which SSR always respects.
 * The source sub-toggles read their checked state from the store defaults
 * (acled/gdacs/gdelt = true), which is irrelevant to the label assertions below.
 */

/** Every sub-control that must appear iff the Events layer is enabled. */
const SUB_CONTROL_LABELS = ['Opacity', 'Sources', 'Conflict (ACLED)', 'Disasters (GDACS)', 'News (GDELT)', 'Piracy (ASAM)', 'Conflict News (Liveuamap)'];

/** Render just the gated body with an explicit enabled flag (no store dependency on the gate). */
function renderBody(eventsEnabled: boolean): string {
  return renderToStaticMarkup(<EventControlsBody eventsEnabled={eventsEnabled} />);
}

/** Render the full card (header + body) — body gates on the store's eventsEnabled. */
function renderFull(): string {
  return renderToStaticMarkup(
    <TooltipProvider>
      <EventControls />
    </TooltipProvider>,
  );
}

describe('EventControls — enabled-gated sub-controls', () => {
  beforeEach(() => {
    // Reset to known defaults. (SSR uses getInitialState() regardless, but this
    // keeps the store deterministic and documents the intended scenario.)
    useEventsStore.setState({
      eventsEnabled: false,
      acledEnabled: true,
      gdacsEnabled: true,
      gdeltEnabled: true,
      asamEnabled: true,
      liveuamapEnabled: true,
      opacity: 1,
      acledEvents: [],
      gdacsEvents: [],
      gdeltEvents: [],
      asamEvents: [],
      liveuamapEvents: [],
      lastAcledFetchAt: null,
      lastGdacsFetchAt: null,
      lastGdeltFetchAt: null,
      isLoading: false,
      acledError: null,
      gdacsError: null,
      gdeltError: null,
    });
  });

  it('always renders the header (label + master toggle) with NO collapse chevron', () => {
    const html = renderFull();
    expect(html).toContain('Events');
    expect(html).toContain('aria-label="Toggle Events layer"');
    // The old collapse chevron + its collapsible body must be gone entirely.
    expect(html).not.toContain('events-controls-body');
    expect(html).not.toContain('Collapse Events settings');
    expect(html).not.toContain('Expand Events settings');
  });

  it('renders ALL sub-controls when Events is ENABLED', () => {
    const html = renderBody(true);
    for (const label of SUB_CONTROL_LABELS) {
      expect(html, `"${label}" should render when Events is enabled`).toContain(label);
    }
    // Interactive controls are present and operable.
    expect(html).toContain('aria-label="Events opacity"');
    expect(html).toContain('aria-label="Toggle ACLED conflict events"');
    expect(html).toContain('aria-label="Toggle GDACS disaster events"');
    expect(html).toContain('aria-label="Toggle GDELT news events"');
    expect(html).toContain('aria-label="Toggle ASAM piracy events"');
    expect(html).toContain('aria-label="Toggle Liveuamap conflict news events"');
  });

  it('renders NONE of the sub-controls when Events is DISABLED (hidden, not dimmed)', () => {
    const html = renderBody(false);
    // The body returns null → nothing at all is emitted (no dimmed wrapper).
    expect(html).toBe('');
    for (const label of SUB_CONTROL_LABELS) {
      expect(html, `"${label}" must be hidden when Events is disabled`).not.toContain(label);
    }
  });

  it('the full card hides sub-controls under the default (disabled) store state', () => {
    // Full component + default store (eventsEnabled=false under SSR) → body gated off.
    const html = renderFull();
    for (const label of SUB_CONTROL_LABELS) {
      expect(html, `"${label}" must be hidden while Events is off`).not.toContain(label);
    }
    // No source sub-toggle controls leak into the header-only render.
    expect(html).not.toContain('aria-label="Events opacity"');
    expect(html).not.toContain('aria-label="Toggle ACLED conflict events"');
  });
});
