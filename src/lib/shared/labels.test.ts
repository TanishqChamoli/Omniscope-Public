import { describe, it, expect } from 'vitest';
import { pickFlightLabelText, formatLatitude, formatLongitude } from './labels';

describe('pickFlightLabelText', () => {
  it('returns trimmed callsign when present', () => {
    expect(pickFlightLabelText('QTR651 ', null)).toBe('QTR651');
  });

  it('returns trimmed callsign over registration when both present', () => {
    expect(pickFlightLabelText(' BAW001 ', 'G-EUPH')).toBe('BAW001');
  });

  it('falls back to registration when callsign is null', () => {
    expect(pickFlightLabelText(null, 'N12345')).toBe('N12345');
  });

  it('falls back to registration when callsign is empty string', () => {
    expect(pickFlightLabelText('', 'D-ABCD')).toBe('D-ABCD');
  });

  it('falls back to registration when callsign is whitespace only', () => {
    expect(pickFlightLabelText('   ', 'TC-LKN')).toBe('TC-LKN');
  });

  it('returns empty string when both are null', () => {
    expect(pickFlightLabelText(null, null)).toBe('');
  });

  it('returns empty string when callsign is null and registration is empty', () => {
    expect(pickFlightLabelText(null, '')).toBe('');
  });

  it('returns empty string when both are blank', () => {
    expect(pickFlightLabelText('  ', '  ')).toBe('');
  });

  it('trims registration fallback', () => {
    expect(pickFlightLabelText(null, ' OY-KFP ')).toBe('OY-KFP');
  });
});

describe('formatLatitude', () => {
  it('formats a northern latitude with N suffix', () => {
    expect(formatLatitude(37.7749)).toBe('37.7749° N');
  });

  it('formats a southern latitude with S suffix and absolute value', () => {
    expect(formatLatitude(-33.8688)).toBe('33.8688° S');
  });

  it('treats zero as northern (N)', () => {
    expect(formatLatitude(0)).toBe('0.0000° N');
  });

  it('pads to four decimal places', () => {
    expect(formatLatitude(5.1)).toBe('5.1000° N');
  });

  it('rounds to four decimal places', () => {
    expect(formatLatitude(-12.345678)).toBe('12.3457° S');
  });
});

describe('formatLongitude', () => {
  it('formats an eastern longitude with E suffix', () => {
    expect(formatLongitude(151.2093)).toBe('151.2093° E');
  });

  it('formats a western longitude with W suffix and absolute value', () => {
    expect(formatLongitude(-122.4194)).toBe('122.4194° W');
  });

  it('treats zero as eastern (E)', () => {
    expect(formatLongitude(0)).toBe('0.0000° E');
  });

  it('pads to four decimal places', () => {
    expect(formatLongitude(9.2)).toBe('9.2000° E');
  });

  it('rounds to four decimal places', () => {
    expect(formatLongitude(-0.123456)).toBe('0.1235° W');
  });
});
