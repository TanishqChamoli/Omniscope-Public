import { describe, it, expect, beforeEach } from 'vitest';
import {
  useSanctionsStore,
  SANCTIONS_PERSIST_KEY,
  sanctionsPartialize,
} from '../useSanctionsStore';
import { EMPTY_SANCTIONS_INDEX, buildSanctionsIndex } from '@/lib/sanctions';

// The store is a singleton module, so reset to a known baseline before each
// test to keep cases order-independent.
describe('useSanctionsStore', () => {
  beforeEach(() => {
    useSanctionsStore.setState({
      enabled: false,
      count: 0,
      index: EMPTY_SANCTIONS_INDEX,
      loadState: 'idle',
      error: null,
    });
  });

  // ─── Default state ───────────────────────────────────────────────────────

  it('defaults to disabled, zero count, idle load state, empty index', () => {
    const s = useSanctionsStore.getState();
    expect(s.enabled).toBe(false);
    expect(s.count).toBe(0);
    expect(s.loadState).toBe('idle');
    expect(s.error).toBeNull();
    expect(s.index.vessels).toHaveLength(0);
  });

  // ─── Toggle ──────────────────────────────────────────────────────────────

  it('setEnabled(true) turns the layer on and clears any prior error', () => {
    useSanctionsStore.setState({ error: 'boom' });
    useSanctionsStore.getState().setEnabled(true);
    expect(useSanctionsStore.getState().enabled).toBe(true);
    expect(useSanctionsStore.getState().error).toBeNull();
  });

  it('setEnabled(false) resets a stale count to 0', () => {
    const s = useSanctionsStore.getState();
    s.setEnabled(true);
    s.setCount(7);
    expect(useSanctionsStore.getState().count).toBe(7);

    useSanctionsStore.getState().setEnabled(false);
    const after = useSanctionsStore.getState();
    expect(after.enabled).toBe(false);
    expect(after.count).toBe(0);
  });

  it('keeps the loaded index when toggled off so re-enabling is instant', () => {
    const index = buildSanctionsIndex(
      [{ name: 'LADOGA', imo: '9201190', mmsi: '273430120', program: 'RUSSIA-EO14024' }],
      1700000000000,
    );
    useSanctionsStore.getState()._ingestSanctions(index);
    useSanctionsStore.getState().setEnabled(true);
    useSanctionsStore.getState().setEnabled(false);

    const after = useSanctionsStore.getState();
    expect(after.index.vessels).toHaveLength(1); // index retained
    expect(after.loadState).toBe('loaded'); // still loaded
    expect(after.count).toBe(0); // but the badge is cleared
  });

  // ─── Count ───────────────────────────────────────────────────────────────

  it('setCount updates the visible-vessel count', () => {
    useSanctionsStore.getState().setCount(12);
    expect(useSanctionsStore.getState().count).toBe(12);
  });

  // ─── Load lifecycle ────────────────────────────────────────────────────────

  it('_setLoading moves to the loading state and clears the error', () => {
    useSanctionsStore.setState({ error: 'old' });
    useSanctionsStore.getState()._setLoading();
    expect(useSanctionsStore.getState().loadState).toBe('loading');
    expect(useSanctionsStore.getState().error).toBeNull();
  });

  it('_ingestSanctions stores the index and marks the load complete', () => {
    const index = buildSanctionsIndex(
      [{ name: 'PEACE', imo: '9229823', mmsi: null, program: 'IRAN' }],
      123,
    );
    useSanctionsStore.getState()._ingestSanctions(index);
    const s = useSanctionsStore.getState();
    expect(s.loadState).toBe('loaded');
    expect(s.error).toBeNull();
    expect(s.index.imoSet.has('9229823')).toBe(true);
  });

  it('_setError records the message and flips to the error state', () => {
    useSanctionsStore.getState()._setError('network down');
    const s = useSanctionsStore.getState();
    expect(s.loadState).toBe('error');
    expect(s.error).toBe('network down');
  });

  it('clears the loading flag on success (loading → loaded)', () => {
    useSanctionsStore.getState()._setLoading();
    expect(useSanctionsStore.getState().loadState).toBe('loading');

    useSanctionsStore.getState()._ingestSanctions(
      buildSanctionsIndex([{ name: 'X', imo: '1234567', mmsi: null, program: null }], 1),
    );

    // The spinner must never stick: a resolved load leaves 'loading'.
    expect(useSanctionsStore.getState().loadState).toBe('loaded');
    expect(useSanctionsStore.getState().error).toBeNull();
  });

  it('clears the loading flag on failure (loading → error) and records the message', () => {
    useSanctionsStore.getState()._setLoading();
    expect(useSanctionsStore.getState().loadState).toBe('loading');

    useSanctionsStore.getState()._setError('OFAC list unavailable');

    // The spinner must never stick: a failed load leaves 'loading' too.
    const s = useSanctionsStore.getState();
    expect(s.loadState).toBe('error');
    expect(s.error).toBe('OFAC list unavailable');
  });

  // ─── Convenience selectors over the loaded index ───────────────────────────

  it('isShipSanctioned matches by MMSI or IMO against the loaded index', () => {
    const index = buildSanctionsIndex(
      [
        { name: 'LADOGA', imo: '9201190', mmsi: '273430120', program: 'RUSSIA-EO14024' },
        { name: 'NEW KONK', imo: null, mmsi: '440133000', program: 'DPRK' },
      ],
      null,
    );
    useSanctionsStore.getState()._ingestSanctions(index);

    const s = useSanctionsStore.getState();
    expect(s.isShipSanctioned('273430120', null)).toBe(true); // by MMSI
    expect(s.isShipSanctioned(null, 9201190)).toBe(true); // by numeric IMO
    expect(s.isShipSanctioned('440133000', undefined)).toBe(true);
    expect(s.isShipSanctioned('111111111', '1234567')).toBe(false); // neither listed
  });

  it('lookup resolves matched vessel detail (or null) over the loaded index', () => {
    const index = buildSanctionsIndex(
      [{ name: 'NEW KONK', imo: null, mmsi: '440133000', program: 'DPRK' }],
      null,
    );
    useSanctionsStore.getState()._ingestSanctions(index);

    const s = useSanctionsStore.getState();
    expect(s.lookup('440133000', null)?.program).toBe('DPRK');
    expect(s.lookup('111111111', null)).toBeNull();
  });

  it('isShipSanctioned returns false before any data is loaded (empty index)', () => {
    expect(useSanctionsStore.getState().isShipSanctioned('273430120', '9201190')).toBe(false);
  });

  // ─── Persistence contract ──────────────────────────────────────────────────

  it('persists under the canonical omniscope-sanctions-prefs key', () => {
    expect(SANCTIONS_PERSIST_KEY).toBe('omniscope-sanctions-prefs');
  });

  it('partialize persists only `enabled` (index/count/loadState/error are runtime)', () => {
    const persisted = sanctionsPartialize({
      ...useSanctionsStore.getState(),
      enabled: true,
      count: 9,
      loadState: 'loaded',
      error: 'x',
    });
    expect(persisted).toEqual({ enabled: true });
    expect('count' in persisted).toBe(false);
    expect('index' in persisted).toBe(false);
    expect('loadState' in persisted).toBe(false);
    expect('error' in persisted).toBe(false);
  });
});
