import { describe, it, expect } from 'vitest';
import { cleanEnv, hasEnv } from './env';

describe('cleanEnv', () => {
  it('returns empty string for undefined', () => {
    expect(cleanEnv(undefined)).toBe('');
  });

  it('returns empty string for blank/whitespace-only values', () => {
    expect(cleanEnv('')).toBe('');
    expect(cleanEnv('   ')).toBe('');
  });

  it('trims leading and trailing whitespace', () => {
    expect(cleanEnv('  abc123  ')).toBe('abc123');
  });

  it('strips surrounding double quotes', () => {
    expect(cleanEnv('"abc123"')).toBe('abc123');
  });

  it('strips surrounding single quotes', () => {
    expect(cleanEnv("'abc123'")).toBe('abc123');
  });

  it('strips quotes after trimming whitespace', () => {
    expect(cleanEnv('  "abc123" ')).toBe('abc123');
  });

  it('trims whitespace inside surrounding quotes', () => {
    expect(cleanEnv('"  abc123  "')).toBe('abc123');
  });

  it('does not strip internal quotes', () => {
    expect(cleanEnv('ab"c123')).toBe('ab"c123');
  });

  it('leaves a clean value untouched', () => {
    expect(cleanEnv('abc123')).toBe('abc123');
  });
});

describe('hasEnv', () => {
  it('is false for undefined', () => {
    expect(hasEnv(undefined)).toBe(false);
  });

  it('is false for blank/whitespace-only values', () => {
    expect(hasEnv('')).toBe(false);
    expect(hasEnv('   ')).toBe(false);
  });

  it('is false for empty quoted value', () => {
    expect(hasEnv('""')).toBe(false);
    expect(hasEnv("''")).toBe(false);
  });

  it('is true for a real key', () => {
    expect(hasEnv('abc123')).toBe(true);
  });

  it('is true for a quoted key with whitespace', () => {
    expect(hasEnv('  "abc123" ')).toBe(true);
  });
});
