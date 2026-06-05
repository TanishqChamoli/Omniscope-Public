// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  parseLastUpdate,
  extractFileTimestamp,
  previousSlotUrl,
  parseGdeltCsv,
} from '../gdeltCollector.mjs';

// ---------------------------------------------------------------------------
// Real GDELT 2.0 fixture rows (verbatim, captured from a live
// data.gdeltproject.org/gdeltv2/*.export.CSV file — 61 tab-separated columns).
//
//   Row 0: GLOBALEVENTID=1306774041, ROOT=19, QUAD=4, MENTIONS=4  → PASS
//   Row 1: GLOBALEVENTID=1306774042, ROOT=19, QUAD=4, MENTIONS=6  → PASS
//   Row 2: GLOBALEVENTID=1306774037, ROOT=04, QUAD=1, MENTIONS=10 → EXCLUDED
//          (root code 4 < 10 — cooperative, not in the conflict window)
// ---------------------------------------------------------------------------

const ROW_PASS_A =
  '1306774041\t20260501\t202605\t2026\t2026.3315\tJUD\tSUPREME COURT\t\t\t\t\t\tJUD\t\t\tUSA\tLOUISIANA\tUSA\t\t\t\t\t\t\t\t1\t190\t190\t19\t4\t-10.0\t4\t1\t4\t-1.56087408949012\t3\tPalm Springs, California, United States\tUS\tUSCA\tCA065\t33.8303\t-116.545\t1652768\t3\tPalm Springs, California, United States\tUS\tUSCA\t\t33.8303\t-116.545\t1652768\t3\tPalm Springs, California, United States\tUS\tUSCA\t\t33.8303\t-116.545\t1652768\t20260531153000\thttps://www.sandiegouniontribune.com/2026/05/31/in-a-high-stakes-race-for-congress-democrats-vie-to-take-on-a-well-known-republican-in-north-county/';

const ROW_PASS_B =
  '1306774042\t20260501\t202605\t2026\t2026.3315\tJUD\tSUPREME COURT\t\t\t\t\t\tJUD\t\t\tUSA\tLOUISIANA\tUSA\t\t\t\t\t\t\t\t1\t190\t190\t19\t4\t-10.0\t6\t1\t6\t-1.56087408949012\t3\tRiverside County, California, United States\tUS\tUSCA\tCA065\t33.7334\t-116.051\t277297\t3\tRiverside County, California, United States\tUS\tUSCA\t\t33.7334\t-116.051\t277297\t3\tRiverside County, California, United States\tUS\tUSCA\t\t33.7334\t-116.051\t277297\t20260531153000\thttps://www.sandiegouniontribune.com/2026/05/31/in-a-high-stakes-race-for-congress-democrats-vie-to-take-on-a-well-known-republican-in-north-county/';

const ROW_EXCLUDED_COOPERATIVE =
  '1306774037\t20250531\t202505\t2025\t2025.4137\tGBR\tUNITED KINGDOM\tGBR\t\t\t\t\t\t\t\tMED\tMEDIA\t\t\t\t\t\tMED\t\t\t1\t042\t042\t04\t1\t1.9\t10\t1\t10\t-5.32212885154062\t1\tUnited Kingdom\tUK\tUK\t\t54\t-4\tUK\t1\tUnited Kingdom\tUK\tUK\t\t54\t-4\tUK\t1\tUnited Kingdom\tUK\tUK\t\t54\t-4\tUK\t20260531153000\thttps://www.express.co.uk/news/uk/2211689/facebook-instagram-owner-multibillion-scams';

// ---------------------------------------------------------------------------
// parseLastUpdate — extract the export.CSV.zip URL from lastupdate.txt
// ---------------------------------------------------------------------------

