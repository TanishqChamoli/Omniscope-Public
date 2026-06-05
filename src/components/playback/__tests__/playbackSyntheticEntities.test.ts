/**
 * Unit tests for buildSyntheticAircraft + buildSyntheticShip adapters.
 *
 * These pure functions convert an InterpolatedFlightPosition /
 * InterpolatedShipPosition into the Aircraft / Ship shape the existing
 * inspector stores expect, performing unit conversions (ft→m, kts→m/s).
 */

import { describe, it, expect } from 'vitest';
import { buildSyntheticAircraft, buildSyntheticShip } from '../PlaybackLayer';
import type { InterpolatedFlightPosition, InterpolatedShipPosition } from '@/lib/playback/types';

// ---------------------------------------------------------------------------
// buildSyntheticAircraft
// ---------------------------------------------------------------------------

describe('buildSyntheticAircraft', () => {
  const baseFlight: InterpolatedFlightPosition = {
    id:   'abc123',
    kind: 'flight',
    lat:  51.5,
    lon:  -0.1,
    alt:  35000,   // feet
    gs:   450,     // knots
    track: 270,
  };

  it('maps id → icao24', () => {
    expect(buildSyntheticAircraft(baseFlight).icao24).toBe('abc123');
  });

  it('converts altitude from feet to metres', () => {
    const ac = buildSyntheticAircraft(baseFlight);
    expect(ac.altitudeM).toBeCloseTo(35000 * 0.3048, 2);
  });

  it('converts ground speed from knots to m/s', () => {
    const ac = buildSyntheticAircraft(baseFlight);
    expect(ac.velocityMS).toBeCloseTo(450 * 0.514444, 2);
  });

  it('preserves track as heading', () => {
    expect(buildSyntheticAircraft(baseFlight).heading).toBe(270);
  });

  it('propagates callsign when present', () => {
    const pos = { ...baseFlight, callsign: 'BAW202' };
    expect(buildSyntheticAircraft(pos).callsign).toBe('BAW202');
  });

  it('returns null callsign when absent', () => {
    expect(buildSyntheticAircraft(baseFlight).callsign).toBeNull();
  });

  it('sets isMilitary from dbFlags bit 0', () => {
    const mil = { ...baseFlight, dbFlags: 1 };
    expect(buildSyntheticAircraft(mil).isMilitary).toBe(true);
    expect(buildSyntheticAircraft(baseFlight).isMilitary).toBe(false);
  });

  it('sets isInteresting from dbFlags bit 1', () => {
    const interesting = { ...baseFlight, dbFlags: 2 };
    expect(buildSyntheticAircraft(interesting).isInteresting).toBe(true);
    expect(buildSyntheticAircraft(baseFlight).isInteresting).toBe(false);
  });

  it('handles null alt and gs gracefully', () => {
    const pos = { ...baseFlight, alt: null, gs: null };
    const ac = buildSyntheticAircraft(pos);
    expect(ac.altitudeM).toBeNull();
    expect(ac.velocityMS).toBeNull();
  });

  it('sets onGround to false (playback never has ground state)', () => {
    expect(buildSyntheticAircraft(baseFlight).onGround).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildSyntheticShip
// ---------------------------------------------------------------------------

describe('buildSyntheticShip', () => {
  const baseShip: InterpolatedShipPosition = {
    id:      '123456789',
    kind:    'ship',
    lat:     51.9,
    lon:     4.5,
    sog:     12,
    heading: 90,
  };

  it('maps id → mmsi', () => {
    expect(buildSyntheticShip(baseShip).mmsi).toBe('123456789');
  });

  it('preserves lat/lon', () => {
    const s = buildSyntheticShip(baseShip);
    expect(s.lat).toBe(51.9);
    expect(s.lon).toBe(4.5);
  });

  it('preserves sog', () => {
    expect(buildSyntheticShip(baseShip).sog).toBe(12);
  });

  it('uses heading as both cog and heading', () => {
    const s = buildSyntheticShip(baseShip);
    expect(s.cog).toBe(90);
    expect(s.heading).toBe(90);
  });

  it('propagates name when present', () => {
    const pos = { ...baseShip, name: 'EVER GIVEN' };
    expect(buildSyntheticShip(pos).name).toBe('EVER GIVEN');
  });

  it('returns empty string name when absent', () => {
    expect(buildSyntheticShip(baseShip).name).toBe('');
  });

  it('defaults sog and heading to 0 when null', () => {
    const pos = { ...baseShip, sog: null, heading: null };
    const s = buildSyntheticShip(pos);
    expect(s.sog).toBe(0);
    expect(s.cog).toBe(0);
    expect(s.heading).toBe(0);
  });

  it('sets shipType to "other" (unavailable in playback window)', () => {
    expect(buildSyntheticShip(baseShip).shipType).toBe('other');
  });
});
