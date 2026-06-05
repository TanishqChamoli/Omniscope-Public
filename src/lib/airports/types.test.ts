import { describe, it, expect } from 'vitest';
import {
  parseAirportsCsv,
  classifyAirportType,
  airportCategory,
  airportCategoryColor,
  airportCategoryLabel,
  airportRank,
  airportTypeLabel,
  filterByCategories,
  AIRPORT_CATEGORY_ORDER,
  AIRPORT_CATEGORY_COLORS,
  AIRPORT_CATEGORY_LABELS,
  AIRPORT_CATEGORY_RANK,
  AIRPORT_DEFAULT_ENABLED_CATEGORIES,
  AIRPORT_TYPE_LABELS,
  type Airport,
  type AirportType,
  type AirportCategory,
} from './types';

// The exact OurAirports `airports.csv` header (19 columns). We resolve the
// handful we consume by name, so the extra columns + the canonical ordering
// exercise the name-based mapping. Columns:
// id,ident,type,name,latitude_deg,longitude_deg,elevation_ft,continent,
// iso_country,iso_region,municipality,scheduled_service,icao_code,iata_code,
// gps_code,local_code,home_link,wikipedia_link,keywords
const HEADER =
  'id,ident,type,name,latitude_deg,longitude_deg,elevation_ft,continent,iso_country,iso_region,municipality,scheduled_service,icao_code,iata_code,gps_code,local_code,home_link,wikipedia_link,keywords';

function csv(...rows: string[]): string {
  return [HEADER, ...rows].join('\n');
}

// ─── parseAirportsCsv — happy path ──────────────────────────────────────────────

