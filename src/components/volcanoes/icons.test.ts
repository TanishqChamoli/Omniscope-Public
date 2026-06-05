import { describe, it, expect } from 'vitest';
import {
  volcanoBillboardStyle,
  selectVolcanoImage,
  type VolcanoIconCache,
} from './icons';
import type { VolcanoStatus } from '@/lib/volcanoes/types';

const ALL_STATUSES: VolcanoStatus[] = ['erupting', 'unrest', 'quiet'];

describe('volcanoBillboardStyle — color tint + alpha by status', () => {
  it('erupting gets a slight red tint at full opacity', () => {
    expect(volcanoBillboardStyle('erupting')).toEqual({
      red: 1.0,
      green: 0.7,
      blue: 0.7,
      alpha: 1.0,
    });
  });

  it('unrest is untinted at full opacity', () => {
    expect(volcanoBillboardStyle('unrest')).toEqual({
      red: 1.0,
      green: 1.0,
      blue: 1.0,
      alpha: 1.0,
    });
  });

  it('quiet is untinted but faded (lower alpha)', () => {
    const s = volcanoBillboardStyle('quiet');
    expect(s).toEqual({ red: 1.0, green: 1.0, blue: 1.0, alpha: 0.6 });
    expect(s.alpha).toBeLessThan(volcanoBillboardStyle('unrest').alpha);
  });

  it('only erupting carries a non-neutral (red-biased) tint', () => {
    const erupting = volcanoBillboardStyle('erupting');
    expect(erupting.green).toBeLessThan(erupting.red);
    expect(erupting.blue).toBeLessThan(erupting.red);

    for (const status of ['unrest', 'quiet'] as VolcanoStatus[]) {
      const s = volcanoBillboardStyle(status);
      expect(s.red).toBe(1.0);
      expect(s.green).toBe(1.0);
      expect(s.blue).toBe(1.0);
    }
  });

  it('all channels stay within the valid 0–1 range for every status', () => {
    for (const status of ALL_STATUSES) {
      const s = volcanoBillboardStyle(status);
      for (const channel of [s.red, s.green, s.blue, s.alpha]) {
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(1);
      }
    }
  });
});

describe('selectVolcanoImage — maps status to the matching cached image', () => {
  const fakeIcons: VolcanoIconCache = {
    erupting: 'IMG_ERUPTING',
    unrest: 'IMG_UNREST',
    quiet: 'IMG_QUIET',
  };

  it('returns the image for the requested status', () => {
    expect(selectVolcanoImage(fakeIcons, 'erupting')).toBe('IMG_ERUPTING');
    expect(selectVolcanoImage(fakeIcons, 'unrest')).toBe('IMG_UNREST');
    expect(selectVolcanoImage(fakeIcons, 'quiet')).toBe('IMG_QUIET');
  });

  it('returns a distinct image for each status', () => {
    const images = ALL_STATUSES.map((s) => selectVolcanoImage(fakeIcons, s));
    expect(new Set(images).size).toBe(ALL_STATUSES.length);
  });
});
