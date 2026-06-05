import { describe, it, expect, beforeEach } from 'vitest';
import {
  useDisplaySettingsStore,
  partializeDisplaySettings,
} from '../useDisplaySettingsStore';
import {
  DEFAULT_RENDER_QUALITY,
  RENDER_QUALITY_PROFILES,
  RENDER_QUALITY_PRESETS,
  type RenderQuality,
} from '@/lib/cesium';

// Reset persisted state between tests so localStorage doesn't leak across runs.
beforeEach(() => {
  useDisplaySettingsStore.setState({
    bloomEnabled: false,
    imageryGrading: 'off',
    atmosphereTint: false,
    speedUnit: 'kmh',
    loadAllGlobally: false,
    globeMode: 'dark',
    renderQuality: 'balanced',
  });
});

describe('useDisplaySettingsStore — loadAllGlobally', () => {
  it('defaults to false (viewport-bounded loading on first load)', () => {
    expect(useDisplaySettingsStore.getState().loadAllGlobally).toBe(false);
  });

  it('setLoadAllGlobally(true) enables global loading', () => {
    useDisplaySettingsStore.getState().setLoadAllGlobally(true);
    expect(useDisplaySettingsStore.getState().loadAllGlobally).toBe(true);
  });

  it('setLoadAllGlobally(false) returns to viewport-bounded loading', () => {
    useDisplaySettingsStore.getState().setLoadAllGlobally(true);
    useDisplaySettingsStore.getState().setLoadAllGlobally(false);
    expect(useDisplaySettingsStore.getState().loadAllGlobally).toBe(false);
  });

  it('toggling loadAllGlobally does not disturb the other display prefs', () => {
    useDisplaySettingsStore.getState().setBloomEnabled(true);
    useDisplaySettingsStore.getState().setSpeedUnit('knots');
    useDisplaySettingsStore.getState().setLoadAllGlobally(true);

    const s = useDisplaySettingsStore.getState();
    expect(s.loadAllGlobally).toBe(true);
    expect(s.bloomEnabled).toBe(true);
    expect(s.speedUnit).toBe('knots');
  });
});

describe('useDisplaySettingsStore — globeMode', () => {
  it("defaults to 'dark' (Dark / Tactical on first load)", () => {
    expect(useDisplaySettingsStore.getState().globeMode).toBe('dark');
  });

  it('setGlobeMode updates the active mode', () => {
    useDisplaySettingsStore.getState().setGlobeMode('satellite');
    expect(useDisplaySettingsStore.getState().globeMode).toBe('satellite');

    useDisplaySettingsStore.getState().setGlobeMode('terrain');
    expect(useDisplaySettingsStore.getState().globeMode).toBe('terrain');
  });

  it('accepts every supported mode', () => {
    for (const mode of ['dark', 'satellite', 'dayNight', 'terrain', 'midnight'] as const) {
      useDisplaySettingsStore.getState().setGlobeMode(mode);
      expect(useDisplaySettingsStore.getState().globeMode).toBe(mode);
    }
  });

  it('is included in the persisted partition (survives reload)', () => {
    useDisplaySettingsStore.getState().setGlobeMode('midnight');

    // partializeDisplaySettings is the exact function zustand persists to
    // localStorage; asserting globeMode is in its output proves the mode
    // survives a page reload.
    const persisted = partializeDisplaySettings(useDisplaySettingsStore.getState());

    expect(persisted).toHaveProperty('globeMode', 'midnight');
  });

  it('changing globeMode does not disturb the other display prefs', () => {
    useDisplaySettingsStore.getState().setBloomEnabled(true);
    useDisplaySettingsStore.getState().setImageryGrading('strong');
    useDisplaySettingsStore.getState().setGlobeMode('dayNight');

    const s = useDisplaySettingsStore.getState();
    expect(s.globeMode).toBe('dayNight');
    expect(s.bloomEnabled).toBe(true);
    expect(s.imageryGrading).toBe('strong');
  });
});

describe('useDisplaySettingsStore — renderQuality', () => {
  it("defaults to 'balanced' on first load", () => {
    expect(useDisplaySettingsStore.getState().renderQuality).toBe('balanced');
    expect(DEFAULT_RENDER_QUALITY).toBe('balanced');
  });

  it('setRenderQuality updates the active preset', () => {
    useDisplaySettingsStore.getState().setRenderQuality('performance');
    expect(useDisplaySettingsStore.getState().renderQuality).toBe('performance');

    useDisplaySettingsStore.getState().setRenderQuality('quality');
    expect(useDisplaySettingsStore.getState().renderQuality).toBe('quality');
  });

  it('accepts every supported preset', () => {
    for (const q of ['performance', 'balanced', 'quality'] as const) {
      useDisplaySettingsStore.getState().setRenderQuality(q);
      expect(useDisplaySettingsStore.getState().renderQuality).toBe(q);
    }
  });

  it('is included in the persisted partition (survives reload)', () => {
    useDisplaySettingsStore.getState().setRenderQuality('performance');

    // partializeDisplaySettings is the exact function zustand persists to
    // localStorage; asserting renderQuality is in its output proves the
    // preset survives a page reload.
    const persisted = partializeDisplaySettings(useDisplaySettingsStore.getState());

    expect(persisted).toHaveProperty('renderQuality', 'performance');
  });

  it('changing renderQuality does not disturb the other display prefs', () => {
    useDisplaySettingsStore.getState().setBloomEnabled(true);
    useDisplaySettingsStore.getState().setSpeedUnit('knots');
    useDisplaySettingsStore.getState().setGlobeMode('midnight');
    useDisplaySettingsStore.getState().setRenderQuality('quality');

    const s = useDisplaySettingsStore.getState();
    expect(s.renderQuality).toBe('quality');
    expect(s.bloomEnabled).toBe(true);
    expect(s.speedUnit).toBe('knots');
    expect(s.globeMode).toBe('midnight');
  });

  it('every picker preset maps to a defined GPU profile', () => {
    for (const preset of RENDER_QUALITY_PRESETS) {
      expect(RENDER_QUALITY_PROFILES).toHaveProperty(preset.id);
    }
  });

  it('the audit-required defaults are encoded in the profiles', () => {
    // R1 fix: default 'balanced' downgrades MSAA 4→2 and caps resolutionScale
    // at ~1.5 (not 2×); 'performance' disables MSAA (1 sample) at native res.
    expect(RENDER_QUALITY_PROFILES.balanced.msaaSamples).toBe(2);
    expect(RENDER_QUALITY_PROFILES.balanced.maxResolutionScale).toBeCloseTo(1.5);
    expect(RENDER_QUALITY_PROFILES.performance.msaaSamples).toBe(1);
    expect(RENDER_QUALITY_PROFILES.performance.maxResolutionScale).toBeCloseTo(1.0);
    expect(RENDER_QUALITY_PROFILES.performance.fxaa).toBe(true);
    expect(RENDER_QUALITY_PROFILES.quality.msaaSamples).toBe(4);
    expect(RENDER_QUALITY_PROFILES.quality.maxResolutionScale).toBeCloseTo(2.0);
  });

  it('exposes presets cheap → crisp for the picker', () => {
    const ids = RENDER_QUALITY_PRESETS.map((p): RenderQuality => p.id);
    expect(ids).toEqual(['performance', 'balanced', 'quality']);
  });
});
