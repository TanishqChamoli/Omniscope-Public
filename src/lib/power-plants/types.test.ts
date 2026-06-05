import { describe, it, expect } from 'vitest';
import {
  parsePowerPlantsCsv,
  normalizeFuel,
  filterNuclear,
  fuelColor,
  fuelLabel,
  FUEL_COLORS,
  FUEL_LABELS,
  FUEL_ORDER,
  NUCLEAR_FUEL,
  type PowerFuel,
  type PowerPlant,
} from './types';

// A representative WRI Global Power Plant Database header. Real exports carry
// ~36 columns; we resolve the handful we consume by name, so the extra columns
// (and a deliberately non-canonical ordering) exercise the name-based mapping.
const HEADER =
  'country,country_long,name,gppd_idnr,capacity_mw,latitude,longitude,primary_fuel,other_fuel1,commissioning_year,owner,source,url,geolocation_source,year_of_capacity_data';

function csv(...rows: string[]): string {
  return [HEADER, ...rows].join('\n');
}

// ─── parsePowerPlantsCsv — happy path ─────────────────────────────────────────

describe('parsePowerPlantsCsv', () => {
  it('normalizes real-shaped WRI rows into typed PowerPlants', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,Plant A,USA0001,123.4,40.5,-100.2,Coal,,1985,Acme Power Co,WRI,http://x,WRI,2019',
        'FRA,France,Plant B,FRA0002,900,48.8,2.3,Nuclear,,1978,EDF,WRI,http://y,WRI,2019',
      ),
    );
    expect(out).toHaveLength(2);

    const a = out[0]!;
    expect(a.id).toBe('USA0001');
    expect(a.name).toBe('Plant A');
    expect(a.country).toBe('United States of America'); // country_long preferred
    expect(a.lat).toBeCloseTo(40.5);
    expect(a.lon).toBeCloseTo(-100.2);
    expect(a.fuel).toBe<PowerFuel>('Coal');
    expect(a.capacityMw).toBeCloseTo(123.4);
    expect(a.commissioningYear).toBe(1985);
    expect(a.owner).toBe('Acme Power Co');

    const b = out[1]!;
    expect(b.fuel).toBe<PowerFuel>('Nuclear');
    expect(b.country).toBe('France');
  });

  it('honors RFC-4180 quoted fields (commas + escaped quotes inside names/owners)', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,"Smith, Jones & Co Plant",USA0010,50,34.1,-118.2,Gas,,2001,"Owner, LLC",WRI,http://z,WRI,2019',
        'GBR,United Kingdom,"The ""Big"" Station",GBR0011,250,51.5,-0.1,Wind,,2010,"National ""Grid""",WRI,http://w,WRI,2019',
      ),
    );
    expect(out).toHaveLength(2);
    expect(out[0]!.name).toBe('Smith, Jones & Co Plant');
    expect(out[0]!.owner).toBe('Owner, LLC');
    expect(out[1]!.name).toBe('The "Big" Station');
    expect(out[1]!.owner).toBe('National "Grid"');
    // The comma inside the quoted name must not have shifted later columns.
    expect(out[0]!.lat).toBeCloseTo(34.1);
    expect(out[0]!.lon).toBeCloseTo(-118.2);
    expect(out[1]!.fuel).toBe<PowerFuel>('Wind');
  });

  it('coerces missing / blank / non-numeric capacity to null', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,No Cap,USA0020,,40,-100,Solar,,2015,,WRI,,WRI,',
        'USA,United States of America,Bad Cap,USA0021,n/a,41,-101,Solar,,2016,,WRI,,WRI,',
        'USA,United States of America,Neg Cap,USA0022,-5,42,-102,Solar,,2017,,WRI,,WRI,',
        'USA,United States of America,Good Cap,USA0023,12.5,43,-103,Solar,,2018,,WRI,,WRI,',
      ),
    );
    expect(out).toHaveLength(4);
    expect(out[0]!.capacityMw).toBeNull();
    expect(out[1]!.capacityMw).toBeNull();
    expect(out[2]!.capacityMw).toBeNull(); // negative rejected
    expect(out[3]!.capacityMw).toBeCloseTo(12.5);
  });

  it('drops rows with missing, non-numeric, or out-of-range coordinates', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,No Lat,USA0030,10,,-100,Gas,,2000,,WRI,,WRI,',
        'USA,United States of America,No Lon,USA0031,10,40,,Gas,,2000,,WRI,,WRI,',
        'USA,United States of America,NaN Lat,USA0032,10,abc,-100,Gas,,2000,,WRI,,WRI,',
        'USA,United States of America,Lat OOR,USA0033,10,95,-100,Gas,,2000,,WRI,,WRI,',
        'USA,United States of America,Lon OOR,USA0034,10,40,200,Gas,,2000,,WRI,,WRI,',
        'USA,United States of America,Valid,USA0035,10,40,-100,Gas,,2000,,WRI,,WRI,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('USA0035');
  });

  it('accepts boundary coordinates (poles / antimeridian)', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'XXX,Nowhere,South Pole,XX0040,10,-90,-180,Wind,,2000,,WRI,,WRI,',
        'XXX,Nowhere,North East,XX0041,10,90,180,Wind,,2000,,WRI,,WRI,',
      ),
    );
    expect(out).toHaveLength(2);
  });

  it('deduplicates by gppd_idnr (first occurrence wins)', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,First,DUP001,10,40,-100,Coal,,2000,,WRI,,WRI,',
        'USA,United States of America,Second,DUP001,20,41,-101,Gas,,2001,,WRI,,WRI,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.name).toBe('First');
    expect(out[0]!.fuel).toBe<PowerFuel>('Coal');
  });

  it('skips rows with a blank gppd_idnr (cannot key them)', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,No Id,,10,40,-100,Coal,,2000,,WRI,,WRI,',
        'USA,United States of America,Has Id,HAS001,10,41,-101,Coal,,2000,,WRI,,WRI,',
      ),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('HAS001');
  });

  it('normalizes fuel case-insensitively and falls back to Other', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,Lower,F0001,10,40,-100,nuclear,,2000,,WRI,,WRI,',
        'USA,United States of America,Upper,F0002,10,41,-101,WIND,,2000,,WRI,,WRI,',
        'USA,United States of America,Unknown,F0003,10,42,-102,Fusion,,2000,,WRI,,WRI,',
        'USA,United States of America,Blank,F0004,10,43,-103,,,2000,,WRI,,WRI,',
      ),
    );
    expect(out[0]!.fuel).toBe<PowerFuel>('Nuclear');
    expect(out[1]!.fuel).toBe<PowerFuel>('Wind');
    expect(out[2]!.fuel).toBe<PowerFuel>('Other');
    expect(out[3]!.fuel).toBe<PowerFuel>('Other');
  });

  it('parses float-formatted years and rejects implausible ones', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'USA,United States of America,Float Yr,Y0001,10,40,-100,Gas,,1980.0,,WRI,,WRI,',
        'USA,United States of America,Blank Yr,Y0002,10,41,-101,Gas,,,,WRI,,WRI,',
        'USA,United States of America,Bad Yr,Y0003,10,42,-102,Gas,,1500,,WRI,,WRI,',
      ),
    );
    expect(out[0]!.commissioningYear).toBe(1980);
    expect(out[1]!.commissioningYear).toBeNull();
    expect(out[2]!.commissioningYear).toBeNull(); // < 1800 rejected
  });

  it('falls back to country (short) when country_long is blank', () => {
    const out = parsePowerPlantsCsv(
      csv('JPN,,Short Only,C0001,10,35,139,Coal,,2000,,WRI,,WRI,'),
    );
    expect(out[0]!.country).toBe('JPN');
  });

  it('sets name / owner to null when blank', () => {
    const out = parsePowerPlantsCsv(
      csv('USA,United States of America,,N0001,10,40,-100,Coal,,2000,,WRI,,WRI,'),
    );
    expect(out[0]!.name).toBeNull();
    expect(out[0]!.owner).toBeNull();
  });

  it('strips a UTF-8 BOM and tolerates CRLF line endings + a trailing newline', () => {
    const body =
      '\uFEFF' +
      HEADER +
      '\r\n' +
      'USA,United States of America,Crlf,BOM001,10,40,-100,Coal,,2000,,WRI,,WRI,\r\n';
    const out = parsePowerPlantsCsv(body);
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe('BOM001');
  });

  it('returns [] for empty input or a header with no data rows', () => {
    expect(parsePowerPlantsCsv('')).toEqual([]);
    expect(parsePowerPlantsCsv(HEADER)).toEqual([]);
  });

  it('returns [] when a required column (gppd_idnr / latitude / longitude) is absent from the header', () => {
    const badHeader = 'country,name,capacity_mw,primary_fuel'; // no id / lat / lon
    const out = parsePowerPlantsCsv(
      [badHeader, 'USA,Plant,10,Coal'].join('\n'),
    );
    expect(out).toEqual([]);
  });
});

