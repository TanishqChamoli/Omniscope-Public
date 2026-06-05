import { describe, it, expect } from 'vitest';
import {
  parseLaunchesResponse,
  categorizeStatus,
  statusMeta,
  formatCountdown,
  isUpcoming,
  LAUNCH_STATUS_META,
  type LaunchStatusCategory,
} from './types';

// A fixed "now" so countdown assertions are deterministic.
const NOW = Date.parse('2026-06-01T00:00:00Z');

// Fixture modeled on the proxy's normalized `/api/launches` output: the compact
// shape proxy/launches.mjs#normalizeLaunch emits (id, name, netIso, status,
// padLat/padLon, padName, provider, mission*, orbit, image). Mix of upcoming
// (Go / TBD) and a past success, plus two intentionally-invalid rows.
const LAUNCHES_FIXTURE = {
  launches: [
    {
      id: 'cfff5e89-af2e-46b1-9446-7b0f18de4ef7',
      name: 'Falcon 9 Block 5 | Starlink Group 10-43',
      netIso: '2026-06-03T04:30:00.000Z', // ~2d 4h after NOW
      status: { name: 'Go for Launch', abbrev: 'Go' },
      padLat: 28.5618571,
      padLon: -80.577366,
      padName: 'Space Launch Complex 40',
      provider: 'SpaceX',
      missionName: 'Starlink Group 10-43',
      missionType: 'Communications',
      orbit: 'Low Earth Orbit',
      image: 'https://example.com/falcon9.jpg',
    },
    {
      id: 'a1b2c3d4-0000-0000-0000-000000000002',
      name: 'Ariane 6 | Inaugural Flight',
      netIso: '2026-06-15T12:00:00.000Z',
      status: { name: 'To Be Determined', abbrev: 'TBD' },
      padLat: 5.239,
      padLon: -52.768,
      padName: 'Ariane Launch Area 4',
      provider: 'Arianespace',
      missionName: null,
      missionType: 'Test Flight',
      orbit: 'Geostationary Transfer Orbit',
      image: null,
    },
    {
      id: 'a1b2c3d4-0000-0000-0000-000000000003',
      name: 'Electron | The Cluster Is Out There',
      netIso: '2026-05-31T21:00:00.000Z', // 3h before NOW → past
      status: { name: 'Launch Successful', abbrev: 'Success' },
      padLat: -39.2615,
      padLon: 177.865,
      padName: 'Rocket Lab Launch Complex 1',
      provider: 'Rocket Lab',
      missionName: 'The Cluster Is Out There',
      missionType: 'Communications',
      orbit: 'Sun-Synchronous Orbit',
      image: 'https://example.com/electron.png',
    },
    // Invalid: no usable pad coordinate → dropped by the normalizer.
    {
      id: 'a1b2c3d4-0000-0000-0000-000000000004',
      name: 'Mystery Launch',
      netIso: null,
      status: { name: null, abbrev: null },
      padLat: null,
      padLon: null,
      padName: null,
      provider: null,
      missionName: null,
      missionType: null,
      orbit: null,
      image: null,
    },
    // Invalid: missing id (schema-invalid) → dropped.
    {
      name: 'No-ID Launch',
      netIso: '2026-07-01T00:00:00.000Z',
      status: { name: 'Go', abbrev: 'Go' },
      padLat: 0,
      padLon: 0,
    },
  ],
  fetchedAt: NOW,
};

describe('parseLaunchesResponse', () => {
  const launches = parseLaunchesResponse(LAUNCHES_FIXTURE);

  it('keeps only the valid, placeable launches (drops missing-coord and missing-id rows)', () => {
    expect(launches.map((l) => l.id)).toEqual([
      'cfff5e89-af2e-46b1-9446-7b0f18de4ef7',
      'a1b2c3d4-0000-0000-0000-000000000002',
      'a1b2c3d4-0000-0000-0000-000000000003',
    ]);
  });

  it('derives netMs from netIso', () => {
    expect(launches[0]?.netMs).toBe(Date.parse('2026-06-03T04:30:00.000Z'));
    expect(launches[2]?.netMs).toBe(Date.parse('2026-05-31T21:00:00.000Z'));
  });

  it('derives statusCategory from the raw status abbrev', () => {
    expect(launches[0]?.statusCategory).toBe('go');
    expect(launches[1]?.statusCategory).toBe('tbd');
    expect(launches[2]?.statusCategory).toBe('success');
  });

  it('preserves the descriptive fields used by the inspector', () => {
    const falcon = launches[0]!;
    expect(falcon.provider).toBe('SpaceX');
    expect(falcon.padName).toBe('Space Launch Complex 40');
    expect(falcon.missionType).toBe('Communications');
    expect(falcon.orbit).toBe('Low Earth Orbit');
    expect(falcon.image).toBe('https://example.com/falcon9.jpg');
  });

  it('coerces a null/empty mission gracefully', () => {
    expect(launches[1]?.missionName).toBeNull();
    expect(launches[1]?.image).toBeNull();
  });

  it('defaults a missing launches array to empty', () => {
    expect(parseLaunchesResponse({ fetchedAt: null })).toEqual([]);
    expect(parseLaunchesResponse({ launches: [] })).toEqual([]);
  });

  it('throws on a structurally invalid envelope', () => {
    expect(() => parseLaunchesResponse({ launches: 'not-an-array' })).toThrow();
  });
});

