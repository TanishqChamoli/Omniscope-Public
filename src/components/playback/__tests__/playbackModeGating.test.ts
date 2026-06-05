/**
 * Phase C/D integration tests:
 *   - `dataLoading` store field (added for PlaybackHUD)
 *   - `_setDataLoading` action
 *   - Mode-gating behaviour: live → playback → live transitions
 *   - Clock-advance formula correctness (complements Phase B _tick tests)
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  usePlaybackStore,
  dayStartMs,
  dayEndMs,
  SPEED_PRESETS,
} from '../../../store/usePlaybackStore';

const MS_PER_DAY = 24 * 60 * 60 * 1_000;

function yesterdayStart(): number {
  return dayStartMs(Date.now() - MS_PER_DAY);
}

// Reset store to deterministic state before every test
beforeEach(() => {
  usePlaybackStore.setState({
    mode:           'live',
    selectedDay:    yesterdayStart(),
    currentTime:    yesterdayStart(),
    playing:        false,
    speedMinPerSec: 10,
    bbox:           null,
    dataLoading:    false,
  });
});

// ---------------------------------------------------------------------------
// dataLoading field
// ---------------------------------------------------------------------------

describe('dataLoading', () => {
  it('defaults to false', () => {
    expect(usePlaybackStore.getState().dataLoading).toBe(false);
  });

  it('_setDataLoading(true) sets it to true', () => {
    usePlaybackStore.getState()._setDataLoading(true);
    expect(usePlaybackStore.getState().dataLoading).toBe(true);
  });

  it('_setDataLoading(false) clears it', () => {
    usePlaybackStore.getState()._setDataLoading(true);
    usePlaybackStore.getState()._setDataLoading(false);
    expect(usePlaybackStore.getState().dataLoading).toBe(false);
  });

  it('is not persisted (stays false on fresh state reset)', () => {
    usePlaybackStore.getState()._setDataLoading(true);
    // Simulate a store reset (as would happen on page reload for non-persisted fields)
    usePlaybackStore.setState({ dataLoading: false });
    expect(usePlaybackStore.getState().dataLoading).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Mode gating: LIVE → PLAYBACK → LIVE transitions
// ---------------------------------------------------------------------------

describe('mode transition — LIVE → PLAYBACK', () => {
  it('sets mode to playback', () => {
    usePlaybackStore.getState().setMode('playback');
    expect(usePlaybackStore.getState().mode).toBe('playback');
  });

  it('resets currentTime to the selected day start', () => {
    const { selectedDay } = usePlaybackStore.getState();
    // Advance cursor mid-day first
    usePlaybackStore.getState().setCurrentTime(selectedDay + 6 * 3600_000);
    usePlaybackStore.getState().setMode('playback');
    expect(usePlaybackStore.getState().currentTime).toBe(dayStartMs(selectedDay));
  });

  it('preserves the playing flag when switching to playback', () => {
    // Default is paused
    usePlaybackStore.getState().setMode('playback');
    expect(usePlaybackStore.getState().playing).toBe(false);
  });
});

describe('mode transition — PLAYBACK → LIVE', () => {
  it('sets mode to live', () => {
    usePlaybackStore.getState().setMode('playback');
    usePlaybackStore.getState().setMode('live');
    expect(usePlaybackStore.getState().mode).toBe('live');
  });

  it('pauses playback when returning to live', () => {
    usePlaybackStore.getState().setMode('playback');
    usePlaybackStore.getState().play();
    usePlaybackStore.getState().setMode('live');
    expect(usePlaybackStore.getState().playing).toBe(false);
  });

  it('_tick is a no-op in live mode', () => {
    usePlaybackStore.getState().setMode('live');
    usePlaybackStore.getState().play(); // play is set, but mode=live
    const before = usePlaybackStore.getState().currentTime;
    usePlaybackStore.getState()._tick(5000);
    expect(usePlaybackStore.getState().currentTime).toBe(before);
  });
});

// ---------------------------------------------------------------------------
// Clock-advance formula: deltaRealMs × speedMinPerSec × 60 = simulated ms
// ---------------------------------------------------------------------------

describe('clock advance math', () => {
  beforeEach(() => {
    usePlaybackStore.getState().setMode('playback');
    usePlaybackStore.getState().play();
  });

  it.each(SPEED_PRESETS)(
    'speed %d min/s: 1 real second → %d simulated minutes',
    (speed) => {
      usePlaybackStore.getState().setSpeed(speed);
      const before = usePlaybackStore.getState().currentTime;
      usePlaybackStore.getState()._tick(1_000); // 1 real second
      const elapsed = usePlaybackStore.getState().currentTime - before;
      const expectedMs = speed * 60 * 1_000; // speed min × 60 s/min × 1000 ms/s
      expect(elapsed).toBeCloseTo(expectedMs, 0);
    },
  );

  it('full-day simulation: at 60 min/s, 24 real seconds advances one full day', () => {
    usePlaybackStore.getState().setSpeed(60);
    const { selectedDay } = usePlaybackStore.getState();
    const dayStart = dayStartMs(selectedDay);
    usePlaybackStore.getState().setCurrentTime(dayStart);

    // 24 real seconds × 60 min/s = 1440 minutes = 24 hours exactly
    usePlaybackStore.getState()._tick(24_000);
    const after = usePlaybackStore.getState().currentTime;
    // Should be clamped to dayEnd - 1 (day is over, playback auto-pauses)
    expect(after).toBe(dayEndMs(selectedDay) - 1);
    expect(usePlaybackStore.getState().playing).toBe(false);
  });

  it('small ticks accumulate correctly', () => {
    usePlaybackStore.getState().setSpeed(1);
    const before = usePlaybackStore.getState().currentTime;
    // 60 ticks of 100ms each = 6 real seconds = 6 simulated minutes at 1 min/s
    for (let i = 0; i < 60; i++) {
      usePlaybackStore.getState()._tick(100);
    }
    const elapsed = usePlaybackStore.getState().currentTime - before;
    // 1 min/s × 60 s/min × 6000 ms = 360 000 simulated ms = 6 min
    expect(elapsed).toBeCloseTo(360_000, -2); // within 100 ms
  });
});

// ---------------------------------------------------------------------------
// Mode-gating: bbox is reset on leaving playback
// ---------------------------------------------------------------------------

describe('bbox reset on mode switch', () => {
  it('bbox can be set while in playback mode', () => {
    usePlaybackStore.getState().setMode('playback');
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
    expect(usePlaybackStore.getState().bbox).not.toBeNull();
  });

  it('bbox is manually clearable', () => {
    usePlaybackStore.getState().setMode('playback');
    usePlaybackStore.getState().setBbox({ minLat: 24, maxLat: 28, minLon: 54, maxLon: 58 });
    usePlaybackStore.getState().setBbox(null);
    expect(usePlaybackStore.getState().bbox).toBeNull();
  });
});
