import { get, set } from 'idb-keyval';
import type { Pipeline } from './types';
import { parsePipelinesResponse } from './types';

/**
 * Major world oil & gas transmission pipelines.
 *
 * The route geometry ships as a curated static GeoJSON committed into the repo
 * (`./data/pipelines.json`) rather than fetched from a live API — pipelines are
 * essentially static infrastructure, and a live OSM/Overpass call is unreliable
 * from server IPs. The dataset is dynamic-imported so it code-splits into its
 * own chunk (loaded only when the layer is first enabled, not in the initial
 * bundle), normalized once, and the result cached in IndexedDB under a
 * versioned key with a long TTL. Bump the key version to invalidate the cache
 * when the committed dataset changes.
 */
const CACHE_KEY = 'omniscope:pipelines:v1';
const CACHE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days — static committed dataset

interface CachedPipelineData {
  fetchedAt: number;
  pipelines: Pipeline[];
}

async function getCached(): Promise<Pipeline[] | null> {
  try {
    const cached = await get<CachedPipelineData>(CACHE_KEY);
    if (!cached) return null;
    if (Date.now() - cached.fetchedAt > CACHE_TTL_MS) return null;
    if (!Array.isArray(cached.pipelines) || cached.pipelines.length === 0) return null;
    return cached.pipelines;
  } catch {
    return null;
  }
}

async function setCached(pipelines: Pipeline[]): Promise<void> {
  try {
    await set(CACHE_KEY, { fetchedAt: Date.now(), pipelines });
  } catch {
    // IndexedDB write failure is non-critical — the dataset re-normalizes next load.
  }
}

/**
 * Load the major oil & gas pipelines dataset as normalized {@link Pipeline}
 * records.
 *
 * Returns the IndexedDB-cached result when present and fresh; otherwise loads
 * the committed static GeoJSON, normalizes it, caches the result, and returns
 * it. Any failure (import, parse, normalize, or an empty/degenerate dataset)
 * resolves to an empty array — the layer renders nothing rather than throwing,
 * keeping the globe stable.
 *
 * @param signal - Optional AbortSignal; when already aborted, resolves to `[]`.
 * @returns Array of normalized {@link Pipeline} records (possibly empty).
 */
export async function fetchPipelines(signal?: AbortSignal): Promise<Pipeline[]> {
  if (signal?.aborted) return [];

  const cached = await getCached();
  if (cached) return cached;

  try {
    const mod = (await import('./data/pipelines.json')) as { default: unknown };
    if (signal?.aborted) return [];

    const pipelines = parsePipelinesResponse(mod.default);
    if (pipelines.length === 0) {
      if (import.meta.env.DEV) {
        console.warn('[pipelines] static dataset normalized to 0 pipelines');
      }
      return [];
    }

    if (import.meta.env.DEV) {
      console.info(`[pipelines] loaded ${pipelines.length} pipelines from static dataset`);
    }

    await setCached(pipelines);
    return pipelines;
  } catch (err) {
    if (import.meta.env.DEV) {
      console.warn(
        `[pipelines] failed to load static dataset: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return [];
  }
}
