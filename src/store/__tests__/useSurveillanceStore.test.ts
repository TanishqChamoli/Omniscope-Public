import { describe, it, expect, beforeEach } from 'vitest';
import {
  useSurveillanceStore,
  SURVEILLANCE_PERSIST_KEY,
  surveillancePartialize,
} from '../useSurveillanceStore';

// The store is a singleton module, so reset to a known baseline before each
// test to keep cases order-independent.
describe('useSurveillanceStore', () => {
  beforeEach(() => {
    useSurveillanceStore.setState({ enabled: false, count: 0 });
  });

  // ─── Default state ───────────────────────────────────────────────────────

  it('defaults to disabled with a zero count', () => {
    const s = useSurveillanceStore.getState();
    expect(s.enabled).toBe(false);
    expect(s.count).toBe(0);
  });

  // ─── Toggle ──────────────────────────────────────────────────────────────

  it('setEnabled(true) turns the layer on', () => {
    useSurveillanceStore.getState().setEnabled(true);
    expect(useSurveillanceStore.getState().enabled).toBe(true);
  });

  it('setEnabled(true) preserves the current count (only OFF resets it)', () => {
    useSurveillanceStore.getState().setCount(4);
    useSurveillanceStore.getState().setEnabled(true);
    expect(useSurveillanceStore.getState().count).toBe(4);
  });

  // ─── Count ───────────────────────────────────────────────────────────────

  it('setCount updates the visible-aircraft count', () => {
    useSurveillanceStore.getState().setCount(6);
    expect(useSurveillanceStore.getState().count).toBe(6);
  });

  it('setEnabled(false) resets a stale count to 0', () => {
    const s = useSurveillanceStore.getState();
    s.setEnabled(true);
    s.setCount(8);
    expect(useSurveillanceStore.getState().count).toBe(8);

    useSurveillanceStore.getState().setEnabled(false);
    const after = useSurveillanceStore.getState();
    expect(after.enabled).toBe(false);
    expect(after.count).toBe(0);
  });

  // ─── Persistence contract ──────────────────────────────────────────────────

  it('persists under the canonical omniscope-surveillance-aircraft-prefs key', () => {
    expect(SURVEILLANCE_PERSIST_KEY).toBe('omniscope-surveillance-aircraft-prefs');
  });

  it('partialize persists only `enabled` (count is ephemeral runtime state)', () => {
    const persisted = surveillancePartialize({
      ...useSurveillanceStore.getState(),
      enabled: true,
      count: 9,
    });
    expect(persisted).toEqual({ enabled: true });
    expect('count' in persisted).toBe(false);
  });
});