describe('parseLastUpdate — export URL extraction', () => {
  const SAMPLE = [
    '40356 3deae7a69a8bb89bff296a42c46fdc52 http://data.gdeltproject.org/gdeltv2/20260531153000.export.CSV.zip',
    '54517 41c6e01e0a86ba84bf7ad79949cfdd38 http://data.gdeltproject.org/gdeltv2/20260531153000.mentions.CSV.zip',
    '3003906 4ec8e5daddd5e83129646407c932d823 http://data.gdeltproject.org/gdeltv2/20260531153000.gkg.csv.zip',
  ].join('\n');

  it('returns the export.CSV.zip URL from the first line', () => {
    expect(parseLastUpdate(SAMPLE)).toBe(
      'http://data.gdeltproject.org/gdeltv2/20260531153000.export.CSV.zip',
    );
  });

  it('finds the export URL even if it is not the first line', () => {
    const reordered = [
      '54517 41c6e01e0a86ba84bf7ad79949cfdd38 http://data.gdeltproject.org/gdeltv2/20260531153000.mentions.CSV.zip',
      '40356 3deae7a69a8bb89bff296a42c46fdc52 http://data.gdeltproject.org/gdeltv2/20260531153000.export.CSV.zip',
    ].join('\n');
    expect(parseLastUpdate(reordered)).toBe(
      'http://data.gdeltproject.org/gdeltv2/20260531153000.export.CSV.zip',
    );
  });

  it('returns null for empty / malformed input', () => {
    expect(parseLastUpdate('')).toBeNull();
    expect(parseLastUpdate(null)).toBeNull();
    expect(parseLastUpdate(undefined)).toBeNull();
    expect(parseLastUpdate('no urls here at all')).toBeNull();
  });

  it('does not mistake mentions/gkg URLs for the export URL', () => {
    const noExport = [
      '54517 41c6e01e0a86ba84bf7ad79949cfdd38 http://data.gdeltproject.org/gdeltv2/20260531153000.mentions.CSV.zip',
      '3003906 4ec8e5daddd5e83129646407c932d823 http://data.gdeltproject.org/gdeltv2/20260531153000.gkg.csv.zip',
    ].join('\n');
    expect(parseLastUpdate(noExport)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// extractFileTimestamp — pull the 14-digit timestamp from the export URL
// ---------------------------------------------------------------------------

describe('extractFileTimestamp — file rotation key', () => {
  it('extracts the YYYYMMDDHHMMSS stamp', () => {
    expect(
      extractFileTimestamp('http://data.gdeltproject.org/gdeltv2/20260531153000.export.CSV.zip'),
    ).toBe('20260531153000');
  });

  it('returns null when no stamp is present', () => {
    expect(extractFileTimestamp('http://example.com/foo.zip')).toBeNull();
    expect(extractFileTimestamp(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// previousSlotUrl — fall back to the prior 15-minute slot when the newest 404s
// ---------------------------------------------------------------------------

describe('previousSlotUrl — 15-minute slot fallback', () => {
  const u = (ts) => `http://data.gdeltproject.org/gdeltv2/${ts}.export.CSV.zip`;

  it('steps back one 15-minute slot within the hour', () => {
    expect(previousSlotUrl(u('20260531161500'))).toBe(u('20260531160000'));
    expect(previousSlotUrl(u('20260531154500'))).toBe(u('20260531153000'));
  });

  it('rolls back across an hour boundary (:00 → previous :45)', () => {
    expect(previousSlotUrl(u('20260531160000'))).toBe(u('20260531154500'));
  });

  it('rolls back across a day boundary (midnight → previous 23:45)', () => {
    expect(previousSlotUrl(u('20260601000000'))).toBe(u('20260531234500'));
  });

  it('rolls back across a month/year boundary', () => {
    expect(previousSlotUrl(u('20260301000000'))).toBe(u('20260228234500')); // 2026 not a leap year
    expect(previousSlotUrl(u('20260101000000'))).toBe(u('20251231234500'));
  });

  it('returns null for URLs without a parseable timestamp', () => {
    expect(previousSlotUrl('http://example.com/foo.zip')).toBeNull();
    expect(previousSlotUrl(null)).toBeNull();
    expect(previousSlotUrl(undefined)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parseGdeltCsv — parse + filter a real GDELT export CSV body
// ---------------------------------------------------------------------------

describe('parseGdeltCsv — parse + filter real GDELT 2.0 rows', () => {
  it('keeps the two conflict events and drops the cooperative one', () => {
    const csv = [ROW_PASS_A, ROW_PASS_B, ROW_EXCLUDED_COOPERATIVE].join('\n');
    const events = parseGdeltCsv(csv);
    expect(events).toHaveLength(2);
    expect(events.map((e) => e.eventId)).toEqual(['1306774041', '1306774042']);
    // The cooperative (root 04) row must not appear.
    expect(events.some((e) => e.eventId === '1306774037')).toBe(false);
  });

  it('extracts the correct GDELT 2.0 column values (no index drift)', () => {
    const [a] = parseGdeltCsv(ROW_PASS_A);
    expect(a).toMatchObject({
      eventId: '1306774041',
      sqldate: 20260501,
      actor1: 'SUPREME COURT',
      eventRootCode: 19,
      quadClass: 4,
      goldstein: -10.0,
      numMentions: 4,
      geoFullname: 'Palm Springs, California, United States',
      lat: 33.8303,
      lon: -116.545,
      sourceUrl:
        'https://www.sandiegouniontribune.com/2026/05/31/in-a-high-stakes-race-for-congress-democrats-vie-to-take-on-a-well-known-republican-in-north-county/',
    });
    expect(a.avgTone).toBeCloseTo(-1.5608, 3);
  });

  it('drops rows below the EventRootCode window (< 10)', () => {
    expect(parseGdeltCsv(ROW_EXCLUDED_COOPERATIVE)).toHaveLength(0);
  });

  it('drops rows with fewer than MIN_MENTIONS (2) mentions', () => {
    // Same as PASS_A but NUMMENTIONS (col 31) = 1.
    const oneMention = ROW_PASS_A.replace(
      '\t19\t4\t-10.0\t4\t1\t4\t',
      '\t19\t4\t-10.0\t1\t1\t1\t',
    );
    expect(parseGdeltCsv(oneMention)).toHaveLength(0);
  });

  it('drops rows whose ActionGeo_Type is 0 (no geolocation)', () => {
    const cols = ROW_PASS_A.split('\t');
    cols[51] = '0'; // ACTIONGEO_TYPE
    expect(parseGdeltCsv(cols.join('\t'))).toHaveLength(0);
  });

  it('drops rows at the null island (0,0)', () => {
    const cols = ROW_PASS_A.split('\t');
    cols[56] = '0'; // ACTIONGEO_LAT
    cols[57] = '0'; // ACTIONGEO_LONG
    expect(parseGdeltCsv(cols.join('\t'))).toHaveLength(0);
  });

  it('drops rows with non-numeric coordinates (wrong-index guard)', () => {
    // If we accidentally read the country-code column as lat, parseFloat -> NaN.
    const cols = ROW_PASS_A.split('\t');
    cols[56] = 'US'; // a 2-letter country code, not a coordinate
    expect(parseGdeltCsv(cols.join('\t'))).toHaveLength(0);
  });

  it('dedupes repeated GLOBALEVENTID within a single batch', () => {
    const csv = [ROW_PASS_A, ROW_PASS_A, ROW_PASS_B].join('\n');
    const events = parseGdeltCsv(csv);
    expect(events).toHaveLength(2);
  });

  it('tolerates trailing \\r (CRLF) and blank lines', () => {
    const csv = [`${ROW_PASS_A}\r`, '', `${ROW_PASS_B}\r`, ''].join('\n');
    expect(parseGdeltCsv(csv)).toHaveLength(2);
  });

  it('skips short / truncated rows that cannot reach SOURCEURL', () => {
    expect(parseGdeltCsv('1306774041\t20260501\t202605\tnot\tenough\tcolumns')).toHaveLength(0);
  });

  it('returns [] for empty / non-string input', () => {
    expect(parseGdeltCsv('')).toEqual([]);
    expect(parseGdeltCsv(null)).toEqual([]);
    expect(parseGdeltCsv(undefined)).toEqual([]);
  });
});