// ─── filterNuclear ────────────────────────────────────────────────────────────

describe('filterNuclear', () => {
  it('keeps only Nuclear-fuel plants', () => {
    const out = parsePowerPlantsCsv(
      csv(
        'FRA,France,Nuke 1,N1,900,48,2,Nuclear,,1978,,WRI,,WRI,',
        'USA,United States of America,Coal 1,C1,500,40,-100,Coal,,1980,,WRI,,WRI,',
        'JPN,Japan,Nuke 2,N2,800,35,139,Nuclear,,1985,,WRI,,WRI,',
        'DEU,Germany,Solar 1,S1,50,52,13,Solar,,2012,,WRI,,WRI,',
      ),
    );
    const nuclear = filterNuclear(out);
    expect(nuclear).toHaveLength(2);
    expect(nuclear.map((p) => p.id).sort()).toEqual(['N1', 'N2']);
    expect(nuclear.every((p) => p.fuel === NUCLEAR_FUEL)).toBe(true);
  });

  it('returns an empty array when there are no nuclear plants', () => {
    const out = parsePowerPlantsCsv(
      csv('USA,United States of America,Coal 1,C1,500,40,-100,Coal,,1980,,WRI,,WRI,'),
    );
    expect(filterNuclear(out)).toEqual([]);
  });

  it('does not mutate the input array', () => {
    const plants: PowerPlant[] = [
      { id: 'a', name: 'A', country: null, lat: 0, lon: 0, fuel: 'Nuclear', capacityMw: null, commissioningYear: null, owner: null },
      { id: 'b', name: 'B', country: null, lat: 1, lon: 1, fuel: 'Coal', capacityMw: null, commissioningYear: null, owner: null },
    ];
    const result = filterNuclear(plants);
    expect(plants).toHaveLength(2);
    expect(result).toHaveLength(1);
  });
});

