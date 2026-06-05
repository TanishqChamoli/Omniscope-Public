/**
 * Aviation emergency transponder ("squawk") codes.
 *
 * Three 4-digit codes are internationally reserved to signal distress; ATC and
 * tracking tooling treat them as top priority. Every other discrete code is
 * routine and carries no special meaning worth surfacing.
 *
 * @see https://en.wikipedia.org/wiki/Transponder_(aeronautics)#Emergency
 */

/** Coarse severity bucket for an emergency squawk, useful for styling. */
export type SquawkSeverity = 'hijack' | 'radio-failure' | 'emergency';

/** Decoded meaning of a reserved emergency squawk code. */
export interface EmergencySquawk {
  /** The 4-digit octal code, e.g. `"7700"`. */
  code: string;
  /** A glyph for at-a-glance recognition. */
  emoji: string;
  /** Short uppercase label for compact badges, e.g. `"HIJACK"`. */
  label: string;
  /** Human-readable description, e.g. `"General emergency"`. */
  description: string;
  /** Coarse severity class for styling/sorting. */
  severity: SquawkSeverity;
}

const EMERGENCY_SQUAWKS: Readonly<Record<string, EmergencySquawk>> = {
  '7500': {
    code: '7500',
    emoji: '🚨',
    label: 'HIJACK',
    description: 'Unlawful interference (hijack)',
    severity: 'hijack',
  },
  '7600': {
    code: '7600',
    emoji: '📻',
    label: 'RADIO FAIL',
    description: 'Radio communication failure',
    severity: 'radio-failure',
  },
  '7700': {
    code: '7700',
    emoji: '⚠️',
    label: 'EMERGENCY',
    description: 'General emergency',
    severity: 'emergency',
  },
};

/**
 * Look up the emergency meaning of a transponder squawk code.
 *
 * @param squawk - Raw squawk string (e.g. from `Aircraft.squawk`); may be
 *   `null`/`undefined` or padded with whitespace.
 * @returns The decoded {@link EmergencySquawk} for `7500`/`7600`/`7700`, or
 *   `null` for any non-emergency / missing code.
 */
export function lookupSquawk(squawk: string | null | undefined): EmergencySquawk | null {
  if (squawk == null) return null;
  return EMERGENCY_SQUAWKS[squawk.trim()] ?? null;
}

/**
 * Convenience predicate: `true` when the squawk is a reserved emergency code.
 *
 * @param squawk - Raw squawk string; may be `null`/`undefined`.
 */
export function isEmergencySquawk(squawk: string | null | undefined): boolean {
  return lookupSquawk(squawk) !== null;
}
