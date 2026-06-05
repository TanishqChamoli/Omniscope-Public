import type { Volcano, VolcanoStatus, VolcanoAlertLevel } from './types';
import { eonetEventSchema, eonetResponseSchema, usgsVolcanoSchema } from './types';
import fallbackData from './fallback.json';

// NASA EONET — global activity feed. CORS `*`, no auth, no proxy required.
const EONET_BASE = import.meta.env.VITE_EONET_BASE_URL ?? 'https://eonet.gsfc.nasa.gov/api/v3';
// USGS Volcano Hazards — US enrichment (alert levels). CORS `*`, no proxy required.
const USGS_VOLCANO_BASE =
  import.meta.env.VITE_USGS_VOLCANO_BASE_URL ?? 'https://volcanoes.usgs.gov';

const EONET_URL = `${EONET_BASE}/events?category=volcanoes&status=open`;
const USGS_URL = `${USGS_VOLCANO_BASE}/vsc/api/volcanoApi/elevated`;

/** Reason the live data fetch failed (exposed for UI status messages). */
export type FetchFailReason = string | null;

export interface VolcanoFetchResult {
  volcanoes: Volcano[];
  isFallback: boolean;
  failReasons: string[];
}

function toNum(v: number | string): number {
  return typeof v === 'string' ? parseFloat(v) : v;
}

/**
 * Extract the Smithsonian GVP volcano number from an EONET event's sources.
 * EONET cross-references GVP via a `vn=NNNNNN` query parameter on the
 * `SIVolcano` source URL (e.g. `https://volcano.si.edu/volcano.cfm?vn=343050`).
 * Returns the number as a string, or `null` if no such reference exists.
 */
function extractSmithsonianNumber(
  sources?: Array<{ id: string; url: string }>,
): string | null {
  if (!sources) return null;
  for (const src of sources) {
    const match = src.url.match(/[?&]vn=(\d+)/);
    if (match && match[1]) return match[1];
  }
  return null;
}

/**
 * Split an EONET event title (`"<Name> Volcano, <Country>"`) into the volcano
 * name and country. Strips the redundant trailing " Volcano" from the name and
 * preserves parentheticals in the country (e.g. "Reunion (France)").
 */
function parseEonetTitle(title: string): { name: string; country: string } {
  const commaIndex = title.indexOf(',');
  const namePart = commaIndex === -1 ? title : title.slice(0, commaIndex);
  const countryPart = commaIndex === -1 ? '' : title.slice(commaIndex + 1);
  const name = namePart.replace(/\s+Volcano$/i, '').trim();
  const country = countryPart.trim() || 'Unknown';
  return { name, country };
}

function usgsAlertToStatus(alert?: string): VolcanoStatus {
  if (!alert) return 'unrest';
  const lower = alert.toLowerCase();
  if (lower === 'warning') return 'erupting';
  if (lower === 'watch' || lower === 'advisory') return 'unrest';
  return 'quiet';
}

function normalizeAlertLevel(raw?: string): VolcanoAlertLevel {
  if (!raw) return null;
  const map: Record<string, VolcanoAlertLevel> = {
    warning: 'Warning',
    watch: 'Watch',
    advisory: 'Advisory',
    normal: 'Normal',
  };
  return map[raw.toLowerCase()] ?? null;
}

/**
 * Safely parse a JSON response, detecting HTML/Cloudflare challenge pages.
 * Returns the parsed JSON or throws with a descriptive error.
 */
async function safeParseJson(response: Response, source: string): Promise<unknown> {
  const contentType = response.headers.get('content-type') ?? '';

  if (contentType.includes('text/html')) {
    const snippet = (await response.text()).slice(0, 200);
    throw new Error(
      `${source} returned HTML instead of JSON (likely Cloudflare block): ${snippet}`,
    );
  }

  const text = await response.text();

  if (!text.trim().startsWith('{') && !text.trim().startsWith('[')) {
    throw new Error(
      `${source} returned non-JSON response: "${text.slice(0, 120)}"`,
    );
  }

  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(
      `${source} JSON parse error: ${err instanceof Error ? err.message : String(err)} — first 100 chars: "${text.slice(0, 100)}"`,
    );
  }
}

