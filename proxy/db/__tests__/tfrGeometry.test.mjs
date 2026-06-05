// @vitest-environment node
//
// Tests for proxy/tfrGeometry.mjs — the pure helpers that turn a FAA TFR
// detail XML body into a renderable GeoJSON Polygon. The list endpoint
// (`exportTfrList`) carries no coordinates, so without these helpers every
// active TFR shows up on the map as 0/N. NO mocks: all tests exercise REAL
// helper code with REAL-shaped fixtures captured from the live feed.

import { describe, expect, it } from 'vitest';

import {
  parseGeoCoord,
  circlePolygon,
  parseTfrDetailXml,
  tfrDetailUrl,
  nmToMeters,
} from '../../tfrGeometry.mjs';

// ---------------------------------------------------------------------------
// REAL-shaped detail XML fixture, captured from the live FAA endpoint
// (https://tfr.faa.gov/download/detail_6_5042.xml on 2026-06-02).
// Trimmed to the geometry-bearing nodes only — the parser ignores everything
// else, so the rest of the doc is not load-bearing.
//
// Note the two coexisting shapes the parser must navigate:
//   1. A 37-vertex `<abdMergedArea>` polygon-approximation of the circle (the
//      FAA pre-computes this so a polygon renderer doesn't have to draw an arc).
//   2. A separate `<aseShapes>` `<Avx><codeType>CIR>` with center + 3 NM radius —
//      the canonical circle definition. We use mergedArea first; the CIR is the
//      fallback path tested via FIXTURE_CIRCLE_ONLY below.
// ---------------------------------------------------------------------------

const FIXTURE_DETAIL_LONGVIEW = `<?xml version="1.0"?>
<XNOTAM-Update>
  <Group><Add><Not>
    <NotUid><txtLocalName>6/5042</txtLocalName></NotUid>
    <TfrNot>
      <TFRAreaGroup>
        <abdMergedArea>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.1805401N</geoLat><geoLong>122.98416667W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.17978004N</geoLat><geoLong>122.97167135W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.17752303N</geoLat><geoLong>122.9595567W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.17383781N</geoLat><geoLong>122.9481917W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.16883663N</geoLat><geoLong>122.93792233W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.16267178N</geoLat><geoLong>122.92906096W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.15553092N</geoLat><geoLong>122.92187685W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.14763135N</geoLat><geoLong>122.91658792W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.13921338N</geoLat><geoLong>122.91335422W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.13053295N</geoLat><geoLong>122.91227312W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.12185386N</geoLat><geoLong>122.91337646W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.11343978N</geoLat><geoLong>122.91662972W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.10554617N</geoLat><geoLong>122.92193317W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.09841262N</geoLat><geoLong>122.92912501W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.09225554N</geoLat><geoLong>122.93798637W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.08726167N</geoLat><geoLong>122.94824802W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.08358241N</geoLat><geoLong>122.9595985W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.08132928N</geoLat><geoLong>122.97169359W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.08057057N</geoLat><geoLong>122.98416667W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.08132928N</geoLat><geoLong>122.99663974W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.08358241N</geoLat><geoLong>123.00873483W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.08726167N</geoLat><geoLong>123.02008531W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.09225554N</geoLat><geoLong>123.03034696W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.09841262N</geoLat><geoLong>123.03920833W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.10554617N</geoLat><geoLong>123.04640016W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.11343978N</geoLat><geoLong>123.05170361W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.12185386N</geoLat><geoLong>123.05495687W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.13053295N</geoLat><geoLong>123.05606021W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.13921338N</geoLat><geoLong>123.05497911W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.14763135N</geoLat><geoLong>123.05174541W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.15553092N</geoLat><geoLong>123.04645649W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.16267178N</geoLat><geoLong>123.03927237W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.16883663N</geoLat><geoLong>123.03041101W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.17383781N</geoLat><geoLong>123.02014164W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.17752303N</geoLat><geoLong>123.00877664W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.17978004N</geoLat><geoLong>122.99666199W</geoLong></Avx>
          <Avx><codeDatum>WGE</codeDatum><codeType>GRC</codeType><geoLat>46.1805401N</geoLat><geoLong>122.98416667W</geoLong></Avx>
        </abdMergedArea>
        <aseShapes>
          <Abd>
            <Avx>
              <codeType>CIR</codeType>
              <geoLat>46.13055556N</geoLat>
              <geoLong>122.98416667W</geoLong>
              <codeDatum>WGE</codeDatum>
              <valRadiusArc>3.0</valRadiusArc>
              <uomRadiusArc>NM</uomRadiusArc>
            </Avx>
          </Abd>
        </aseShapes>
      </TFRAreaGroup>
    </TfrNot>
  </Not></Add></Group>
</XNOTAM-Update>`;

