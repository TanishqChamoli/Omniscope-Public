// @vitest-environment node
/**
 * Unit tests for the pure shareable-URL codec (src/lib/urlState/codec.ts).
 *
 * Covers:
 *  - round-trip fidelity (full state, minimal state, events sub-sources)
 *  - sensible camera rounding + heading normalisation + pitch clamping
 *  - fail-safe decoding of malformed / hostile input (never throws → null)
 *  - per-field resilience (bad camera / unknown layer ids / invalid enums are
 *    dropped while the rest of a valid link still parses)
 *  - registry drift guard (every shareable layer id exists in LAYER_DEFS)
 */
import { describe, it, expect } from 'vitest';
import { decodeShareState, encodeShareState } from '../codec';
import { SCHEMA_VERSION, SHAREABLE_LAYER_IDS, type ShareState } from '../types';
import { LAYER_DEFS } from '@/components/layer-panel/layer-defs';

describe('encodeShareState / decodeShareState — round trips', () => {
  it('round-trips a full, realistic share state', () => {
    const state: ShareState = {
      camera: {
        longitude: 12.34567,
        latitude: 48.21,
        height: 1_500_000,
        heading: 355.4,
        pitch: -85.2,
      },
      layers: ['flights', 'ships', 'satellites', 'no-fly-zones'],
      globeMode: 'satellite',
      renderQuality: 'quality',
      sceneMode: '2.5D',
      loadAll: true,
      flightMinKts: 120,
      shipMinKts: 5,
      events: { acled: true, gdacs: false, gdelt: true },
    };

    const encoded = encodeShareState(state);
    const decoded = decodeShareState(encoded);

    // events is only emitted when 'events' is in the layer list; this state has
    // events OFF, so the decoded form should NOT carry sub-source flags.
    expect(decoded).not.toBeNull();
    expect(decoded!.camera).toEqual({
      longitude: 12.34567,
      latitude: 48.21,
      height: 1_500_000,
      heading: 355.4,
      pitch: -85.2,
    });
    expect(new Set(decoded!.layers)).toEqual(
      new Set(['flights', 'ships', 'satellites', 'no-fly-zones']),
    );
    expect(decoded!.globeMode).toBe('satellite');
    expect(decoded!.renderQuality).toBe('quality');
    expect(decoded!.sceneMode).toBe('2.5D');
    expect(decoded!.loadAll).toBe(true);
    expect(decoded!.flightMinKts).toBe(120);
    expect(decoded!.shipMinKts).toBe(5);
  });

  it('round-trips event sub-sources when the events layer is enabled', () => {
    const state: ShareState = {
      camera: { longitude: 0, latitude: 0, height: 1000, heading: 0, pitch: -45 },
      layers: ['events'],
      events: { acled: true, gdacs: false, gdelt: true },
    };

    const encoded = encodeShareState(state);
    expect(encoded).toContain('ev=acled,gdelt');

    const decoded = decodeShareState(encoded);
    expect(decoded!.layers).toContain('events');
    expect(decoded!.events).toEqual({ acled: true, gdacs: false, gdelt: true });
  });

  it('encodes an "all sub-sources off" events state as an empty ev token', () => {
    const state: ShareState = {
      layers: ['events'],
      events: { acled: false, gdacs: false, gdelt: false },
    };
    const encoded = encodeShareState(state);
    expect(encoded).toContain('ev=');

    const decoded = decodeShareState(encoded);
    expect(decoded!.events).toEqual({ acled: false, gdacs: false, gdelt: false });
  });

  it('round-trips a minimal (empty-layers) state', () => {
    const state: ShareState = { layers: [] };
    const encoded = encodeShareState(state);
    // Always carries the schema version.
    expect(encoded).toBe(`s=${SCHEMA_VERSION}`);

    const decoded = decodeShareState(encoded);
    expect(decoded).toEqual({ layers: [] });
  });

  it('omits default/zero-valued optional fields to keep links short', () => {
    const state: ShareState = {
      layers: ['flights'],
      loadAll: false,
      flightMinKts: 0,
      shipMinKts: 0,
    };
    const encoded = encodeShareState(state);
    expect(encoded).not.toContain('la=');
    expect(encoded).not.toContain('f=');
    expect(encoded).not.toContain('sp=');
    expect(encoded).toBe(`s=${SCHEMA_VERSION}&l=flights`);
  });

  it('always begins with the schema version token', () => {
    const encoded = encodeShareState({ layers: ['ships'] });
    expect(encoded.startsWith(`s=${SCHEMA_VERSION}`)).toBe(true);
  });
});