/**
 * Fetch currently-active volcanoes from the NASA EONET events API.
 *
 * EONET only lists currently-open volcanic events (`?status=open`), so every
 * record is treated as `unrest` (EONET does not distinguish eruption vs. unrest;
 * the USGS merge step refines US volcanoes with explicit alert levels). The GVP
 * volcano number is extracted from the event's `SIVolcano` source when present
 * so the inspector can deep-link to the Smithsonian profile page.
 *
 * Returns normalized Volcano records or throws on failure.
 */
async function fetchEonet(signal?: AbortSignal): Promise<Volcano[]> {
  const response = await fetch(EONET_URL, { signal });
  if (!response.ok) {
    throw new Error(`EONET API error: ${response.status} ${response.statusText}`);
  }

  const json = await safeParseJson(response, 'EONET');

  const envelope = eonetResponseSchema.safeParse(json);
  if (!envelope.success) {
    throw new Error(
      `Unexpected EONET response structure — keys: ${json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json}`,
    );
  }

  const volcanoes: Volcano[] = [];
  const seen = new Set<string>();
  let parseErrors = 0;

  for (const raw of envelope.data.events) {
    const result = eonetEventSchema.safeParse(raw);
    if (!result.success) {
      parseErrors++;
      if (parseErrors <= 3) {
        console.warn('[volcanoes] EONET event parse error:', result.error.issues);
      }
      continue;
    }

    const event = result.data;
    const id = `eonet-${event.id}`;
    if (seen.has(id)) continue;

    // Use the most recent geometry observation for current position.
    const latestGeometry = event.geometry[event.geometry.length - 1];
    const longitude = latestGeometry?.coordinates[0];
    const latitude = latestGeometry?.coordinates[1];
    if (longitude === undefined || latitude === undefined) {
      parseErrors++;
      continue;
    }
    seen.add(id);

    // GeoJSON order: [lon, lat].
    const { name, country } = parseEonetTitle(event.title);

    volcanoes.push({
      id,
      name,
      latitude,
      longitude,
      elevation: 0,
      country,
      status: 'unrest',
      lastEruption: latestGeometry?.date ?? null,
      alertLevel: null,
      source: 'eonet',
      smithsonianNumber: extractSmithsonianNumber(event.sources),
      volcanoType: null,
      description: event.description ?? null,
    });
  }

  if (parseErrors > 0) {
    console.warn(`[volcanoes] EONET: ${parseErrors}/${envelope.data.events.length} events failed schema validation`);
  }

  return volcanoes;
}

/**
 * Fetch elevated US volcanoes from the USGS Volcano Hazards API.
 */
async function fetchUsgs(signal?: AbortSignal): Promise<Volcano[]> {
  const response = await fetch(USGS_URL, { signal });
  if (!response.ok) {
    throw new Error(`USGS Volcano API error: ${response.status} ${response.statusText}`);
  }

  const json = await safeParseJson(response, 'USGS');

  let entries: unknown[];
  if (Array.isArray(json)) {
    entries = json;
  } else if (json && typeof json === 'object' && 'volcanoList' in json) {
    entries = (json as Record<string, unknown>).volcanoList as unknown[];
  } else {
    throw new Error(
      `Unexpected USGS response structure — keys: ${json && typeof json === 'object' ? Object.keys(json).join(', ') : typeof json}`,
    );
  }

  const volcanoes: Volcano[] = [];
  let parseErrors = 0;

  for (const raw of entries) {
    const result = usgsVolcanoSchema.safeParse(raw);
    if (!result.success) {
      parseErrors++;
      if (parseErrors <= 3) {
        console.warn('[volcanoes] USGS entry parse error:', result.error.issues);
      }
      continue;
    }

    const entry = result.data;
    const id = `usgs-${entry.vName.toLowerCase().replace(/\s+/g, '-')}`;

    volcanoes.push({
      id,
      name: entry.vName,
      latitude: toNum(entry.lat),
      longitude: toNum(entry.long),
      elevation: 0,
      country: 'United States',
      status: usgsAlertToStatus(entry.alertLevel),
      lastEruption: null,
      alertLevel: normalizeAlertLevel(entry.alertLevel),
      source: 'usgs',
      smithsonianNumber: entry.vnum != null ? String(entry.vnum) : null,
      description: entry.noticeSynopsis ?? null,
    });
  }

  if (parseErrors > 0) {
    console.warn(`[volcanoes] USGS: ${parseErrors}/${entries.length} entries failed schema validation`);
  }

  return volcanoes;
}