/**
 * A trimmed detail-XML variant where the only geometry is a CIR Avx (no
 * `<abdMergedArea>` block). Exercises the circle FALLBACK path the parser
 * takes when the FAA hasn't pre-merged a polygon — happens for some recently-
 * issued circular TFRs.
 */
const FIXTURE_CIRCLE_ONLY = `<?xml version="1.0"?>
<XNOTAM-Update>
  <Group><Add><Not>
    <TfrNot><TFRAreaGroup>
      <aseShapes><Abd>
        <Avx>
          <codeType>CIR</codeType>
          <geoLat>40.7128N</geoLat>
          <geoLong>74.0060W</geoLong>
          <valRadiusArc>5.0</valRadiusArc>
          <uomRadiusArc>NM</uomRadiusArc>
        </Avx>
      </Abd></aseShapes>
    </TFRAreaGroup></TfrNot>
  </Not></Add></Group>
</XNOTAM-Update>`;

/** A detail XML carrying NEITHER a merged polygon NOR a CIR — parser must return null. */
const FIXTURE_NO_GEOMETRY = `<?xml version="1.0"?>
<XNOTAM-Update><Group><Add><Not>
  <NotUid><txtLocalName>6/0001</txtLocalName></NotUid>
</Not></Add></Group></XNOTAM-Update>`;

// ---------------------------------------------------------------------------
// tfrDetailUrl
// ---------------------------------------------------------------------------

describe('tfrDetailUrl', () => {
  it('encodes "/" as "_" in the file name (FAA URL convention)', () => {
    expect(tfrDetailUrl('6/5042')).toBe('https://tfr.faa.gov/download/detail_6_5042.xml');
    expect(tfrDetailUrl('6/4811')).toBe('https://tfr.faa.gov/download/detail_6_4811.xml');
  });

  it('coerces non-string ids defensively', () => {
    // Defensive — the collector always passes a string, but a stray number
    // shouldn't crash the URL builder.
    expect(tfrDetailUrl(1234)).toBe('https://tfr.faa.gov/download/detail_1234.xml');
  });
});

// ---------------------------------------------------------------------------
// nmToMeters
// ---------------------------------------------------------------------------