describe('camera rounding & normalisation', () => {
  it('rounds lon/lat to 5dp, height to integer, heading/pitch to 1dp', () => {
    const state: ShareState = {
      layers: [],
      camera: {
        longitude: 12.123456789,
        latitude: -48.987654321,
        height: 1500000.78,
        heading: 354.96,
        pitch: -85.04,
      },
    };
    const encoded = encodeShareState(state);
    expect(encoded).toContain('v=12.12346,-48.98765,1500001,355,-85');

    const decoded = decodeShareState(encoded);
    expect(decoded!.camera).toEqual({
      longitude: 12.12346,
      latitude: -48.98765,
      height: 1500001,
      heading: 355,
      pitch: -85,
    });
  });

  it('normalises out-of-range heading into [0,360) and clamps pitch to [-90,90]', () => {
    const decoded = decodeShareState(`s=${SCHEMA_VERSION}&v=10,20,5000,420,-120`);
    expect(decoded!.camera!.heading).toBe(60); // 420 mod 360
    expect(decoded!.camera!.pitch).toBe(-90); // clamped
  });
});

describe('fail-safe decoding', () => {
  it('returns null for empty / nullish input', () => {
    expect(decodeShareState('')).toBeNull();
    expect(decodeShareState('   ')).toBeNull();
    expect(decodeShareState('#')).toBeNull();
    expect(decodeShareState(null)).toBeNull();
    expect(decodeShareState(undefined)).toBeNull();
  });

  it('returns null when the schema version is missing or unrecognised', () => {
    expect(decodeShareState('l=flights,ships')).toBeNull();
    expect(decodeShareState('s=2&l=flights')).toBeNull();
    expect(decodeShareState('s=abc&l=flights')).toBeNull();
  });

  it('returns null for arbitrary garbage', () => {
    expect(decodeShareState('%%%not-a-fragment%%%')).toBeNull();
    expect(decodeShareState('&&&&')).toBeNull();
    expect(decodeShareState('=====')).toBeNull();
    expect(decodeShareState('{"json":true}')).toBeNull();
  });

  it('tolerates a leading # or ? prefix', () => {
    expect(decodeShareState(`#s=${SCHEMA_VERSION}&l=flights`)!.layers).toEqual(['flights']);
    expect(decodeShareState(`?s=${SCHEMA_VERSION}&l=ships`)!.layers).toEqual(['ships']);
  });

  it('drops a malformed camera but keeps the rest of the link', () => {
    const decoded = decodeShareState(`s=${SCHEMA_VERSION}&v=not,a,camera&l=flights`);
    expect(decoded).not.toBeNull();
    expect(decoded!.camera).toBeUndefined();
    expect(decoded!.layers).toEqual(['flights']);
  });

  it('rejects cameras with out-of-range coordinates or wrong arity', () => {
    expect(decodeShareState(`s=${SCHEMA_VERSION}&v=200,0,1000,0,0`)!.camera).toBeUndefined();
    expect(decodeShareState(`s=${SCHEMA_VERSION}&v=0,95,1000,0,0`)!.camera).toBeUndefined();
    expect(decodeShareState(`s=${SCHEMA_VERSION}&v=0,0,-50,0,0`)!.camera).toBeUndefined();
    expect(decodeShareState(`s=${SCHEMA_VERSION}&v=0,0,1000,0`)!.camera).toBeUndefined();
  });

  it('filters unknown layer ids and de-duplicates', () => {
    const decoded = decodeShareState(
      `s=${SCHEMA_VERSION}&l=flights,bogus,ships,flights,__proto__`,
    );
    expect(new Set(decoded!.layers)).toEqual(new Set(['flights', 'ships']));
  });

  it('drops invalid enum values (globeMode / quality / sceneMode)', () => {
    const decoded = decodeShareState(
      `s=${SCHEMA_VERSION}&m=neon&q=ultra&sm=7D&l=flights`,
    );
    expect(decoded!.globeMode).toBeUndefined();
    expect(decoded!.renderQuality).toBeUndefined();
    expect(decoded!.sceneMode).toBeUndefined();
    expect(decoded!.layers).toEqual(['flights']);
  });

  it('ignores negative / non-numeric speed filters', () => {
    const decoded = decodeShareState(`s=${SCHEMA_VERSION}&f=-5&sp=abc`);
    expect(decoded!.flightMinKts).toBeUndefined();
    expect(decoded!.shipMinKts).toBeUndefined();
  });
});

describe('registry drift guard', () => {
  it('every shareable layer id exists in LAYER_DEFS', () => {
    const known = new Set(LAYER_DEFS.map((d) => d.id));
    for (const id of SHAREABLE_LAYER_IDS) {
      expect(known.has(id)).toBe(true);
    }
  });
});
