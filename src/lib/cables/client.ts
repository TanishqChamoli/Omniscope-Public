import { get, set } from 'idb-keyval';
import type { Cable, CableGeoResponse } from './types';
import { normalizeFeatures } from './types';

const CABLES_BASE = import.meta.env.VITE_CABLES_BASE_URL ?? '/api/cables';
const CABLE_GEO_URL = `${CABLES_BASE}/cable/cable-geo.json`;
const CACHE_KEY = 'omniscope:cables:v3';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CachedCableData {
  fetchedAt: number;
  cables: Cable[];
}

async function getCached(): Promise<Cable[] | null> {
  try {
    const cached = await get<CachedCableData>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.cables;
  } catch {
    return null;
  }
}

async function setCached(cables: Cable[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), cables });
  } catch {
    // IndexedDB write failure is non-critical
  }
}

/**
 * Fetch submarine cable data from TeleGeography.
 * Uses IndexedDB cache (30-day TTL) to avoid redundant fetches.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of Cable records with merged coordinate segments
 */
export async function fetchCables(signal?: AbortSignal): Promise<Cable[]> {
  const cached = await getCached();
  if (cached) return cached;

  const response = await fetch(CABLE_GEO_URL, { signal });

  if (!response.ok) {
    throw new Error(`TeleGeography API error: ${response.status} ${response.statusText}`);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (parseErr) {
    throw new Error(
      `TeleGeography response is not valid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }

  const data = json as CableGeoResponse;

  if (data.type !== 'FeatureCollection' || !Array.isArray(data.features)) {
    const snippet = JSON.stringify(json).slice(0, 200);
    throw new Error(
      `Invalid TeleGeography response: expected FeatureCollection, got: ${snippet}`,
    );
  }

  if (data.features.length === 0) {
    throw new Error('TeleGeography returned an empty feature list');
  }

  const cables = normalizeFeatures(data.features);

  if (cables.length === 0) {
    throw new Error(
      `normalizeFeatures produced 0 cables from ${data.features.length} features — data shape may have changed`,
    );
  }

  if (import.meta.env.DEV) {
    console.info(`[cables] loaded ${cables.length} cables from ${data.features.length} features`);
  }

  await setCached(cables);

  return cables;
}
