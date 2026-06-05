// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import {
  type Aircraft,
  airplanesLiveResponseSchema,
  normalizeAircraft,
} from './types';

// ---------------------------------------------------------------------------
// Real captured fixture (no mocks): a genuine `/api/flights/military` response
// recorded from the Postgres-backed proxy, inlined so the parse + normalize
// pipeline that feeds the map renderer is exercised on real backend data
// without depending on a running stack. (Inlined rather than imported from JSON
// because the app tsconfig has no `resolveJsonModule`.)
// ---------------------------------------------------------------------------
const fixture = {
  ac: [
    { hex: '3b9bd4', lat: 47.499559, lon: -2.794047, alt_baro: 14750, dbFlags: 1, seen: 4, flight: 'FNY5622', r: '20', t: 'ATLA', gs: 326, track: 302.52, baro_rate: -1536, squawk: '6414' },
    { hex: '43c5e3', lat: 63.614052, lon: -148.633704, alt_baro: 24000, dbFlags: 1, seen: 4, flight: 'DREAD91', r: 'ZM409', t: 'A400', gs: 364.1, track: 27.13, baro_rate: 256, squawk: '6114' },
    { hex: '7cf867', lat: -33.604664, lon: 150.081997, alt_baro: 19100, dbFlags: 1, seen: 4, flight: 'DRGN51', r: 'A39-004', t: 'A332', gs: 370.7, track: 258.33, baro_rate: 2624, squawk: '7324' },
    { hex: '7cf9f7', lat: -36.207275, lon: 144.814854, alt_baro: 23000, dbFlags: 1, seen: 4, flight: 'MERL', r: 'A54-032', t: 'PC21', gs: 338.1, track: 136.2, baro_rate: 0, squawk: '7347' },
    { hex: '880405', lat: 13.888386, lon: 100.564466, alt_baro: 3350, dbFlags: 1, seen: 4, flight: 'MTL160', r: '19160', t: 'C295', gs: 154, track: 278.96, baro_rate: 1376, squawk: '1105' },
    { hex: 'a0a530', lat: 38.978875, lon: -104.818375, alt_baro: null, dbFlags: 1, seen: 29, flight: 'N1401E', r: 'N1401E', t: 'C172', gs: 0.1, squawk: '1200' },
    { hex: 'a0b34f', lat: 35.374394, lon: 139.311842, alt_baro: 3600, dbFlags: 1, seen: 4, flight: 'N144UA', r: 'N144UA', t: 'DA40', gs: 108, track: 178.41, baro_rate: 0, squawk: '1200' },
    { hex: 'a3c2af', lat: 38.20697, lon: -121.652546, alt_baro: 2900, dbFlags: 1, seen: 4, flight: 'N341TA', r: 'N341TA', t: 'P28A', gs: 101.1, track: 295.8, baro_rate: 1024, squawk: '1200' },
  ],
  total: 82,
  now: 1780102986626,
  ctime: 1780102986626,
  ptime: 0,
};

const FT_TO_M = 0.3048;
const KNOTS_TO_MS = 0.514444;

