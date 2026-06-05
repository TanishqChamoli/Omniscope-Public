// @vitest-environment node
/**
 * Unit tests for the PURE Saved Views logic (src/lib/savedViews/diff.ts).
 *
 * No React / Zustand / Cesium / DOM — these operate on plain data, so they run
 * in the Node environment. Covers the restore-diff ({@link computeLayerToggles}):
 * enabling missing layers, disabling extras, no-op when already matching, empty
 * sets, the unknown-id guard, and deterministic ordering — plus the serialize
 * helpers ({@link normalizeViewName}, {@link buildSavedView}) including defensive
 * copying so a stored view can't be mutated through its source snapshot.
 */
import { describe, it, expect } from 'vitest';
import {
  computeLayerToggles,
  normalizeViewName,
  buildSavedView,
} from '../diff';
import type { SavedViewScene } from '../types';

const UNIVERSE = ['flights', 'ships', 'earthquakes', 'satellites', 'wildfires'] as const;

describe('computeLayerToggles', () => {
  it('enables layers that are saved-on but currently off', () => {
    const toggles = computeLayerToggles(UNIVERSE, ['flights', 'ships'], []);
    expect(toggles).toEqual([
      { id: 'flights', enabled: true },
      { id: 'ships', enabled: true },
    ]);
  });

  it('disables layers that are currently on but not in the saved set', () => {
    const toggles = computeLayerToggles(UNIVERSE, [], ['flights', 'satellites']);
    expect(toggles).toEqual([
      { id: 'flights', enabled: false },
      { id: 'satellites', enabled: false },
    ]);
  });

  it('emits a mix of enable + disable toggles to reach the saved set', () => {
    // saved: flights + earthquakes ; current: flights + ships
    // → ships off, earthquakes on ; flights unchanged
    const toggles = computeLayerToggles(
      UNIVERSE,
      ['flights', 'earthquakes'],
      ['flights', 'ships'],
    );
    expect(toggles).toEqual([
      { id: 'ships', enabled: false },
      { id: 'earthquakes', enabled: true },
    ]);
  });

  it('returns an empty diff when current already matches saved (no-op)', () => {
    const toggles = computeLayerToggles(UNIVERSE, ['flights', 'ships'], ['ships', 'flights']);
    expect(toggles).toEqual([]);
  });

  it('returns an empty diff when both sets are empty', () => {
    expect(computeLayerToggles(UNIVERSE, [], [])).toEqual([]);
  });

  it('ignores ids outside the authoritative universe (saved or current)', () => {
    // 'unknown-layer' appears in both saved and current but is not in UNIVERSE
    const toggles = computeLayerToggles(
      UNIVERSE,
      ['flights', 'unknown-layer'],
      ['unknown-layer'],
    );
    // Only 'flights' (in universe, saved-on, currently off) yields a toggle.
    expect(toggles).toEqual([{ id: 'flights', enabled: true }]);
  });

  it('emits toggles in universe order, not saved/current order', () => {
    const toggles = computeLayerToggles(
      UNIVERSE,
      ['wildfires', 'flights'], // reversed vs universe order
      [],
    );
    expect(toggles.map((t) => t.id)).toEqual(['flights', 'wildfires']);
  });

  it('is pure — does not mutate its inputs', () => {
    const saved = ['flights'];
    const current = ['ships'];
    computeLayerToggles(UNIVERSE, saved, current);
    expect(saved).toEqual(['flights']);
    expect(current).toEqual(['ships']);
  });
});

describe('normalizeViewName', () => {
  it('trims surrounding whitespace', () => {
    expect(normalizeViewName('  Atlantic patrol  ')).toBe('Atlantic patrol');
  });

  it('falls back to the default when blank', () => {
    expect(normalizeViewName('   ')).toBe('Untitled view');
    expect(normalizeViewName('')).toBe('Untitled view');
  });

  it('uses a custom fallback when provided', () => {
    expect(normalizeViewName('', 'View 1')).toBe('View 1');
  });
});

describe('buildSavedView', () => {
  const scene: SavedViewScene = {
    camera: { lon: -73.9, lat: 40.7, height: 5000, heading: 30, pitch: -45 },
    enabledLayers: ['flights', 'ships'],
    playback: { mode: 'playback', currentTime: 1_700_000_000_000 },
  };

  it('assembles a complete view with the supplied identity fields', () => {
    const view = buildSavedView('id-1', 1_780_000_000_000, 'NYC harbor', scene);
    expect(view).toEqual({
      id: 'id-1',
      name: 'NYC harbor',
      createdAt: 1_780_000_000_000,
      camera: { lon: -73.9, lat: 40.7, height: 5000, heading: 30, pitch: -45 },
      enabledLayers: ['flights', 'ships'],
      playback: { mode: 'playback', currentTime: 1_700_000_000_000 },
    });
  });

  it('normalizes a blank name to the default', () => {
    const view = buildSavedView('id-2', 1, '   ', scene);
    expect(view.name).toBe('Untitled view');
  });

  it('defensively copies camera/layers/playback (no aliasing of the source scene)', () => {
    const src: SavedViewScene = {
      camera: { lon: 0, lat: 0, height: 1000, heading: 0, pitch: -90 },
      enabledLayers: ['flights'],
      playback: { mode: 'live', currentTime: 0 },
    };
    const view = buildSavedView('id-3', 2, 'snap', src);

    // Mutate the source after building.
    src.enabledLayers.push('ships');
    src.camera.height = 999;
    src.playback.mode = 'playback';

    expect(view.enabledLayers).toEqual(['flights']);
    expect(view.camera.height).toBe(1000);
    expect(view.playback?.mode).toBe('live');
  });
});
