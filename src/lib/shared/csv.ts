/**
 * Pure, DOM-free CSV parsing helpers shared by the browser-direct static
 * datasets (WRI power plants, OurAirports airfields). Kept dependency-free and
 * out of any Cesium/React module so the parsers stay unit-testable in plain
 * Node and reusable across every CSV-backed layer.
 */

/**
 * Split one CSV line into fields, honoring RFC-4180 double-quoted fields:
 * quoted fields may contain commas, and a doubled quote (`""`) inside a quoted
 * field is an escaped literal quote. Values are returned untrimmed (callers
 * trim where it matters).
 *
 * @param line - A single CSV record (no trailing newline)
 * @returns The line's fields in column order
 * @example
 * parseCsvLine('a,"b,c","d""e"') // ['a', 'b,c', 'd"e']
 */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

/**
 * Build a case-insensitive `headerName → columnIndex` lookup from a parsed
 * header row, so callers can resolve columns by name and tolerate
 * reordered/extra columns. Header names are trimmed + lower-cased.
 *
 * @param headerFields - The already-split header row (see {@link parseCsvLine})
 * @returns A map from lower-cased header name to its column index
 */
export function buildHeaderIndex(headerFields: string[]): Record<string, number> {
  const idx: Record<string, number> = {};
  headerFields.forEach((h, i) => {
    idx[h.trim().toLowerCase()] = i;
  });
  return idx;
}