/**
 * Load the static fallback list of ~50 well-known active volcanoes.
 */
function loadFallback(): Volcano[] {
  return (fallbackData as Array<{
    id: string;
    name: string;
    latitude: number;
    longitude: number;
    elevation: number;
    country: string;
    status: VolcanoStatus;
    lastEruption: string | null;
    alertLevel: VolcanoAlertLevel;
  }>).map((v) => ({ ...v, source: 'fallback' as const }));
}

/**
 * Fetch volcanoes from the NASA EONET and USGS Volcano Hazards APIs.
 *
 * EONET provides the global activity list; USGS enriches US volcanoes with
 * explicit alert levels. Records are merged on the Smithsonian volcano number
 * (`smithsonianNumber` / USGS `vnum`) when available, falling back to a
 * case-insensitive name match. `isFallback` is only `true` when BOTH live
 * sources fail and the static dataset is used.
 *
 * @param signal - Optional AbortSignal for cancellation
 * @returns Fetch result with volcanoes, fallback indicator, and failure reasons
 */
export async function fetchVolcanoes(signal?: AbortSignal): Promise<VolcanoFetchResult> {
  const results: Volcano[] = [];
  let anySuccess = false;
  const failReasons: string[] = [];

  try {
    const eonet = await fetchEonet(signal);
    results.push(...eonet);
    anySuccess = true;
    console.info(`[volcanoes] EONET: ${eonet.length} active volcanoes loaded`);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    failReasons.push(`EONET: ${reason}`);
    console.warn('[volcanoes] EONET fetch failed:', reason);
  }

  try {
    const usgs = await fetchUsgs(signal);
    anySuccess = true;
    console.info(`[volcanoes] USGS: ${usgs.length} elevated volcanoes loaded`);

    // Merge: USGS data enriches existing entries (by GVP number, else name) or adds new ones.
    const byNumber = new Map(
      results.filter((v) => v.smithsonianNumber).map((v) => [v.smithsonianNumber as string, v]),
    );
    const byName = new Map(results.map((v) => [v.name.toLowerCase(), v]));
    for (const uv of usgs) {
      const existing =
        (uv.smithsonianNumber ? byNumber.get(uv.smithsonianNumber) : undefined) ??
        byName.get(uv.name.toLowerCase());
      if (existing) {
        existing.alertLevel = uv.alertLevel;
        if (uv.description && !existing.description) {
          existing.description = uv.description;
        }
        if (uv.status === 'erupting' || (uv.status === 'unrest' && existing.status === 'quiet')) {
          existing.status = uv.status;
        }
      } else {
        results.push(uv);
      }
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    failReasons.push(`USGS: ${reason}`);
    console.warn('[volcanoes] USGS fetch failed:', reason);
  }

  if (!anySuccess || results.length === 0) {
    console.warn('[volcanoes] both live sources unavailable — using static fallback dataset');
    return {
      volcanoes: loadFallback(),
      isFallback: true,
      failReasons,
    };
  }

  return { volcanoes: results, isFallback: false, failReasons };
}