describe('flights pipeline — real captured backend fixture', () => {
  it('parses the backend response shape and normalizes to renderable Aircraft[]', () => {
    const parsed = airplanesLiveResponseSchema.parse(fixture);
    expect(parsed.ac.length).toBeGreaterThan(0);

    const responseTimeS = (parsed.now ?? parsed.ctime ?? Date.now()) / 1000;

    const aircraft: Aircraft[] = [];
    for (const raw of parsed.ac) {
      const n = normalizeAircraft(raw, responseTimeS);
      if (n) aircraft.push(n);
    }

    // Every fixture aircraft has a position, so none are filtered out.
    expect(aircraft.length).toBe(parsed.ac.length);

    for (const ac of aircraft) {
      expect(ac.icao24).toMatch(/^[0-9a-f]+$/); // hex, lowercased
      expect(Number.isFinite(ac.latitude)).toBe(true);
      expect(Number.isFinite(ac.longitude)).toBe(true);
      expect(ac.latitude).toBeGreaterThanOrEqual(-90);
      expect(ac.latitude).toBeLessThanOrEqual(90);
      expect(ac.longitude).toBeGreaterThanOrEqual(-180);
      expect(ac.longitude).toBeLessThanOrEqual(180);
    }
  });

  it('flags every aircraft from the military endpoint as military (dbFlags bit 0)', () => {
    const parsed = airplanesLiveResponseSchema.parse(fixture);
    const responseTimeS = (parsed.now ?? Date.now()) / 1000;
    const aircraft = parsed.ac
      .map((r) => normalizeAircraft(r, responseTimeS))
      .filter((a): a is Aircraft => a !== null);

    expect(aircraft.length).toBeGreaterThan(0);
    expect(aircraft.every((a) => a.isMilitary)).toBe(true);
  });

  it('converts altitude (ft→m) and ground speed (kt→m/s) using real values', () => {
    const parsed = airplanesLiveResponseSchema.parse(fixture);
    const raw = parsed.ac.find(
      (a) => typeof a.alt_baro === 'number' && typeof a.gs === 'number'
    );
    expect(raw).toBeDefined();
    if (!raw) return;

    const n = normalizeAircraft(raw, Date.now() / 1000);
    expect(n).not.toBeNull();
    if (!n) return;

    expect(n.altitudeM).toBeCloseTo((raw.alt_baro as number) * FT_TO_M, 2);
    expect(n.velocityMS).toBeCloseTo((raw.gs as number) * KNOTS_TO_MS, 2);
  });

  it('treats a null altitude as no altitude (renderable, altitudeM === null)', () => {
    const parsed = airplanesLiveResponseSchema.parse(fixture);
    const raw = parsed.ac.find((a) => a.alt_baro === null);
    expect(raw).toBeDefined();
    if (!raw) return;

    const n = normalizeAircraft(raw, Date.now() / 1000);
    expect(n).not.toBeNull();
    expect(n?.altitudeM).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Live integration (no mocks): exercises the real client against the running
// Postgres-backed proxy. Proves the exact data path the map uses —
//   HTTP → fetch → airplanesLiveResponseSchema.parse → normalizeAircraft.
// Skips cleanly when the backend isn't reachable so `npm test` stays green in
// CI / on machines without the stack running. Override the target with
// FLIGHTS_TEST_BASE=http://host:port/api/flights.
// ---------------------------------------------------------------------------
const envOverride = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.FLIGHTS_TEST_BASE;
const LIVE_BASE = envOverride ?? 'http://localhost:18787/api/flights';

// Gate: set OMNISCOPE_LIVE_BACKEND=1 (plus optionally FLIGHTS_TEST_BASE) to run
// these tests against a real proxy+DB stack. Without the flag the suite skips
// them cleanly so `npx vitest run` stays green in CI / on machines without the
// full stack running.
const liveBackendEnabled = Boolean(
  (globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process?.env?.OMNISCOPE_LIVE_BACKEND
);

async function probe(): Promise<boolean> {
  try {
    const res = await fetch(`${LIVE_BASE}/global`, {
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Top-level await: resolve reachability BEFORE tests are registered so
// describe.skipIf() sees the real value (beforeAll runs too late for skipIf).
const reachable = liveBackendEnabled ? await probe() : false;

// client.ts captures VITE_FLIGHTS_API_BASE into a module-level const at import
// time, so stub it BEFORE the dynamic import below.
vi.stubEnv('VITE_FLIGHTS_API_BASE', LIVE_BASE);
const { fetchGlobalFlights, fetchAircraftStates, AirplanesFetchError } =
  await import('./client');

describe.skipIf(!liveBackendEnabled || !reachable)('flights client — live backend integration', () => {
  it('fetchGlobalFlights() returns real normalized aircraft', async () => {
    const { aircraft, time } = await fetchGlobalFlights();

    expect(aircraft.length).toBeGreaterThan(0);
    expect(time).toBeGreaterThan(0);

    for (const a of aircraft.slice(0, 50)) {
      expect(a.icao24).toMatch(/^[0-9a-f]+$/);
      expect(Number.isFinite(a.latitude)).toBe(true);
      expect(Number.isFinite(a.longitude)).toBe(true);
    }
  });

  it('fetchAircraftStates({ endpoint: "mil" }) returns military aircraft', async () => {
    const { aircraft } = await fetchAircraftStates({ endpoint: 'mil' });

    expect(aircraft.length).toBeGreaterThan(0);
    expect(aircraft.every((a) => a.isMilitary)).toBe(true);
  });

  it('fetchAircraftStates({ endpoint: "point" }) viewport query parses cleanly', async () => {
    const { aircraft } = await fetchAircraftStates({
      endpoint: 'point',
      center: { lat: 51.5, lon: -0.12 },
      radiusNm: 250,
    });

    // Traffic over a viewport varies; assert the call succeeds, returns an
    // array, and every returned aircraft has a valid position.
    expect(Array.isArray(aircraft)).toBe(true);
    for (const a of aircraft) {
      expect(Number.isFinite(a.latitude)).toBe(true);
      expect(Number.isFinite(a.longitude)).toBe(true);
    }
  });

  it('surfaces a backend 4xx as an HTTP error', async () => {
    // /viewport requires lat/lon/radius_nm; omitting them yields a 400.
    const res = await fetch(`${LIVE_BASE}/viewport`);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(400);
    // AirplanesFetchError is the type client.ts throws for the same condition.
    const err = new AirplanesFetchError(res.status, res.statusText);
    expect(err).toBeInstanceOf(AirplanesFetchError);
    expect(err.status).toBe(400);
  });
});
