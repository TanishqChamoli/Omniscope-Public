import { describe, it, expect } from 'vitest';
import {
  parseNwsResponse,
  filterBySeverity,
  extractRings,
  SEVERITY_META,
  SEVERITY_RANK,
  type NwsAlert,
} from './types';

// Fixture modeled on a real NWS `/alerts/active` GeoJSON response:
// a polygon Tornado Warning (Extreme), a null-geometry Heat Advisory
// (zone-based, Minor), and a MultiPolygon Flood Warning (Severe).
const NWS_FIXTURE = {
  type: 'FeatureCollection',
  features: [
    {
      id: 'https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.tornado',
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [[[-97.5, 35.4], [-97.1, 35.4], [-97.1, 35.7], [-97.5, 35.7], [-97.5, 35.4]]],
      },
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.tornado',
        areaDesc: 'Oklahoma; Cleveland',
        event: 'Tornado Warning',
        severity: 'Extreme',
        headline: 'Tornado Warning issued May 30 for Oklahoma County',
        description: 'A confirmed tornado was located near downtown...',
        effective: '2026-05-30T21:00:00-05:00',
        expires: '2026-05-30T21:45:00-05:00',
        status: 'Actual',
        messageType: 'Alert',
        urgency: 'Immediate',
        certainty: 'Observed',
      },
    },
    {
      id: 'https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.heat',
      type: 'Feature',
      geometry: null,
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.heat',
        areaDesc: 'Wise; Denton; Tarrant',
        event: 'Heat Advisory',
        severity: 'Minor',
        headline: 'Heat Advisory in effect',
        description: 'Hot temperatures expected...',
        effective: '2026-05-30T12:00:00-05:00',
        expires: '2026-05-30T20:00:00-05:00',
        status: 'Actual',
        messageType: 'Alert',
        urgency: 'Expected',
        certainty: 'Likely',
      },
    },
    {
      id: 'https://api.weather.gov/alerts/urn:oid:2.49.0.1.840.0.flood',
      type: 'Feature',
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [[[-90.5, 38.4], [-90.1, 38.4], [-90.1, 38.7], [-90.5, 38.7], [-90.5, 38.4]]],
          [[[-91.5, 39.4], [-91.1, 39.4], [-91.1, 39.7], [-91.5, 39.7], [-91.5, 39.4]]],
        ],
      },
      properties: {
        id: 'urn:oid:2.49.0.1.840.0.flood',
        areaDesc: 'St. Louis; St. Charles',
        event: 'Flood Warning',
        severity: 'Severe',
        headline: 'Flood Warning issued',
        description: 'Rising river levels...',
        effective: '2026-05-30T10:00:00-05:00',
        expires: '2026-05-31T10:00:00-05:00',
        status: 'Actual',
        messageType: 'Alert',
        urgency: 'Expected',
        certainty: 'Likely',
      },
    },
  ],
};

describe('parseNwsResponse', () => {
  it('parses the fixture into three normalized alerts', () => {
    const alerts = parseNwsResponse(NWS_FIXTURE);
    expect(alerts).toHaveLength(3);
  });

  it('extracts a single ring from a Polygon alert', () => {
    const alerts = parseNwsResponse(NWS_FIXTURE);
    const tornado = alerts.find((a) => a.id === 'urn:oid:2.49.0.1.840.0.tornado')!;
    expect(tornado.severity).toBe('Extreme');
    expect(tornado.rings).toHaveLength(1);
    // flat [lon, lat, …] — 5 vertices → 10 numbers
    expect(tornado.rings[0]).toHaveLength(10);
    expect(tornado.event).toBe('Tornado Warning');
    expect(tornado.expires).toBeInstanceOf(Date);
  });

  it('retains a zone-based alert with no geometry as empty rings', () => {
    const alerts = parseNwsResponse(NWS_FIXTURE);
    const heat = alerts.find((a) => a.id === 'urn:oid:2.49.0.1.840.0.heat')!;
    expect(heat.severity).toBe('Minor');
    expect(heat.rings).toHaveLength(0);
  });

  it('extracts one ring per sub-polygon from a MultiPolygon alert', () => {
    const alerts = parseNwsResponse(NWS_FIXTURE);
    const flood = alerts.find((a) => a.id === 'urn:oid:2.49.0.1.840.0.flood')!;
    expect(flood.severity).toBe('Severe');
    expect(flood.rings).toHaveLength(2);
  });

  it('normalizes unknown severity strings to "Unknown"', () => {
    const alerts = parseNwsResponse({
      features: [
        {
          id: 'x',
          geometry: null,
          properties: { id: 'x', event: 'Special Weather Statement', severity: 'Bogus' },
        },
      ],
    });
    expect(alerts[0]!.severity).toBe('Unknown');
  });

  it('drops features without any id', () => {
    const alerts = parseNwsResponse({
      features: [{ geometry: null, properties: { event: 'No ID' } }],
    });
    expect(alerts).toHaveLength(0);
  });

  it('throws on a structurally invalid envelope', () => {
    expect(() => parseNwsResponse({ nope: true })).toThrow();
  });
});

describe('extractRings', () => {
  it('returns [] for null geometry', () => {
    expect(extractRings(null)).toEqual([]);
  });

  it('returns [] for a Point geometry (not renderable as a polygon)', () => {
    expect(extractRings({ type: 'Point', coordinates: [10, 20] })).toEqual([]);
  });

  it('drops a degenerate ring with fewer than 3 vertices', () => {
    expect(extractRings({ type: 'Polygon', coordinates: [[[0, 0], [1, 1]]] })).toEqual([]);
  });
});

describe('filterBySeverity', () => {
  const alerts = [
    { id: 'a', severity: 'Extreme' },
    { id: 'b', severity: 'Severe' },
    { id: 'c', severity: 'Moderate' },
    { id: 'd', severity: 'Minor' },
    { id: 'e', severity: 'Unknown' },
  ] as NwsAlert[];

  it('returns everything for "all"', () => {
    expect(filterBySeverity(alerts, 'all')).toHaveLength(5);
  });

  it('includes only alerts at or above the threshold', () => {
    expect(filterBySeverity(alerts, 'Severe').map((a) => a.id)).toEqual(['a', 'b']);
    expect(filterBySeverity(alerts, 'Moderate').map((a) => a.id)).toEqual(['a', 'b', 'c']);
  });

  it('Extreme threshold keeps only Extreme', () => {
    expect(filterBySeverity(alerts, 'Extreme').map((a) => a.id)).toEqual(['a']);
  });
});

describe('severity metadata', () => {
  it('ranks severities most → least severe', () => {
    expect(SEVERITY_RANK.Extreme).toBeGreaterThan(SEVERITY_RANK.Severe);
    expect(SEVERITY_RANK.Severe).toBeGreaterThan(SEVERITY_RANK.Moderate);
    expect(SEVERITY_RANK.Moderate).toBeGreaterThan(SEVERITY_RANK.Minor);
    expect(SEVERITY_RANK.Minor).toBeGreaterThan(SEVERITY_RANK.Unknown);
  });

  it('provides a label + hex color for every severity', () => {
    for (const sev of ['Extreme', 'Severe', 'Moderate', 'Minor', 'Unknown'] as const) {
      expect(SEVERITY_META[sev].label).toBeTruthy();
      expect(SEVERITY_META[sev].color).toMatch(/^#/);
    }
  });
});