describe('nmToMeters', () => {
  it('uses the exact 1 NM = 1852 m conversion', () => {
    expect(nmToMeters(1)).toBe(1852);
    expect(nmToMeters(3)).toBe(5556);
    expect(nmToMeters(0)).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// parseGeoCoord — DECIMAL + PACKED-DMS shapes, hemisphere sign, range guard
// ---------------------------------------------------------------------------

describe('parseGeoCoord', () => {
  it('parses decimal latitude with N suffix to a positive number', () => {
    expect(parseGeoCoord('46.1805401N')).toBeCloseTo(46.1805401, 6);
  });

  it('parses decimal longitude with W suffix to a NEGATIVE number', () => {
    expect(parseGeoCoord('122.98416667W')).toBeCloseTo(-122.98416667, 6);
  });

  it('parses S suffix as negative latitude', () => {
    expect(parseGeoCoord('33.5S')).toBeCloseTo(-33.5, 6);
  });

  it('parses E suffix as positive longitude', () => {
    expect(parseGeoCoord('151.2E')).toBeCloseTo(151.2, 6);
  });

  it('parses packed DMS latitude (DDMMSS) — discriminated by abs > 180', () => {
    // 460750N = 46°07'50"N = 46 + 7/60 + 50/3600 ≈ 46.13056
    expect(parseGeoCoord('460750N')).toBeCloseTo(46 + 7 / 60 + 50 / 3600, 6);
  });

  it('parses packed DMS longitude (DDDMMSS) with W as negative', () => {
    // 1225903W = 122°59'03"W ≈ -122.98417
    expect(parseGeoCoord('1225903W')).toBeCloseTo(-(122 + 59 / 60 + 3 / 3600), 6);
  });

  it('rejects malformed input (no hemisphere, junk, empty)', () => {
    expect(parseGeoCoord('46.18')).toBeNull(); // missing hemisphere
    expect(parseGeoCoord('garbage')).toBeNull();
    expect(parseGeoCoord('')).toBeNull();
    expect(parseGeoCoord(null)).toBeNull();
    expect(parseGeoCoord(undefined)).toBeNull();
  });

  it('rejects out-of-range coordinates', () => {
    expect(parseGeoCoord('95N')).toBeNull(); // latitude > 90
    expect(parseGeoCoord('200E')).toBeNull(); // longitude > 180 in decimal mode
  });

  it('rejects packed DMS with invalid minutes/seconds', () => {
    expect(parseGeoCoord('466050N')).toBeNull(); // mm=60
    expect(parseGeoCoord('460760N')).toBeNull(); // ss=60
  });
});

// ---------------------------------------------------------------------------
// circlePolygon — closed ring, configured count, geodesic radius accuracy
// ---------------------------------------------------------------------------

describe('circlePolygon', () => {
  it('returns a closed ring of segments+1 vertices', () => {
    const ring = circlePolygon(0, 0, 10_000, 32);
    expect(ring).toHaveLength(33);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('clamps the segment count to >= 3 (a triangle is the smallest valid ring)', () => {
    const ring = circlePolygon(0, 0, 1000, 1);
    expect(ring.length).toBe(4); // 3 segments + closing vertex
  });

  it('every vertex lies approximately one radius from the center (haversine)', () => {
    const lat0 = 46.13;
    const lon0 = -122.98;
    const radius = 5556; // 3 NM
    const ring = circlePolygon(lon0, lat0, radius, 64);
    const R = 6371008.8;
    const toRad = (d) => (d * Math.PI) / 180;
    for (const [lon, lat] of ring) {
      const dLat = toRad(lat - lat0);
      const dLon = toRad(lon - lon0);
      const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat0)) * Math.cos(toRad(lat)) * Math.sin(dLon / 2) ** 2;
      const dist = 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
      // Spherical sampling is exact at vertices — within 1 metre of the radius.
      expect(Math.abs(dist - radius)).toBeLessThan(1);
    }
  });

  it('produces longitudes inside [-180, 180] for any center', () => {
    const ring = circlePolygon(179.5, 0, 50_000, 32); // straddles antimeridian
    for (const [lon] of ring) {
      expect(lon).toBeGreaterThanOrEqual(-180);
      expect(lon).toBeLessThanOrEqual(180);
    }
  });
});

// ---------------------------------------------------------------------------
// parseTfrDetailXml — primary mergedArea polygon path + circle fallback + miss
// ---------------------------------------------------------------------------

describe('parseTfrDetailXml — primary mergedArea polygon path', () => {
  it('extracts the 37-vertex mergedArea ring as a closed Polygon', () => {
    const out = parseTfrDetailXml(FIXTURE_DETAIL_LONGVIEW);
    expect(out).not.toBeNull();
    expect(out.source).toBe('polygon');
    expect(out.geometry.type).toBe('Polygon');

    const ring = out.geometry.coordinates[0];
    // Live fixture has 37 GRC vertices, last == first → 37 vertices.
    expect(ring.length).toBe(37);
    // GeoJSON convention: ring is closed (first == last by value).
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('produces vertices in [lon, lat] order (W = negative lon, N = positive lat)', () => {
    const out = parseTfrDetailXml(FIXTURE_DETAIL_LONGVIEW);
    const [lon, lat] = out.geometry.coordinates[0][0];
    expect(lon).toBeCloseTo(-122.98416667, 5); // W
    expect(lat).toBeCloseTo(46.1805401, 5); // N
  });

  it('skips a CIR Avx mixed inside the mergedArea (it is a circle marker, not a vertex)', () => {
    // The parser MUST treat <codeType>CIR</codeType> as a non-vertex inside
    // mergedArea: a CIR vertex isn't a boundary point, just a circle marker.
    const xml = `<XNOTAM><abdMergedArea>
      <Avx><codeType>GRC</codeType><geoLat>10N</geoLat><geoLong>20E</geoLong></Avx>
      <Avx><codeType>CIR</codeType><geoLat>99N</geoLat><geoLong>99E</geoLong></Avx>
      <Avx><codeType>GRC</codeType><geoLat>11N</geoLat><geoLong>21E</geoLong></Avx>
      <Avx><codeType>GRC</codeType><geoLat>12N</geoLat><geoLong>22E</geoLong></Avx>
    </abdMergedArea></XNOTAM>`;
    const out = parseTfrDetailXml(xml);
    expect(out.source).toBe('polygon');
    const ring = out.geometry.coordinates[0];
    // 3 GRC + 1 closing duplicate = 4. The CIR vertex would have been (99,99)
    // (way outside the [10..12] band), so its absence is observable.
    expect(ring.length).toBe(4);
    for (const [lon, lat] of ring) {
      expect(lon).toBeGreaterThanOrEqual(20);
      expect(lon).toBeLessThanOrEqual(22);
      expect(lat).toBeGreaterThanOrEqual(10);
      expect(lat).toBeLessThanOrEqual(12);
    }
  });
});

describe('parseTfrDetailXml — circle FALLBACK path (no mergedArea)', () => {
  it('extracts a 65-vertex closed ring circle approximation from a CIR Avx', () => {
    const out = parseTfrDetailXml(FIXTURE_CIRCLE_ONLY);
    expect(out).not.toBeNull();
    expect(out.source).toBe('circle');
    expect(out.geometry.type).toBe('Polygon');

    const ring = out.geometry.coordinates[0];
    expect(ring.length).toBe(65); // 64 segments + closing
    expect(ring[0]).toEqual(ring[ring.length - 1]);
  });

  it('centers the circle at the parsed lat/lon (W = negative lon)', () => {
    const out = parseTfrDetailXml(FIXTURE_CIRCLE_ONLY);
    const ring = out.geometry.coordinates[0];
    let avgLon = 0;
    let avgLat = 0;
    // Skip the closing duplicate vertex.
    const n = ring.length - 1;
    for (let i = 0; i < n; i++) {
      avgLon += ring[i][0];
      avgLat += ring[i][1];
    }
    avgLon /= n;
    avgLat /= n;
    // Center should be approximately (lon=-74.006, lat=40.7128) — the FIXTURE
    // values. A 5 NM ring averages to its center to within a fraction of a degree.
    expect(avgLon).toBeCloseTo(-74.006, 1);
    expect(avgLat).toBeCloseTo(40.7128, 1);
  });

  it('uses the NM radius unit by default and expands the ring to ~5 NM', () => {
    const out = parseTfrDetailXml(FIXTURE_CIRCLE_ONLY);
    const ring = out.geometry.coordinates[0];
    // Bounding-box latitude span should be roughly 2 × 5 NM in degrees:
    // 5 NM = 5 × 1852 m = 9260 m; 1 deg lat ≈ 111_320 m → ~0.0832 deg per radius.
    const lats = ring.map((v) => v[1]);
    const span = Math.max(...lats) - Math.min(...lats);
    expect(span).toBeGreaterThan(0.15); // > 2 × 0.075
    expect(span).toBeLessThan(0.20); // < 2 × 0.10
  });

  it('returns null when no mergedArea AND no CIR are present', () => {
    expect(parseTfrDetailXml(FIXTURE_NO_GEOMETRY)).toBeNull();
  });

  it('returns null for empty / non-string / shapeless input', () => {
    expect(parseTfrDetailXml('')).toBeNull();
    expect(parseTfrDetailXml(null)).toBeNull();
    expect(parseTfrDetailXml(undefined)).toBeNull();
    expect(parseTfrDetailXml(42)).toBeNull();
    expect(parseTfrDetailXml('<not>even xml')).toBeNull();
  });
});