// ─── normalizeFuel ────────────────────────────────────────────────────────────

describe('normalizeFuel', () => {
  it('maps every canonical fuel name back to itself (case-insensitively)', () => {
    for (const f of FUEL_ORDER) {
      expect(normalizeFuel(f)).toBe(f);
      expect(normalizeFuel(f.toUpperCase())).toBe(f);
      expect(normalizeFuel(f.toLowerCase())).toBe(f);
    }
  });

  it('trims surrounding whitespace', () => {
    expect(normalizeFuel('  Hydro  ')).toBe<PowerFuel>('Hydro');
  });

  it('falls back to Other for null / undefined / blank / unknown', () => {
    expect(normalizeFuel(null)).toBe<PowerFuel>('Other');
    expect(normalizeFuel(undefined)).toBe<PowerFuel>('Other');
    expect(normalizeFuel('')).toBe<PowerFuel>('Other');
    expect(normalizeFuel('   ')).toBe<PowerFuel>('Other');
    expect(normalizeFuel('Antimatter')).toBe<PowerFuel>('Other');
  });
});

// ─── color / label maps ───────────────────────────────────────────────────────

describe('fuel color & label maps', () => {
  it('defines a hex color and non-empty label for every fuel in FUEL_ORDER', () => {
    for (const f of FUEL_ORDER) {
      expect(FUEL_COLORS[f]).toMatch(/^#[0-9a-f]{6}$/i);
      expect(FUEL_LABELS[f]).toBeTruthy();
      expect(fuelColor(f)).toBe(FUEL_COLORS[f]);
      expect(fuelLabel(f)).toBe(FUEL_LABELS[f]);
    }
  });

  it('FUEL_ORDER covers the full PowerFuel union exactly once', () => {
    const unique = new Set(FUEL_ORDER);
    expect(unique.size).toBe(FUEL_ORDER.length);
    expect(unique.size).toBe(Object.keys(FUEL_COLORS).length);
  });

  it('includes Nuclear and ends with Other', () => {
    expect(FUEL_ORDER).toContain<PowerFuel>('Nuclear');
    expect(FUEL_ORDER[FUEL_ORDER.length - 1]).toBe<PowerFuel>('Other');
  });
});
