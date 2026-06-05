import { describe, it, expect, beforeEach } from 'vitest';
import { useEonetStore } from '../useEonetStore';
import type { EonetEvent } from '@/lib/eonet/types';

/** Build a minimal EONET event for store-selection tests. */
function makeEvent(id: string): EonetEvent {
  const point = {
    date: new Date('2024-01-01T00:00:00Z'),
    lon: 130,
    lat: 20,
    magnitudeValue: null,
    magnitudeUnit: null,
  };
  return {
    id,
    title: `Event ${id}`,
    categoryId: 'severeStorms',
    categoryTitle: 'Severe Storms',
    closed: false,
    link: null,
    track: [point],
    current: point,
  };
}

// Reset the selection-relevant slice before each test so cases don't leak state.
beforeEach(() => {
  useEonetStore.setState({
    eonetEnabled: true,
    events: [],
    selectedEventId: null,
  });
});

describe('useEonetStore selection', () => {
  it('starts with no selected event', () => {
    expect(useEonetStore.getState().selectedEventId).toBeNull();
  });

  it('setSelectedEventId selects an event by id', () => {
    useEonetStore.getState().setSelectedEventId('EONET_123');
    expect(useEonetStore.getState().selectedEventId).toBe('EONET_123');
  });

  it('setSelectedEventId(null) clears the selection', () => {
    useEonetStore.getState().setSelectedEventId('EONET_123');
    useEonetStore.getState().setSelectedEventId(null);
    expect(useEonetStore.getState().selectedEventId).toBeNull();
  });

  it('disabling the layer clears the selection (and the events)', () => {
    useEonetStore.setState({ events: [makeEvent('EONET_123')] });
    useEonetStore.getState().setSelectedEventId('EONET_123');
    expect(useEonetStore.getState().selectedEventId).toBe('EONET_123');

    useEonetStore.getState().setEonetEnabled(false);

    expect(useEonetStore.getState().selectedEventId).toBeNull();
    expect(useEonetStore.getState().events).toEqual([]);
  });

  it('re-enabling the layer leaves the selection cleared', () => {
    useEonetStore.getState().setSelectedEventId('EONET_123');
    useEonetStore.getState().setEonetEnabled(false);
    useEonetStore.getState().setEonetEnabled(true);
    expect(useEonetStore.getState().selectedEventId).toBeNull();
  });
});
