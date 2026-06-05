import { z } from 'zod';

/**
 * Confidence level for a detected fire hotspot.
 * FIRMS provides percentage (0-100); we map to categorical.
 */
export type FireConfidence = 'low' | 'nominal' | 'high';

/**
 * Normalized wildfire hotspot record from NASA FIRMS data.
 * Each entry represents a single satellite-detected thermal anomaly.
 */
export interface Wildfire {
  /** Latitude in decimal degrees */
  latitude: number;
  /** Longitude in decimal degrees */
  longitude: number;
  /** Brightness temperature (Kelvin) */
  brightness: number;
  /** Fire Radiative Power in kW — proxy for fire intensity */
  frp: number;
  /** Confidence category derived from FIRMS numeric confidence */
  confidence: FireConfidence;
  /** Acquisition timestamp (UTC) */
  acquired: Date;
  /** Satellite that detected the fire (e.g. "Terra", "Aqua", "N20", "NPP") */
  satellite: string;
  /** Instrument used (e.g. "MODIS", "VIIRS") */
  instrument: string;
  /** Day/Night flag — "D" or "N" */
  daynight: string;
}

/**
 * Raw row shape from FIRMS CSV.
 * CSV columns: latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_t31,frp,daynight
 */
const firmsRowSchema = z.object({
  latitude: z.coerce.number(),
  longitude: z.coerce.number(),
  brightness: z.coerce.number(),
  scan: z.coerce.number(),
  track: z.coerce.number(),
  acq_date: z.string(),
  acq_time: z.string(),
  satellite: z.string(),
  instrument: z.string(),
  confidence: z.coerce.number(),
  version: z.string(),
  bright_t31: z.coerce.number(),
  frp: z.coerce.number(),
  daynight: z.string(),
});

export type FirmsRow = z.infer<typeof firmsRowSchema>;

/**
 * Map numeric FIRMS confidence (0-100) to categorical level.
 */
function toConfidenceLevel(value: number): FireConfidence {
  if (value >= 80) return 'high';
  if (value >= 30) return 'nominal';
  return 'low';
}

/**
 * Parse FIRMS acquisition date + time into a Date object.
 * acq_date is "YYYY-MM-DD", acq_time is "HHMM" (24h UTC).
 */
function parseAcquisitionTime(acqDate: string, acqTime: string): Date {
  const padded = acqTime.padStart(4, '0');
  const hours = padded.slice(0, 2);
  const minutes = padded.slice(2, 4);
  return new Date(`${acqDate}T${hours}:${minutes}:00Z`);
}

/**
 * Parse raw FIRMS CSV text into validated Wildfire records.
 *
 * @param csvText - Raw CSV response from FIRMS API
 * @param maxResults - Maximum number of results to return (sorted by FRP descending)
 * @returns Array of validated Wildfire records
 */
export function parseFirmsCsv(csvText: string, maxResults = 5000): Wildfire[] {
  const lines = csvText.trim().split('\n');
  if (lines.length < 2) return [];

  const headerLine = lines[0];
  if (!headerLine) return [];
  const headers = headerLine.split(',').map((h) => h.trim().toLowerCase());

  const results: Wildfire[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.trim() === '') continue;

    const values = line.split(',');
    if (values.length !== headers.length) continue;

    const rowObj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j];
      if (key) {
        rowObj[key] = values[j]?.trim() ?? '';
      }
    }

    const parsed = firmsRowSchema.safeParse(rowObj);
    if (!parsed.success) continue;

    const row = parsed.data;

    results.push({
      latitude: row.latitude,
      longitude: row.longitude,
      brightness: row.brightness,
      frp: row.frp,
      confidence: toConfidenceLevel(row.confidence),
      acquired: parseAcquisitionTime(row.acq_date, row.acq_time),
      satellite: row.satellite,
      instrument: row.instrument,
      daynight: row.daynight,
    });
  }

  // Sort by FRP descending and take top N for performance
  results.sort((a, b) => b.frp - a.frp);
  return results.slice(0, maxResults);
}
