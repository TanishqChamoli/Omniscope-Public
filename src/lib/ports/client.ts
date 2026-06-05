import { get, set } from 'idb-keyval';
import type { Port } from './types';
import { normalizePortsResponse } from './types';

/**
 * NGA World Port Index, served via the omniscope proxy (the upstream NGA MSI
 * API returns 403 to browsers and has no CORS). Static dataset — fetched once
 * and reused from an IndexedDB cache across sessions until the TTL lapses.
 */
const PORTS_URL = '/api/ports';

const CACHE_KEY = 'omniscope:ports:v1';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

interface CachedPortsData {
  fetchedAt: number;
  ports: Port[];
}

async function getCached(): Promise<Port[] | null> {
  try {
    const cached = await get<CachedPortsData>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    return cached.ports;
  } catch {
    return null;
  }
}

async function setCached(ports: Port[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), ports });
  } catch {
    // IndexedDB write failure is non-critical
  }
}

/**
 * Fetch the World Port Index as normalized {@link Port}s.
 * Uses an IndexedDB cache (30-day TTL) — this is a static dataset, so a single
 * fetch is reused across sessions until the TTL lapses or the key version bumps.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Array of normalized, coordinate-valid ports
 */
export async function fetchPorts(signal?: AbortSignal): Promise<Port[]> {
  const cached = await getCached();
  if (cached) return cached;

  const response = await fetch(PORTS_URL, { signal });

  if (!response.ok) {
    throw new Error(`Ports fetch error: ${response.status} ${response.statusText}`);
  }

  let json: unknown;
  try {
    json = await response.json();
  } catch (parseErr) {
    throw new Error(
      `Ports response is not valid JSON: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`,
    );
  }

  const ports = normalizePortsResponse(json);

  if (ports.length === 0) {
    throw new Error('Ports dataset is empty — the server cache may still be warming up');
  }

  if (import.meta.env.DEV) {
    console.info(`[ports] loaded ${ports.length} seaports`);
  }

  await setCached(ports);

  return ports;
}
