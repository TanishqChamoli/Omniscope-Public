import { describe, it, expect, beforeEach } from 'vitest';
import { useNwsStore } from '../useNwsStore';
import type { NwsAlert } from '@/lib/nws/types';

/** Build a minimal NWS alert for store-selection tests. */
function makeAlert(id: string): NwsAlert {
  return {
    id,
    areaDesc: 'Test County',
    event: 'Tornado Warning',
    severity: 'Severe',
    headline: `Alert ${id}`,
    description: null,
    effective: new Date('2024-01-01T00:00:00Z'),
    expires: new Date('2024-01-01T01:00:00Z'),
    status: 'Actual',
    urgency: 'Immediate',
    certainty: 'Observed',
    rings: [[-97, 35, -96, 35, -96, 36, -97, 36]],
  };
}

// Reset the selection-relevant slice before each test so cases don't leak state.
beforeEach(() => {
  useNwsStore.setState({
    nwsEnabled: true,
    alerts: [],
    selectedAlertId: null,
  });
});

describe('useNwsStore selection', () => {
  it('starts with no selected alert', () => {
    expect(useNwsStore.getState().selectedAlertId).toBeNull();
  });

  it('setSelectedAlertId selects an alert by id', () => {
    useNwsStore.getState().setSelectedAlertId('urn:oid:2.49.0.1.840.0.abc');
    expect(useNwsStore.getState().selectedAlertId).toBe('urn:oid:2.49.0.1.840.0.abc');
  });

  it('setSelectedAlertId(null) clears the selection', () => {
    useNwsStore.getState().setSelectedAlertId('urn:oid:2.49.0.1.840.0.abc');
    useNwsStore.getState().setSelectedAlertId(null);
    expect(useNwsStore.getState().selectedAlertId).toBeNull();
  });

  it('disabling the layer clears the selection (and the alerts)', () => {
    useNwsStore.setState({ alerts: [makeAlert('urn:oid:2.49.0.1.840.0.abc')] });
    useNwsStore.getState().setSelectedAlertId('urn:oid:2.49.0.1.840.0.abc');
    expect(useNwsStore.getState().selectedAlertId).toBe('urn:oid:2.49.0.1.840.0.abc');

    useNwsStore.getState().setNwsEnabled(false);

    expect(useNwsStore.getState().selectedAlertId).toBeNull();
    expect(useNwsStore.getState().alerts).toEqual([]);
  });

  it('re-enabling the layer leaves the selection cleared', () => {
    useNwsStore.getState().setSelectedAlertId('urn:oid:2.49.0.1.840.0.abc');
    useNwsStore.getState().setNwsEnabled(false);
    useNwsStore.getState().setNwsEnabled(true);
    expect(useNwsStore.getState().selectedAlertId).toBeNull();
  });
});
