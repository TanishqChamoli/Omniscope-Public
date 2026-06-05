// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { isEmergencySquawk, lookupSquawk } from '../squawk';

describe('lookupSquawk — emergency transponder codes', () => {
  it('decodes 7500 as a hijack', () => {
    expect(lookupSquawk('7500')).toEqual({
      code: '7500',
      emoji: '🚨',
      label: 'HIJACK',
      description: 'Unlawful interference (hijack)',
      severity: 'hijack',
    });
  });

  it('decodes 7600 as a radio failure', () => {
    expect(lookupSquawk('7600')).toEqual({
      code: '7600',
      emoji: '📻',
      label: 'RADIO FAIL',
      description: 'Radio communication failure',
      severity: 'radio-failure',
    });
  });

  it('decodes 7700 as a general emergency', () => {
    expect(lookupSquawk('7700')).toEqual({
      code: '7700',
      emoji: '⚠️',
      label: 'EMERGENCY',
      description: 'General emergency',
      severity: 'emergency',
    });
  });

  it('returns null for a normal discrete code (1200 VFR)', () => {
    expect(lookupSquawk('1200')).toBeNull();
  });

  it('returns null for another routine code (2000)', () => {
    expect(lookupSquawk('2000')).toBeNull();
  });

  it('returns null for null, undefined, and empty input', () => {
    expect(lookupSquawk(null)).toBeNull();
    expect(lookupSquawk(undefined)).toBeNull();
    expect(lookupSquawk('')).toBeNull();
  });

  it('tolerates surrounding whitespace', () => {
    expect(lookupSquawk('  7700 ')?.severity).toBe('emergency');
    expect(lookupSquawk(' 7500')?.label).toBe('HIJACK');
  });

  it('does not partial-match (75000 / 750 are not emergencies)', () => {
    expect(lookupSquawk('75000')).toBeNull();
    expect(lookupSquawk('750')).toBeNull();
  });
});

describe('isEmergencySquawk', () => {
  it('is true for the three reserved codes', () => {
    expect(isEmergencySquawk('7500')).toBe(true);
    expect(isEmergencySquawk('7600')).toBe(true);
    expect(isEmergencySquawk('7700')).toBe(true);
  });

  it('is false for routine codes and missing input', () => {
    expect(isEmergencySquawk('1200')).toBe(false);
    expect(isEmergencySquawk('0000')).toBe(false);
    expect(isEmergencySquawk(null)).toBe(false);
    expect(isEmergencySquawk(undefined)).toBe(false);
  });
});
