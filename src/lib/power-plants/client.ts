import { get, set } from 'idb-keyval';
import type { PowerPlant } from './types';
import { parsePowerPlantsCsv } from './types';

/**
 * WRI Global Power Plant Database (~34k plants worldwide), served browser-direct
 * from the project's GitHub mirror. A single static CSV — no auth, CORS-enabled
 * (same host as the tectonic dataset, which fetches the same way). Republished
 * only occasionally, so a long-lived client cache is appropriate.
 */
const POWER_PLANTS_URL =
  'https://raw.githubusercontent.com/wri/global-power-plant-database/master/output_database/global_power_plant_database.csv';

const CACHE_KEY = 'omniscope:powerplants:v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CachedPowerPlants {
  fetchedAt: number;
  plants: PowerPlant[];
}

async function getCached(): Promise<PowerPlant[] | null> {
  try {
    const cached = await get<CachedPowerPlants>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.plants;
  } catch {
    return null;
  }
}

async function setCached(plants: PowerPlant[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), plants });
  } catch {
    // IndexedDB write failure is non-critical — we just re-fetch next session.
  }
}

/**
 * Fetch + normalize the WRI Global Power Plant Database into typed
 * {@link PowerPlant}s. Backed by an IndexedDB cache (30-day TTL) so the ~34k-row
 * CSV is downloaded + parsed once and reused across sessions until the TTL
 * lapses or the `v1` key is bumped. Both the Power Plants and Nuclear Facilities
 * layers consume this single cached dataset (nuclear just filters it client-side).
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of normalized, coordinate-valid power plants
 * @throws If the network request fails or the CSV yields zero usable rows
 */
export async function fetchPowerPlants(signal?: AbortSignal): Promise<PowerPlant[]> {
  const cached = await getCached();
  if (cached) return cached;

  const response = await fetch(POWER_PLANTS_URL, { signal });

  if (!response.ok) {
    throw new Error(`Power plants fetch error: ${response.status} ${response.statusText}`);
  }

  const csvText = await response.text();
  const plants = parsePowerPlantsCsv(csvText);

  if (plants.length === 0) {
    throw new Error('Power plants dataset produced 0 rows — CSV shape may have changed');
  }

  if (import.meta.env.DEV) {
    console.info(`[power-plants] loaded ${plants.length} plants`);
  }

  await setCached(plants);

  return plants;
}
