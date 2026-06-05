import { describe, it, expect, beforeEach } from 'vitest';
import { useMilitaryBasesStore } from '../useMilitaryBasesStore';
import type { MilitaryBase } from '@/lib/military-bases/types';

const SAMPLE: MilitaryBase[] = [
  { id: 'node/1', name: 'Nellis AFB', kind: 'base', lat: 36.236, lon: -115.034 },
  { id: 'way/2', name: null, kind: 'airfield', lat: 51.06, lon: 1.18 },
];

// Singleton module store — reset to a known baseline before each test so the
// cases stay order-independent.
describe('useMilitaryBasesStore', () => {
  beforeEach(() => {
    useMilitaryBasesStore.setState({
      militaryBasesEnabled: false,
      bases: [],
      loadingState: 'idle',
      lastError: null,
      opacity: 0.9,
      selectedBaseId: null,
    });
  });

  // ─── Defaults ──────────────────────────────────────────────────────────────

  it('defaults to disabled, idle, empty, no error', () => {
    const s = useMilitaryBasesStore.getState();
    expect(s.militaryBasesEnabled).toBe(false);
    expect(s.loadingState).toBe('idle');
    expect(s.bases).toHaveLength(0);
    expect(s.lastError).toBeNull();
  });

  // ─── Load lifecycle ──────────────────────────────────────────────────────────

  it('_setLoading enters the loading state and clears any stale error', () => {
    useMilitaryBasesStore.setState({ lastError: 'old' });
    useMilitaryBasesStore.getState()._setLoading();
    expect(useMilitaryBasesStore.getState().loadingState).toBe('loading');
    expect(useMilitaryBasesStore.getState().lastError).toBeNull();
  });

  it('_ingestBases with data marks the layer loaded and stores the bases', () => {
    useMilitaryBasesStore.getState()._ingestBases(SAMPLE);
    const s = useMilitaryBasesStore.getState();
    expect(s.loadingState).toBe('loaded');
    expect(s.bases).toHaveLength(2);
    expect(s.lastError).toBeNull();
  });

  // ─── Graceful degradation (the bug fix) ──────────────────────────────────────

  it('_ingestBases with an EMPTY list degrades to `unavailable`, never a hard error', () => {
    useMilitaryBasesStore.getState()._setLoading();
    useMilitaryBasesStore.getState()._ingestBases([]);
    const s = useMilitaryBasesStore.getState();
    expect(s.loadingState).toBe('unavailable');
    // Crucially: lastError stays null so the control never shows "Error loading bases".
    expect(s.lastError).toBeNull();
    expect(s.bases).toHaveLength(0);
  });

  it('_setUnavailable degrades gracefully and keeps the last-good bases (serve-stale)', () => {
    useMilitaryBasesStore.getState()._ingestBases(SAMPLE);
    useMilitaryBasesStore.getState()._setUnavailable();
    const s = useMilitaryBasesStore.getState();
    expect(s.loadingState).toBe('unavailable');
    expect(s.lastError).toBeNull(); // never surfaces a hard error
    expect(s.bases).toHaveLength(2); // existing markers retained, not blanked
  });

  it('never sets a truthy lastError across the whole fetch lifecycle', () => {
    const api = useMilitaryBasesStore.getState();
    api._setLoading();
    expect(useMilitaryBasesStore.getState().lastError).toBeNull();
    api._ingestBases([]); // empty response
    expect(useMilitaryBasesStore.getState().lastError).toBeNull();
    api._setUnavailable(); // fetch failure
    expect(useMilitaryBasesStore.getState().lastError).toBeNull();
    api._ingestBases(SAMPLE); // eventual success
    expect(useMilitaryBasesStore.getState().lastError).toBeNull();
    expect(useMilitaryBasesStore.getState().loadingState).toBe('loaded');
  });

  // ─── Toggle + preferences ────────────────────────────────────────────────────

  it('setMilitaryBasesEnabled(false) resets transient state (data, selection, loading)', () => {
    useMilitaryBasesStore.getState()._ingestBases(SAMPLE);
    useMilitaryBasesStore.getState().setSelectedBaseId('node/1');
    useMilitaryBasesStore.getState().setMilitaryBasesEnabled(false);
    const s = useMilitaryBasesStore.getState();
    expect(s.militaryBasesEnabled).toBe(false);
    expect(s.loadingState).toBe('idle');
    expect(s.bases).toHaveLength(0);
    expect(s.selectedBaseId).toBeNull();
  });

  it('setOpacity clamps to [0, 1]', () => {
    useMilitaryBasesStore.getState().setOpacity(2);
    expect(useMilitaryBasesStore.getState().opacity).toBe(1);
    useMilitaryBasesStore.getState().setOpacity(-1);
    expect(useMilitaryBasesStore.getState().opacity).toBe(0);
  });
});
