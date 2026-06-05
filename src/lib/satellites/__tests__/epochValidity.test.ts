/**
 * Unit tests for src/lib/satellites/epochValidity.ts
 *
 * Tests cover:
 *   - epochToMs: naive (UTC-assumed), zoned, and sub-millisecond epoch strings
 *   - epochToMs: unparseable input → NaN
 *   - isWithinEpochValidity: in-range, out-of-range (both directions), boundary
 *   - isWithinEpochValidity: permissive on unparseable epoch
 */

import { describe, it, expect } from 'vitest';
import { epochToMs, isWithinEpochValidity } from '../epochValidity';

const EPOCH_UTC = Date.UTC(2026, 0, 10, 12, 0, 0);
const DAY_MS = 86_400_000;

describe('epochToMs', () => {
  it('parses a naive CelesTrak epoch (no timezone) as UTC', () => {
    expect(epochToMs('2026-01-10T12:00:00.000000')).toBe(EPOCH_UTC);
  });

  it('parses an epoch with explicit Z designator', () => {
    expect(epochToMs('2026-01-10T12:00:00.000Z')).toBe(EPOCH_UTC);
  });

  it('parses a date-only Z epoch', () => {
    expect(epochToMs('2024-01-01T00:00:00Z')).toBe(Date.UTC(2024, 0, 1, 0, 0, 0));
  });

  it('tolerates 6-digit sub-second precision (truncates to ms)', () => {
    expect(epochToMs('2026-01-10T12:00:00.123456')).toBe(EPOCH_UTC + 123);
  });

  it('respects an explicit numeric offset rather than forcing UTC', () => {
    // +02:00 means local 12:00 == 10:00 UTC
    expect(epochToMs('2026-01-10T12:00:00+02:00')).toBe(Date.UTC(2026, 0, 10, 10, 0, 0));
  });

  it('returns NaN for an unparseable string', () => {
    expect(Number.isNaN(epochToMs('not-a-date'))).toBe(true);
  });
});

describe('isWithinEpochValidity', () => {
  const EPOCH_STR = '2026-01-10T12:00:00.000000';

  it('returns true when the target equals the epoch', () => {
    expect(isWithinEpochValidity(EPOCH_STR, EPOCH_UTC, 14)).toBe(true);
  });

  it('returns true a few days after the epoch (within window)', () => {
    expect(isWithinEpochValidity(EPOCH_STR, EPOCH_UTC + 5 * DAY_MS, 14)).toBe(true);
  });

  it('returns true a few days before the epoch (within window)', () => {
    expect(isWithinEpochValidity(EPOCH_STR, EPOCH_UTC - 5 * DAY_MS, 14)).toBe(true);
  });

  it('returns false far after the epoch (beyond window)', () => {
    expect(isWithinEpochValidity(EPOCH_STR, EPOCH_UTC + 20 * DAY_MS, 14)).toBe(false);
  });

  it('returns false far before the epoch (beyond window, symmetric)', () => {
    expect(isWithinEpochValidity(EPOCH_STR, EPOCH_UTC - 20 * DAY_MS, 14)).toBe(false);
  });

  it('treats the boundary as inclusive', () => {
    expect(isWithinEpochValidity(EPOCH_STR, EPOCH_UTC + 14 * DAY_MS, 14)).toBe(true);
    expect(isWithinEpochValidity(EPOCH_STR, EPOCH_UTC + 14 * DAY_MS + 1, 14)).toBe(false);
  });

  it('is permissive when the epoch cannot be parsed', () => {
    expect(isWithinEpochValidity('garbage', EPOCH_UTC, 14)).toBe(true);
  });
});
