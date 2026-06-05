import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from '../useAppStore';

// Reset persisted state between tests so localStorage doesn't leak across runs.
beforeEach(() => {
  useAppStore.setState({
    terrainEnabled: true,
    imageryEnabled: true,
    lightingEnabled: false,
    showPlaceLabels: false,
    photorealEnabled: false,
    photorealLoading: false,
    globeReady: false,
    sidebarOpen: true,
    sceneMode: '3D',
    layerOpacity: {
      terrain: 1,
      imagery: 1,
      photoreal: 1,
      flights: 1,
      satellites: 1,
      quakes: 1,
    },
  });
});

describe('useAppStore — showPlaceLabels', () => {
  it('defaults to false (place-name labels hidden on load)', () => {
    expect(useAppStore.getState().showPlaceLabels).toBe(false);
  });

  it('setShowPlaceLabels(true) enables place labels', () => {
    useAppStore.getState().setShowPlaceLabels(true);
    expect(useAppStore.getState().showPlaceLabels).toBe(true);
  });

  it('setShowPlaceLabels(false) disables place labels', () => {
    useAppStore.getState().setShowPlaceLabels(true);
    useAppStore.getState().setShowPlaceLabels(false);
    expect(useAppStore.getState().showPlaceLabels).toBe(false);
  });
});
