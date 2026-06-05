import { describe, it, expect, beforeEach } from 'vitest';
import {
  useEmergencySquawksStore,
  EMERGENCY_SQUAWKS_PERSIST_KEY,
  emergencySquawksPartialize,
} from '../useEmergencySquawksStore';

// The store is a singleton module, so reset to a known baseline before each
// test to keep cases order-independent.
describe('useEmergencySquawksStore', () => {
  beforeEach(() => {
    useEmergencySquawksStore.setState({ enabled: false, count: 0 });
  });

  // ─── Default state ───────────────────────────────────────────────────────

  it('defaults to disabled with a zero count', () => {
    const s = useEmergencySquawksStore.getState();
    expect(s.enabled).toBe(false);
    expect(s.count).toBe(0);
  });

  // ─── Toggle ──────────────────────────────────────────────────────────────

  it('setEnabled(true) turns the layer on', () => {
    useEmergencySquawksStore.getState().setEnabled(true);
    expect(useEmergencySquawksStore.getState().enabled).toBe(true);
  });

  it('setEnabled(true) preserves the current count (only OFF resets it)', () => {
    useEmergencySquawksStore.getState().setCount(5);
    useEmergencySquawksStore.getState().setEnabled(true);
    expect(useEmergencySquawksStore.getState().count).toBe(5);
  });

  // ─── Count ───────────────────────────────────────────────────────────────

  it('setCount updates the visible-aircraft count', () => {
    useEmergencySquawksStore.getState().setCount(3);
    expect(useEmergencySquawksStore.getState().count).toBe(3);
  });

  it('setEnabled(false) resets a stale count to 0', () => {
    const s = useEmergencySquawksStore.getState();
    s.setEnabled(true);
    s.setCount(7);
    expect(useEmergencySquawksStore.getState().count).toBe(7);

    useEmergencySquawksStore.getState().setEnabled(false);
    const after = useEmergencySquawksStore.getState();
    expect(after.enabled).toBe(false);
    expect(after.count).toBe(0);
  });

  // ─── Persistence contract ──────────────────────────────────────────────────

  it('persists under the canonical omniscope-emergency-squawks-prefs key', () => {
    expect(EMERGENCY_SQUAWKS_PERSIST_KEY).toBe('omniscope-emergency-squawks-prefs');
  });

  it('partialize persists only `enabled` (count is ephemeral runtime state)', () => {
    const persisted = emergencySquawksPartialize({
      ...useEmergencySquawksStore.getState(),
      enabled: true,
      count: 9,
    });
    expect(persisted).toEqual({ enabled: true });
    expect('count' in persisted).toBe(false);
  });
});
