/**
 * SATCAT (Satellite Catalog) data layer.
 *
 * Fetches the full CelesTrak SATCAT CSV (~3MB, ~50k entries),
 * parses it in a Web Worker (off main thread), and caches the result
 * in IndexedDB for 7 days. Provides an O(1) lookup Map<noradId, SatcatEntry>.
 */

import { get, set } from 'idb-keyval';
import type { SatcatEntry, SatcatParseRequest, SatcatParseResponse } from './satcat.worker';

export type { SatcatEntry } from './satcat.worker';

const SATCAT_CSV_URL = 'https://celestrak.org/pub/satcat.csv';
const CACHE_KEY = 'omniscope:satcat:data';
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface CachedSatcat {
  fetchedAt: number;
  entries: SatcatEntry[];
}

let satcatMap: Map<number, SatcatEntry> | null = null;
let loadingPromise: Promise<Map<number, SatcatEntry>> | null = null;

function buildMap(entries: SatcatEntry[]): Map<number, SatcatEntry> {
  const map = new Map<number, SatcatEntry>();
  for (const entry of entries) {
    map.set(entry.NORAD_CAT_ID, entry);
  }
  return map;
}

async function getCachedEntries(): Promise<SatcatEntry[] | null> {
  try {
    const cached = await get<CachedSatcat>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.entries;
  } catch {
    return null;
  }
}

async function setCachedEntries(entries: SatcatEntry[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), entries });
  } catch {
    // IndexedDB write failure is non-critical
  }
}

function parseInWorker(csv: string): Promise<SatcatEntry[]> {
  return new Promise((resolve, reject) => {
    try {
      const worker = new Worker(
        new URL('./satcat.worker.ts', import.meta.url),
        { type: 'module' },
      );

      worker.onmessage = (event: MessageEvent<SatcatParseResponse>) => {
        if (event.data.type === 'satcat-parsed') {
          resolve(event.data.entries);
          worker.terminate();
        }
      };

      worker.onerror = (err) => {
        reject(new Error(`SATCAT worker error: ${err.message}`));
        worker.terminate();
      };

      const msg: SatcatParseRequest = { type: 'parse-satcat', csv };
      worker.postMessage(msg);
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * Load the SATCAT catalog. Returns a Map for O(1) lookup by NORAD ID.
 * Caches in IndexedDB for 7 days. Parses CSV in a Web Worker.
 * Safe to call multiple times — deduplicates concurrent requests.
 */
export async function loadSatcat(): Promise<Map<number, SatcatEntry>> {
  if (satcatMap) return satcatMap;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    // Try cache first
    const cached = await getCachedEntries();
    if (cached) {
      satcatMap = buildMap(cached);
      loadingPromise = null;
      return satcatMap;
    }

    // Fetch CSV
    const response = await fetch(SATCAT_CSV_URL);
    if (!response.ok) {
      loadingPromise = null;
      throw new Error(`SATCAT fetch failed: ${response.status}`);
    }
    const csv = await response.text();

    // Parse in worker
    const entries = await parseInWorker(csv);

    // Cache for next time
    await setCachedEntries(entries);

    satcatMap = buildMap(entries);
    loadingPromise = null;
    return satcatMap;
  })();

  return loadingPromise;
}

/**
 * Get cached SATCAT entry for a NORAD ID.
 * Returns null if SATCAT hasn't been loaded yet or entry not found.
 */
export function getSatcatEntry(noradId: number): SatcatEntry | null {
  if (!satcatMap) return null;
  return satcatMap.get(noradId) ?? null;
}

/**
 * Check if SATCAT data is loaded and available.
 */
export function isSatcatLoaded(): boolean {
  return satcatMap !== null;
}
