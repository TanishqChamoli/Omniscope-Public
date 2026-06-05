/**
 * Tests verifying that playback gating and type filtering reads from the
 * LayerPanel stores (useFlightsStore, useShipsStore, useSatellitesStore)
 * rather than the removed playLayers field in usePlaybackStore.
 *
 * These are pure-store unit tests — no Cesium rendering required.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { usePlaybackStore, dayStartMs } from '../../../store/usePlaybackStore';
import { useFlightsStore } from '../../../store/useFlightsStore';
import { useShipsStore } from '../../../store/useShipsStore';
import { useSatellitesStore } from '../../../store/useSatellitesStore';
import { canScheduleFetch } from '../../../lib/playback/usePlaybackData';

const MS_PER_DAY = 24 * 60 * 60 * 1_000;
const MOCK_BBOX = { minLat: 40, maxLat: 50, minLon: -10, maxLon: 10 };

function yesterdayStart(): number {
  return dayStartMs(Date.now() - MS_PER_DAY);
}

// Reset all stores before each test
beforeEach(() => {
  usePlaybackStore.setState({
    mode: 'live',
    selectedDay: yesterdayStart(),
    currentTime: yesterdayStart(),
    playing: false,
    speedMinPerSec: 10,
    bbox: null,
    dataLoading: false,
  });
  useFlightsStore.setState({
    flightsEnabled: false,
    flightTypeFilter: { military: true, interesting: true, normal: true },
  });
  useShipsStore.setState({ shipsEnabled: false });
});

// ---------------------------------------------------------------------------
// canScheduleFetch — pure helper used by usePlaybackData to gate fetches
// ---------------------------------------------------------------------------

describe('canScheduleFetch — LayerPanel enable gating', () => {
  it('returns false when bbox is null (regardless of enabled flag)', () => {
    expect(canScheduleFetch(null, true)).toBe(false);
    expect(canScheduleFetch(null, false)).toBe(false);
  });

  it('returns false when layer is disabled (even with valid bbox)', () => {
    expect(canScheduleFetch(MOCK_BBOX, false)).toBe(false);
  });

  it('returns true only when bbox is non-null AND layer is enabled', () => {
    expect(canScheduleFetch(MOCK_BBOX, true)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// useFlightsStore.flightsEnabled — used by usePlaybackData for flights gate
// ---------------------------------------------------------------------------

describe('flights gating via useFlightsStore.flightsEnabled', () => {
  it('flights start disabled by default in test reset', () => {
    expect(useFlightsStore.getState().flightsEnabled).toBe(false);
  });

  it('canScheduleFetch returns false for flights when flights are disabled', () => {
    const enabled = useFlightsStore.getState().flightsEnabled;
    expect(canScheduleFetch(MOCK_BBOX, enabled)).toBe(false);
  });

  it('canScheduleFetch returns true for flights when flights are enabled', () => {
    useFlightsStore.getState().setFlightsEnabled(true);
    const enabled = useFlightsStore.getState().flightsEnabled;
    expect(canScheduleFetch(MOCK_BBOX, enabled)).toBe(true);
  });

  it('canScheduleFetch returns false again after re-disabling flights', () => {
    useFlightsStore.getState().setFlightsEnabled(true);
    useFlightsStore.getState().setFlightsEnabled(false);
    const enabled = useFlightsStore.getState().flightsEnabled;
    expect(canScheduleFetch(MOCK_BBOX, enabled)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// useShipsStore.shipsEnabled — used by usePlaybackData for ships gate
// ---------------------------------------------------------------------------

describe('ships gating via useShipsStore.shipsEnabled', () => {
  it('ships start disabled by default in test reset', () => {
    expect(useShipsStore.getState().shipsEnabled).toBe(false);
  });

  it('canScheduleFetch returns false when ships are disabled', () => {
    expect(canScheduleFetch(MOCK_BBOX, useShipsStore.getState().shipsEnabled)).toBe(false);
  });

  it('canScheduleFetch returns true after enabling ships', () => {
    useShipsStore.getState().setShipsEnabled(true);
    expect(canScheduleFetch(MOCK_BBOX, useShipsStore.getState().shipsEnabled)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// useSatellitesStore.satellitesEnabled — used by PlaybackSatellites
// ---------------------------------------------------------------------------

describe('satellite gating via useSatellitesStore.satellitesEnabled', () => {
  it('satellitesEnabled reflects toggle state', () => {
    const initial = useSatellitesStore.getState().satellitesEnabled;
    useSatellitesStore.getState().setSatellitesEnabled(!initial);
    expect(useSatellitesStore.getState().satellitesEnabled).toBe(!initial);
    // restore
    useSatellitesStore.getState().setSatellitesEnabled(initial);
  });
});

// ---------------------------------------------------------------------------
// Flight type filter — useFlightsStore.flightTypeFilter
// Used by PlaybackLayer to gate rendering of military/interesting/normal
// ---------------------------------------------------------------------------

describe('flight type filter — useFlightsStore.flightTypeFilter', () => {
  it('all categories are visible by default', () => {
    const { flightTypeFilter } = useFlightsStore.getState();
    expect(flightTypeFilter.military).toBe(true);
    expect(flightTypeFilter.interesting).toBe(true);
    expect(flightTypeFilter.normal).toBe(true);
  });

  it('toggling military off removes it from the filter', () => {
    useFlightsStore.getState().setFlightTypeFilter('military', false);
    expect(useFlightsStore.getState().flightTypeFilter.military).toBe(false);
    expect(useFlightsStore.getState().flightTypeFilter.interesting).toBe(true);
    expect(useFlightsStore.getState().flightTypeFilter.normal).toBe(true);
  });

  it('toggling interesting off does not affect other categories', () => {
    useFlightsStore.getState().setFlightTypeFilter('interesting', false);
    const { flightTypeFilter } = useFlightsStore.getState();
    expect(flightTypeFilter.military).toBe(true);
    expect(flightTypeFilter.interesting).toBe(false);
    expect(flightTypeFilter.normal).toBe(true);
  });

  it('toggling normal off does not affect military or interesting', () => {
    useFlightsStore.getState().setFlightTypeFilter('normal', false);
    const { flightTypeFilter } = useFlightsStore.getState();
    expect(flightTypeFilter.military).toBe(true);
    expect(flightTypeFilter.interesting).toBe(true);
    expect(flightTypeFilter.normal).toBe(false);
  });

  it('re-enabling a toggled-off category restores it', () => {
    useFlightsStore.getState().setFlightTypeFilter('military', false);
    useFlightsStore.getState().setFlightTypeFilter('military', true);
    expect(useFlightsStore.getState().flightTypeFilter.military).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// usePlaybackStore no longer has playLayers / setPlayLayer
// ---------------------------------------------------------------------------

describe('usePlaybackStore — playLayers removed', () => {
  it('does not expose a playLayers property', () => {
    const state = usePlaybackStore.getState();
    // @ts-expect-error — deliberately accessing removed property
    expect((state as Record<string, unknown>).playLayers).toBeUndefined();
  });

  it('does not expose a setPlayLayer action', () => {
    const state = usePlaybackStore.getState();
    // @ts-expect-error — deliberately accessing removed property
    expect((state as Record<string, unknown>).setPlayLayer).toBeUndefined();
  });
});
