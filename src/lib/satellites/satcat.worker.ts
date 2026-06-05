/**
 * Web Worker: Parses SATCAT CSV data off the main thread.
 * Receives raw CSV text, returns a structured array of SatcatEntry objects.
 */

export interface SatcatEntry {
  NORAD_CAT_ID: number;
  OBJECT_NAME: string;
  OBJECT_ID: string;
  OBJECT_TYPE: string;
  OPS_STATUS_CODE: string;
  OWNER: string;
  LAUNCH_DATE: string;
  LAUNCH_SITE: string;
  DECAY_DATE: string;
  PERIOD: number;
  INCLINATION: number;
  APOGEE: number;
  PERIGEE: number;
  RCS: number;
  ORBIT_CENTER: string;
  ORBIT_TYPE: string;
}

export interface SatcatParseRequest {
  type: 'parse-satcat';
  csv: string;
}

export interface SatcatParseResponse {
  type: 'satcat-parsed';
  entries: SatcatEntry[];
}

function parseCSVLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseSatcatCSV(csv: string): SatcatEntry[] {
  const lines = csv.split('\n');
  if (lines.length < 2) return [];

  const headerLine = lines[0]!;
  const headers = parseCSVLine(headerLine);

  const colIdx: Record<string, number> = {};
  for (let i = 0; i < headers.length; i++) {
    colIdx[headers[i]!] = i;
  }

  const requiredCols = ['NORAD_CAT_ID', 'OBJECT_NAME', 'OWNER', 'OBJECT_TYPE'];
  for (const col of requiredCols) {
    if (colIdx[col] === undefined) return [];
  }

  const entries: SatcatEntry[] = [];

  for (let lineIdx = 1; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    if (line.length < 10) continue;

    const fields = parseCSVLine(line);
    if (fields.length < headers.length - 2) continue;

    const noradId = parseInt(fields[colIdx['NORAD_CAT_ID']!] ?? '', 10);
    if (isNaN(noradId) || noradId <= 0) continue;

    entries.push({
      NORAD_CAT_ID: noradId,
      OBJECT_NAME: fields[colIdx['OBJECT_NAME']!] ?? '',
      OBJECT_ID: fields[colIdx['OBJECT_ID']!] ?? '',
      OBJECT_TYPE: fields[colIdx['OBJECT_TYPE']!] ?? '',
      OPS_STATUS_CODE: fields[colIdx['OPS_STATUS_CODE']!] ?? '',
      OWNER: fields[colIdx['OWNER']!] ?? '',
      LAUNCH_DATE: fields[colIdx['LAUNCH_DATE']!] ?? '',
      LAUNCH_SITE: fields[colIdx['LAUNCH_SITE']!] ?? '',
      DECAY_DATE: fields[colIdx['DECAY_DATE']!] ?? '',
      PERIOD: parseFloat(fields[colIdx['PERIOD']!] ?? '') || 0,
      INCLINATION: parseFloat(fields[colIdx['INCLINATION']!] ?? '') || 0,
      APOGEE: parseFloat(fields[colIdx['APOGEE']!] ?? '') || 0,
      PERIGEE: parseFloat(fields[colIdx['PERIGEE']!] ?? '') || 0,
      RCS: parseFloat(fields[colIdx['RCS']!] ?? '') || 0,
      ORBIT_CENTER: fields[colIdx['ORBIT_CENTER']!] ?? '',
      ORBIT_TYPE: fields[colIdx['ORBIT_TYPE']!] ?? '',
    });
  }

  return entries;
}

self.onmessage = (event: MessageEvent<SatcatParseRequest>) => {
  if (event.data.type !== 'parse-satcat') return;

  const entries = parseSatcatCSV(event.data.csv);

  const response: SatcatParseResponse = {
    type: 'satcat-parsed',
    entries,
  };

  (self as unknown as Worker).postMessage(response);
};
