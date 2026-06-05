import { afterEach, describe, it, expect, vi } from 'vitest';
import {
  formatSectionCount,
  toggleCollapsed,
  initialCollapsedState,
  loadCollapsedState,
  saveCollapsedState,
  COLLAPSED_KEY,
} from '../shared';
import { LAYER_SECTIONS } from '../layer-defs';

describe('formatSectionCount', () => {
  it('puts active count first, matching top-level "X of Y active" phrasing', () => {
    expect(formatSectionCount(2, 4)).toBe('2 of 4 active');
  });

  it('handles zero active layers', () => {
    expect(formatSectionCount(0, 2)).toBe('0 of 2 active');
  });

  it('handles all layers active', () => {
    expect(formatSectionCount(3, 3)).toBe('3 of 3 active');
  });

  it('handles single layer active', () => {
    expect(formatSectionCount(1, 3)).toBe('1 of 3 active');
  });
});

// ─── toggleCollapsed (pure collapse reducer) ──────────────────────────────────
//
// This is the single source of truth for flipping a region's collapsed flag. It
// backs both the top-level sections and the Events layer card (key 'events'),
// which is what makes Events collapse "exactly like every other section".

describe('toggleCollapsed', () => {
  it('collapses an unset region on first toggle (treated as expanded)', () => {
    expect(toggleCollapsed({}, 'data')).toEqual({ data: true });
  });

  it('expands a collapsed region on the next toggle', () => {
    expect(toggleCollapsed({ data: true }, 'data')).toEqual({ data: false });
  });

  it('toggles the Events card exactly like any section key', () => {
    const collapsed = toggleCollapsed({}, 'events');
    expect(collapsed).toEqual({ events: true });
    expect(toggleCollapsed(collapsed, 'events')).toEqual({ events: false });
  });

  it('only affects the targeted id — other regions are untouched (no auto-reopen)', () => {
    const prev = { data: true, terrain: false, events: true };
    expect(toggleCollapsed(prev, 'events')).toEqual({
      data: true,
      terrain: false,
      events: false,
    });
  });

  it('is pure — does not mutate the input map', () => {
    const prev = { events: false };
    const next = toggleCollapsed(prev, 'events');
    expect(prev).toEqual({ events: false });
    expect(next).not.toBe(prev);
  });
});

// ─── loadCollapsedState / saveCollapsedState (persistence) ─────────────────────

describe('collapsed-state persistence', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function installLocalStorageMock(seed?: Record<string, string>) {
    const store = new Map<string, string>(Object.entries(seed ?? {}));
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    });
    return store;
  }

  it('returns an empty map when nothing is persisted', () => {
    installLocalStorageMock();
    expect(loadCollapsedState()).toEqual({});
  });

  it('returns an empty map (not a throw) when the stored value is malformed', () => {
    installLocalStorageMock({ [COLLAPSED_KEY]: 'not-json{' });
    expect(loadCollapsedState()).toEqual({});
  });

  it('round-trips a collapsed map through save → load (survives reload)', () => {
    installLocalStorageMock();
    saveCollapsedState({ data: true, events: true });
    expect(loadCollapsedState()).toEqual({ data: true, events: true });
  });

  it('persists the Events collapse so it is restored on the next load', () => {
    const store = installLocalStorageMock();
    // Simulate a user collapsing the Events card, then the app reloading.
    const afterToggle = toggleCollapsed(loadCollapsedState(), 'events');
    saveCollapsedState(afterToggle);
    expect(store.get(COLLAPSED_KEY)).toBe(JSON.stringify({ events: true }));
    expect(loadCollapsedState()).toEqual({ events: true });
  });
});

// ─── initialCollapsedState (first-load default = collapsed) ───────────────────
//
// Regression guard for "the panel opens with every section expanded". A
// first-time user (no persisted prefs) MUST see every section collapsed; once
// they toggle a section, that explicit choice is layered on top and survives
// reloads. Persistence wins over the default.

describe('initialCollapsedState', () => {
  it('defaults every provided section to collapsed on first load (no persisted prefs)', () => {
    expect(initialCollapsedState(['basemap', 'aviation', 'space'], {})).toEqual({
      basemap: true,
      aviation: true,
      space: true,
    });
  });

  it('collapses ALL real LAYER_SECTIONS by default (clean panel on first open)', () => {
    const state = initialCollapsedState(LAYER_SECTIONS, {});
    expect(LAYER_SECTIONS.length).toBeGreaterThan(0);
    for (const id of LAYER_SECTIONS) {
      expect(state[id]).toBe(true);
    }
  });

  it('lets a persisted expanded choice win over the collapsed default', () => {
    // false = expanded: the user opened "aviation", so it must stay open.
    expect(initialCollapsedState(['basemap', 'aviation'], { aviation: false })).toEqual({
      basemap: true,
      aviation: false,
    });
  });

  it('preserves a persisted collapsed choice', () => {
    expect(initialCollapsedState(['basemap'], { basemap: true })).toEqual({ basemap: true });
  });

  it('does not seed ids outside the section list (e.g. the Events card key)', () => {
    // 'events' is the Events layer-card key, not a panel section — it keeps its
    // own default and must never be force-collapsed by the section seeding.
    expect(initialCollapsedState(['basemap'], {})).not.toHaveProperty('events');
  });

  it('keeps a persisted non-section key (e.g. Events) untouched', () => {
    expect(initialCollapsedState(['basemap'], { events: true })).toEqual({
      basemap: true,
      events: true,
    });
  });
});