describe('categorizeStatus', () => {
  const cases: Array<[string | null, string | null, LaunchStatusCategory]> = [
    ['Go', 'Go for Launch', 'go'],
    ['TBD', 'To Be Determined', 'tbd'],
    ['TBC', 'To Be Confirmed', 'tbd'],
    ['Hold', 'On Hold', 'tbd'],
    ['Success', 'Launch Successful', 'success'],
    ['Failure', 'Launch Failure', 'failure'],
    ['Partial Failure', 'Partial Failure', 'failure'],
    ['In Flight', 'Launch in Flight', 'inflight'],
    [null, null, 'other'],
    ['Weird', 'Something Else', 'other'],
  ];

  it.each(cases)('categorizes abbrev=%s name=%s → %s', (abbrev, name, expected) => {
    expect(categorizeStatus(abbrev, name)).toBe(expected);
  });

  it('falls back to the name when abbrev is absent', () => {
    expect(categorizeStatus(null, 'Go for Launch')).toBe('go');
    expect(categorizeStatus(null, 'Launch Failure')).toBe('failure');
  });
});

describe('statusMeta', () => {
  it('returns the expected colour per category', () => {
    expect(statusMeta('go').color).toBe('#22c55e');
    expect(statusMeta('tbd').color).toBe('#f59e0b');
    expect(statusMeta('success').color).toBe('#9ca3af');
    expect(statusMeta('failure').color).toBe('#ef4444');
    expect(statusMeta('inflight').color).toBe('#22d3ee');
    expect(statusMeta('other').color).toBe('#cbd5e1');
  });

  it('every category has a label and the legend lists each once', () => {
    const categories = LAUNCH_STATUS_META.map((m) => m.category);
    expect(new Set(categories).size).toBe(categories.length);
    for (const meta of LAUNCH_STATUS_META) {
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.color).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });
});

describe('formatCountdown', () => {
  it('returns "Date TBD" for a null net', () => {
    expect(formatCountdown(null, NOW)).toBe('Date TBD');
  });

  it('shows the two largest units for upcoming launches', () => {
    expect(formatCountdown(NOW + 2 * 86_400_000 + 4 * 3_600_000, NOW)).toBe('T-2d 4h');
    expect(formatCountdown(NOW + 4 * 3_600_000 + 12 * 60_000, NOW)).toBe('T-4h 12m');
    expect(formatCountdown(NOW + 12 * 60_000 + 30_000, NOW)).toBe('T-12m 30s');
    expect(formatCountdown(NOW + 45_000, NOW)).toBe('T-45s');
  });

  it('shows a single coarse unit for past launches', () => {
    expect(formatCountdown(NOW - 3 * 3_600_000, NOW)).toBe('launched 3h ago');
    expect(formatCountdown(NOW - 2 * 86_400_000, NOW)).toBe('launched 2d ago');
    expect(formatCountdown(NOW - 5 * 60_000, NOW)).toBe('launched 5m ago');
    expect(formatCountdown(NOW - 10_000, NOW)).toBe('launched 10s ago');
  });

  it('treats T-0 as upcoming', () => {
    expect(formatCountdown(NOW, NOW)).toBe('T-0s');
  });
});

describe('isUpcoming', () => {
  it('treats a TBD (null) launch as upcoming', () => {
    expect(isUpcoming(null, NOW)).toBe(true);
  });

  it('is true at or after now, false before', () => {
    expect(isUpcoming(NOW, NOW)).toBe(true);
    expect(isUpcoming(NOW + 1000, NOW)).toBe(true);
    expect(isUpcoming(NOW - 1000, NOW)).toBe(false);
  });
});