describe('parseAirportsCsv', () => {
  it('normalizes real-shaped OurAirports rows into typed Airports', () => {
    const out = parseAirportsCsv(
      csv(
        '3622,KJFK,large_airport,John F Kennedy International Airport,40.639801,-73.7789,13,NA,US,US-NY,New York,yes,KJFK,JFK,KJFK,JFK,,,',
        '6523,00A,heliport,Total RF Heliport,40.070985,-74.933689,11,NA,US,US-PA,Bensalem,no,,,K00A,00A,,,',
      ),
    );
    expect(out).toHaveLength(2);

    const jfk = out[0]!;
    expect(jfk.id).toBe('3622');
    expect(jfk.ident).toBe('KJFK');
    expect(jfk.type).toBe<AirportType>('large_airport');
    expect(jfk.name).toBe('John F Kennedy International Airport');
    expect(jfk.lat).toBeCloseTo(40.639801);
    expect(jfk.lon).toBeCloseTo(-73.7789);
    expect(jfk.elevationFt).toBe(13);
    expect(jfk.country).toBe('US');
    expect(jfk.municipality).toBe('New York');
    expect(jfk.icao).toBe('KJFK'); // icao_code present
    expect(jfk.iata).toBe('JFK');

    const heli = out[1]!;
    expect(heli.type).toBe<AirportType>('heliport');
    expect(heli.icao).toBe('00A'); // icao_code blank → falls back to ident
    expect(heli.iata).toBeNull(); // iata_code blank
    expect(heli.municipality).toBe('Bensalem');
  });

  it('honors RFC-4180 quoted fields (commas + escaped quotes in names/municipalities)', () => {
    const out = parseAirportsCsv(
      csv(
        '1,AAA,small_airport,"Smith, Jones Field",10.5,20.5,100,NA,US,US-CA,"Los Angeles, CA",no,,,AAA,AAA,,,',
        '2,BBB,medium_airport,"The ""Big"" Strip",11.5,21.5,200,NA,GB,GB-ENG,"Stoke-on-Trent",no,EGBB,BHX,EGBB,,,,',
      ),
    );
    expect(out).toHaveLength(2);
    expect(out[0]!.name).toBe('Smith, Jones Field');
    expect(out[0]!.municipality).toBe('Los Angeles, CA');
    expect(out[1]!.name).toBe('The "Big" Strip');
    // The comma inside the quoted name/municipality must not shift later columns.
    expect(out[0]!.lat).toBeCloseTo(10.5);
    expect(out[0]!.lon).toBeCloseTo(20.5);
    expect(out[1]!.icao).toBe('EGBB');
    expect(out[1]!.iata).toBe('BHX');
  });

  it('drops rows whose type is `closed`', () => {
    const out = parseAirportsCsv(
      csv(
        '1,CL1,closed,Old Closed Field,40,-100,50,NA,US,US-TX,Dallas,no,,,,,,,',
        '2,OK1,small_airport,Open Field,41,-101,60,NA,US,US-TX,Austin,no,,,OK1,OK1,,,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('2');
    expect(out[0]!.type).toBe<AirportType>('small_airport');
  });

  it('drops rows with a blank or unrecognized type', () => {
    const out = parseAirportsCsv(
      csv(
        '1,X1,,No Type Field,40,-100,50,NA,US,US-TX,Dallas,no,,,,,,,',
        '2,X2,spaceport,Unknown Type Field,41,-101,60,NA,US,US-TX,Austin,no,,,,,,,',
        '3,X3,large_airport,Good Field,42,-102,70,NA,US,US-TX,Houston,yes,KX3,X3,KX3,,,,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('3');
  });

  it('drops rows with missing, non-numeric, or out-of-range coordinates', () => {
    const out = parseAirportsCsv(
      csv(
        '1,NL,small_airport,No Lat,,−100,50,NA,US,US-TX,A,no,,,,,,,',
        '2,NO,small_airport,No Lon,40,,50,NA,US,US-TX,B,no,,,,,,,',
        '3,NaN,small_airport,NaN Lat,abc,-100,50,NA,US,US-TX,C,no,,,,,,,',
        '4,OOR,small_airport,Lat OOR,95,-100,50,NA,US,US-TX,D,no,,,,,,,',
        '5,OOR2,small_airport,Lon OOR,40,200,50,NA,US,US-TX,E,no,,,,,,,',
        '6,GOOD,small_airport,Valid,40,-100,50,NA,US,US-TX,F,no,,,GOOD,GOOD,,,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.ident).toBe('GOOD');
  });

  it('accepts boundary coordinates (poles / antimeridian)', () => {
    const out = parseAirportsCsv(
      csv(
        '1,SP,small_airport,South Pole,-90,-180,9000,AN,AQ,AQ-X,X,no,,,,,,,',
        '2,NE,small_airport,North East,90,180,0,NA,US,US-AK,Y,no,,,,,,,',
      ),
    );
    expect(out).toHaveLength(2);
  });

  it('deduplicates by id (first occurrence wins)', () => {
    const out = parseAirportsCsv(
      csv(
        '99,FST,large_airport,First,40,-100,10,NA,US,US-TX,A,yes,,,,,,,',
        '99,SND,medium_airport,Second,41,-101,20,NA,US,US-TX,B,yes,,,,,,,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe('First');
    expect(out[0]!.type).toBe<AirportType>('large_airport');
  });

  it('skips rows with a blank id (cannot key them)', () => {
    const out = parseAirportsCsv(
      csv(
        ',NOID,small_airport,No Id,40,-100,10,NA,US,US-TX,A,no,,,,,,,',
        '7,HASID,small_airport,Has Id,41,-101,20,NA,US,US-TX,B,no,,,HASID,HASID,,,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('7');
  });

  it('classifies type case-insensitively', () => {
    const out = parseAirportsCsv(
      csv(
        '1,A,LARGE_AIRPORT,Upper,40,-100,10,NA,US,US-TX,A,yes,,,,,,,',
        '2,B,Medium_Airport,Mixed,41,-101,20,NA,US,US-TX,B,yes,,,,,,,',
        '3,C,seaplane_base,Lower,42,-102,0,NA,US,US-AK,C,no,,,,,,,',
      ),
    );
    expect(out.map((a) => a.type)).toEqual<AirportType[]>([
      'large_airport',
      'medium_airport',
      'seaplane_base',
    ]);
  });

  it('parses elevation: blank → null, negatives allowed, floats rounded', () => {
    const out = parseAirportsCsv(
      csv(
        '1,A,small_airport,Blank Elev,40,-100,,NA,US,US-TX,A,no,,,A,A,,,',
        '2,B,small_airport,Neg Elev,41,-101,-50,NA,NL,NL-X,B,no,,,B,B,,,',
        '3,C,small_airport,Float Elev,42,-102,123.7,NA,US,US-TX,C,no,,,C,C,,,',
        '4,D,small_airport,Bad Elev,43,-103,n/a,NA,US,US-TX,D,no,,,D,D,,,',
      ),
    );
    expect(out[0]!.elevationFt).toBeNull();
    expect(out[1]!.elevationFt).toBe(-50); // below-sea-level fields exist
    expect(out[2]!.elevationFt).toBe(124); // rounded
    expect(out[3]!.elevationFt).toBeNull();
  });

  it('sets name / municipality / country / iata to null when blank, and icao to null when ident+icao_code are both blank', () => {
    const out = parseAirportsCsv(
      csv('1,,small_airport,,40,-100,10,NA,,US-TX,,no,,,,,,,'),
    );
    expect(out[0]!.name).toBeNull();
    expect(out[0]!.municipality).toBeNull();
    expect(out[0]!.country).toBeNull();
    expect(out[0]!.iata).toBeNull();
    expect(out[0]!.ident).toBeNull();
    expect(out[0]!.icao).toBeNull();
  });

  it('strips a UTF-8 BOM and tolerates CRLF line endings + a trailing newline', () => {
    const body =
      '\uFEFF' +
      HEADER +
      '\r\n' +
      '1,BOM,small_airport,Crlf Field,40,-100,10,NA,US,US-TX,A,no,,,BOM,BOM,,,\r\n';
    const out = parseAirportsCsv(body);
    expect(out).toHaveLength(1);
    expect(out[0]!.ident).toBe('BOM');
  });

  it('returns [] for empty input or a header with no data rows', () => {
    expect(parseAirportsCsv('')).toEqual([]);
    expect(parseAirportsCsv(HEADER)).toEqual([]);
  });

  it('returns [] when a required column (id / type / latitude_deg / longitude_deg) is absent', () => {
    const badHeader = 'ident,name,iso_country,municipality'; // no id/type/lat/lon
    const out = parseAirportsCsv([badHeader, 'KJFK,JFK,US,New York'].join('\n'));
    expect(out).toEqual([]);
  });
});

// ─── classifyAirportType ────────────────────────────────────────────────────────

describe('classifyAirportType', () => {
  const valid: AirportType[] = [
    'large_airport',
    'medium_airport',
    'small_airport',
    'heliport',
    'seaplane_base',
    'balloonport',
  ];

  it('maps every valid type back to itself (case-insensitively, trimmed)', () => {
    for (const t of valid) {
      expect(classifyAirportType(t)).toBe(t);
      expect(classifyAirportType(t.toUpperCase())).toBe(t);
      expect(classifyAirportType(`  ${t}  `)).toBe(t);
    }
  });

  it('returns null for closed / blank / unknown / nullish', () => {
    expect(classifyAirportType('closed')).toBeNull();
    expect(classifyAirportType('')).toBeNull();
    expect(classifyAirportType('   ')).toBeNull();
    expect(classifyAirportType('spaceport')).toBeNull();
    expect(classifyAirportType(null)).toBeNull();
    expect(classifyAirportType(undefined)).toBeNull();
  });
});

// ─── airportCategory ──────────────────────────────────────────────────────────────

describe('airportCategory', () => {
  it('maps each type to its coarse category bucket (balloonport folds into small)', () => {
    expect(airportCategory('large_airport')).toBe<AirportCategory>('large');
    expect(airportCategory('medium_airport')).toBe<AirportCategory>('medium');
    expect(airportCategory('small_airport')).toBe<AirportCategory>('small');
    expect(airportCategory('heliport')).toBe<AirportCategory>('heliport');
    expect(airportCategory('seaplane_base')).toBe<AirportCategory>('seaplane');
    expect(airportCategory('balloonport')).toBe<AirportCategory>('small');
  });
});

// ─── filterByCategories ──────────────────────────────────────────────────────────

describe('filterByCategories', () => {
  const dataset = parseAirportsCsv(
    csv(
      '1,LRG,large_airport,Large,40,-100,10,NA,US,US-TX,A,yes,,,,,,,',
      '2,MED,medium_airport,Medium,41,-101,20,NA,US,US-TX,B,yes,,,,,,,',
      '3,SML,small_airport,Small,42,-102,30,NA,US,US-TX,C,no,,,,,,,',
      '4,HEL,heliport,Heli,43,-103,40,NA,US,US-TX,D,no,,,,,,,',
      '5,SEA,seaplane_base,Sea,44,-104,0,NA,US,US-AK,E,no,,,,,,,',
      '6,BAL,balloonport,Balloon,45,-105,50,NA,US,US-TX,F,no,,,,,,,',
    ),
  );

  it('keeps only airfields whose category is enabled', () => {
    const enabled = new Set<AirportCategory>(['large', 'medium']);
    const result = filterByCategories(dataset, enabled);
    expect(result.map((a) => a.ident).sort()).toEqual(['LRG', 'MED']);
  });

  it('treats balloonport as the `small` category', () => {
    const result = filterByCategories(dataset, new Set<AirportCategory>(['small']));
    expect(result.map((a) => a.ident).sort()).toEqual(['BAL', 'SML']);
  });

  it('returns [] when no categories are enabled', () => {
    expect(filterByCategories(dataset, new Set<AirportCategory>())).toEqual([]);
  });

  it('keeps everything when all categories are enabled', () => {
    const all = new Set<AirportCategory>(AIRPORT_CATEGORY_ORDER);
    expect(filterByCategories(dataset, all)).toHaveLength(dataset.length);
  });

  it('does not mutate the input array', () => {
    const before = dataset.length;
    filterByCategories(dataset, new Set<AirportCategory>(['large']));
    expect(dataset).toHaveLength(before);
  });
});

// ─── category color / label / rank / order maps ───────────────────────────────────

describe('airport category color / label / rank maps', () => {
  it('defines a hex color and non-empty label for every category in AIRPORT_CATEGORY_ORDER', () => {
    for (const c of AIRPORT_CATEGORY_ORDER) {
      expect(AIRPORT_CATEGORY_COLORS[c]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(AIRPORT_CATEGORY_LABELS[c]).toBeTruthy();
      expect(airportCategoryColor(c)).toBe(AIRPORT_CATEGORY_COLORS[c]);
      expect(airportCategoryLabel(c)).toBe(AIRPORT_CATEGORY_LABELS[c]);
    }
  });

  it('AIRPORT_CATEGORY_ORDER covers the category union exactly once', () => {
    const unique = new Set(AIRPORT_CATEGORY_ORDER);
    expect(unique.size).toBe(AIRPORT_CATEGORY_ORDER.length);
    expect(unique.size).toBe(Object.keys(AIRPORT_CATEGORY_COLORS).length);
    expect(unique.size).toBe(Object.keys(AIRPORT_CATEGORY_RANK).length);
  });

  it('ranks categories most-prominent-first (large > medium > small > heliport > seaplane)', () => {
    expect(AIRPORT_CATEGORY_RANK.large).toBeGreaterThan(AIRPORT_CATEGORY_RANK.medium);
    expect(AIRPORT_CATEGORY_RANK.medium).toBeGreaterThan(AIRPORT_CATEGORY_RANK.small);
    expect(AIRPORT_CATEGORY_RANK.small).toBeGreaterThan(AIRPORT_CATEGORY_RANK.heliport);
    expect(AIRPORT_CATEGORY_RANK.heliport).toBeGreaterThan(AIRPORT_CATEGORY_RANK.seaplane);
  });

  it('airportRank derives a larger rank for a large airport than a heliport', () => {
    const large: Airport = {
      id: 'a', ident: 'A', type: 'large_airport', name: 'A', lat: 0, lon: 0,
      elevationFt: null, country: null, municipality: null, icao: null, iata: null,
    };
    const heli: Airport = { ...large, id: 'b', type: 'heliport' };
    expect(airportRank(large)).toBeGreaterThan(airportRank(heli));
  });

  it('exposes a label for every raw AirportType', () => {
    const types: AirportType[] = [
      'large_airport', 'medium_airport', 'small_airport',
      'heliport', 'seaplane_base', 'balloonport',
    ];
    for (const t of types) {
      expect(AIRPORT_TYPE_LABELS[t]).toBeTruthy();
      expect(airportTypeLabel(t)).toBe(AIRPORT_TYPE_LABELS[t]);
    }
  });
});

// ─── defaults ──────────────────────────────────────────────────────────────────────

describe('AIRPORT_DEFAULT_ENABLED_CATEGORIES', () => {
  it('enables only Large + Medium by default (to tame the ~80k long tail)', () => {
    expect([...AIRPORT_DEFAULT_ENABLED_CATEGORIES].sort()).toEqual(['large', 'medium']);
  });
});
