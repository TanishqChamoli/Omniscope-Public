import { get, set } from 'idb-keyval';
import type { TectonicBoundary } from './types';
import { parseTectonicResponse } from './types';

/**
 * PB2002 (Bird, 2003) plate-boundary network, served browser-direct from the
 * tectonicplates GitHub mirror. Static dataset — no auth, CORS-enabled.
 */
const TECTONIC_URL =
  'https://raw.githubusercontent.com/fraxen/tectonicplates/master/GeoJSON/PB2002_boundaries.json';

const CACHE_KEY = 'omniscope:tectonic:v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CachedTectonicData {
  fetchedAt: number;
  boundaries: TectonicBoundary[];
}

async function getCached(): Promise<TectonicBoundary[] | null> {
  try {
    const cached = await get<CachedTectonicData>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.boundaries;
  } catch {
    return null;
  }
}

async function setCached(boundaries: TectonicBoundary[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), boundaries });
  } catch {
    // IndexedDB write failure is non-critical
  }
}

/**
 * Fetch tectonic plate boundaries (PB2002) as normalized line segments.
 * Uses an IndexedDB cache (30-day TTL) — this is a static dataset, so a single
 * fetch is reused across sessions until the TTL lapses or the key version bumps.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of {@link TectonicBoundary} segments
 */
export async function fetchTectonicBoundaries(signal?: AbortSignal): Promise<TectonicBoundary[]> {
  const cached = await getCached();
  if (cached) return cached;

  const response = await fetch(TECTONIC_URL, { signal });

  if (!response.ok) {
    throw new Error(`Tectonic boundaries fetch error: ${response.status} ${response.statusText}`);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (parseErr) {
    throw new Error(
      `Tectonic response is not valid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }

  const boundaries = parseTectonicResponse(json);

  if (boundaries.length === 0) {
    throw new Error('Tectonic dataset produced 0 boundaries — data shape may have changed');
  }

  if (import.meta.env.DEV) {
    console.info(`[tectonic] loaded ${boundaries.length} boundary segments`);
  }

  await setCached(boundaries);

  return boundaries;
}
