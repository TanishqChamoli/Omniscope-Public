// proxy/db/vesselfinderCollector.mjs
//
// Always-on, server-side VesselFinder snapshot collector.
//
// VesselFinder is an UNOFFICIAL, undocumented binary endpoint (see
// proxy/vesselfinderSource.mjs + proxy/vesselfinderDecoder.mjs). This collector
// fetches a global snapshot every ~2 minutes and MERGES the decoded vessels into
// the SAME in-memory `shipCache` that the always-on AIS WebSocket populates, so
// `GET /api/ships/global` transparently serves the union (AIS ∪ VesselFinder)
// for every user — no per-user opt-in required.
//
// Merge / dedup policy (keyed by MMSI):
//   • A vessel seen by BOTH AIS and VesselFinder keeps the LIVE AIS record for
//     position/kinematics (AIS is real-time); VF only fills STATIC fields AIS
//     lacks (name, type, flag). The entry stays tagged source:'ais'.
//   • A vessel seen ONLY by VesselFinder is added (source:'vesselfinder') so
//     coverage improves where AIS terrestrial receivers are sparse (mid-ocean,
//     Strait of Hormuz, Persian Gulf).
//   • VF SFL gap-fills have no MMSI. Rather than key them by raw position
//     (which minted a NEW key every cycle as the blip moved → orphaned ghosts,
//     unbounded cache growth, no continuous track), each blip is CORRELATED to
//     the nearest existing SFL track within a plausible movement budget and
//     REUSES that track's stable synthetic id (`vfsfl:<n>`); unmatched blips
//     mint a fresh stable id that persists across cycles. AIS is never a
//     correlation target — VF↔VF only, so AIS keeps any MMSI it owns.
//   • Entries older than UNION_WINDOW_MS are evicted every cycle (mirrors the
//     AIS path), so the cache self-maintains even if the AIS stream is idle.
//
// Politeness: the fetch itself (vesselfinderSource.mjs) is a shared, cached,
// fail-safe, never-throwing client. This collector skips a cycle (logs + returns
// 0) on any upstream error rather than crashing, and its default interval is
// ~110 s — just under the source's 2-min cache TTL so the cache stays warm and
// the `/api/ships/vesselfinder` route never triggers its own upstream fetch.

import { registerCollector } from './registry.mjs';
import { refreshVesselFinderData } from '../vesselfinderSource.mjs';
import {
  getShipCache,
  computeShipType,
  mmsiToFlag,
  isRealMmsi,
  UNION_WINDOW_MS,
} from './shipsCollector.mjs';
import { haversineMeters } from './geo.mjs';

/** Registry name for the VesselFinder snapshot collector. */
export const VESSELFINDER_COLLECTOR_NAME = 'vesselfinder';

/**
 * Poll interval — ~110 s. Deliberately just below the source's VF_CACHE_TTL_MS
 * (120 s) so the collector is the sole refresher and the shared cache is always
 * warm for the HTTP route. Registry/admin may override; the registry clamps to
 * [1 s, 1 h].
 */
export const VF_POLL_INTERVAL_MS = 110_000;

const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Tunable parameters for VF SFL gap-fill cross-poll correlation.
 *
 * A no-MMSI SFL blip is matched to an existing SFL track when it lies within a
 * movement budget = elapsed-time × maxKnots, clamped to [floorMeters, capMeters].
 * The floor absorbs position jitter / quantization between cycles; the cap stops
 * implausibly long correlation hops from fusing unrelated vessels.
 */
export const VF_CORRELATION_DEFAULTS = Object.freeze({
  maxKnots: 35,        // generous upper bound on plausible vessel speed
  floorMeters: 800,    // min search radius — absorbs SFL position jitter
  capMeters: 10_000,   // never correlate across more than 10 km in one hop
});

/** Knots → metres per second (1 knot = 1852 m / 3600 s). */
const KNOTS_TO_MPS = 1852 / 3600;

/**
 * Plausible distance (metres) a vessel could travel between two sightings,
 * given the elapsed time and a maximum plausible speed, clamped to a sane band.
 *
 * @param {number} elapsedMs - Time since the candidate track was last seen
 * @param {{maxKnots:number, floorMeters:number, capMeters:number}} [params]
 * @returns {number} Search radius in metres
 */
export function movementBudgetMeters(elapsedMs, params = VF_CORRELATION_DEFAULTS) {
  const { maxKnots, floorMeters, capMeters } = { ...VF_CORRELATION_DEFAULTS, ...params };
  const budget = (Math.max(0, elapsedMs) / 1000) * maxKnots * KNOTS_TO_MPS;
  return Math.min(capMeters, Math.max(floorMeters, budget));
}

/**
 * Nearest-neighbour correlation for a no-MMSI VF SFL gap-fill blip.
 *
 * Scans the cache for the CLOSEST VF-owned SFL entry (key prefixed `vfsfl:`,
 * source `vesselfinder`) that (a) lies within its own movement budget of the
 * blip and (b) has not already been claimed by another blip this cycle. AIS-
 * owned entries are never candidates — correlation is VF↔VF only, so AIS stays
 * authoritative for any MMSI it owns.
 *
 * Read-only with respect to the cache (pure given the cache + claimed set); the
 * caller mutates the cache and mints a new id when no match is returned.
 *
 * @param {{lat:number, lon:number}} blip - Incoming SFL position
 * @param {Map<string, object>} cache - Shared shipCache (read only)
 * @param {number} nowMs - Current epoch ms (drives each candidate's elapsed budget)
 * @param {Set<string>} [claimed] - Keys already matched/minted this cycle (skipped)
 * @param {{maxKnots:number, floorMeters:number, capMeters:number}} [params]
 * @returns {{matchedKey: string|null, distanceMeters: number|null}}
 */
export function correlateVfBlip(blip, cache, nowMs, claimed, params = VF_CORRELATION_DEFAULTS) {
  const lat = blip?.lat;
  const lon = blip?.lon;
  if (!isFiniteNum(lat) || !isFiniteNum(lon)) return { matchedKey: null, distanceMeters: null };

  let bestKey = null;
  let bestDist = Infinity;
  for (const [k, v] of cache) {
    if (typeof k !== 'string' || !k.startsWith('vfsfl:')) continue; // VF SFL tracks only
    if (v?.source !== 'vesselfinder') continue;                     // never correlate onto AIS
    if (claimed && claimed.has(k)) continue;                        // one blip per track per cycle
    if (!isFiniteNum(v.lat) || !isFiniteNum(v.lon)) continue;
    const d = haversineMeters(lat, lon, v.lat, v.lon);
    if (d > bestDist) continue;                                     // can't beat current best
    const elapsedMs = nowMs - (isFiniteNum(v.lastSeen) ? v.lastSeen : nowMs);
    if (d <= movementBudgetMeters(elapsedMs, params)) { bestKey = k; bestDist = d; }
  }
  return { matchedKey: bestKey, distanceMeters: bestKey ? bestDist : null };
}

/**
 * Monotonic source of STABLE synthetic ids for unmatched VF SFL blips. The
 * `vfsfl:` prefix is preserved so the frontend (ShipLayer) keeps treating these
 * as gap-fill blips. The counter is process-local and resets on restart — fine,
 * since the in-memory shipCache resets with it.
 */
let _sflIdCounter = 0;
function mintSflKey() {
  return `vfsfl:${++_sflIdCounter}`;
}

/**
 * Merge a batch of decoded VesselFinder ships into the shared rolling-union
 * ship cache, applying the AIS-preferred dedup policy, then evict stale entries.
 *
 * Pure with respect to its inputs (mutates the passed `cache` map in place) and
 * exported for unit testing without a live network/WebSocket.
 *
 * @param {Map<string, object>} cache - The shared shipCache (mutated in place)
 * @param {Array<{mmsi?:string, name?:string, lat:number, lon:number, sog:number,
 *   cog:number, shipType:string, source:'vesselfinder'}>} vfShips - Decoded VF vessels
 * @param {number} nowMs - Current epoch ms; stamps `lastSeen` on VF-owned entries
 * @param {number} cutoffMs - Epoch ms threshold; entries with `lastSeen < cutoffMs` are evicted
 * @returns {{upserted:number, enriched:number, evicted:number, skipped:number}}
 *   upserted = VF-owned entries written; enriched = AIS entries given a static
 *   patch; evicted = stale entries removed; skipped = invalid VF records ignored
 */
export function mergeVesselFinderIntoCache(cache, vfShips, nowMs, cutoffMs, correlationParams = VF_CORRELATION_DEFAULTS) {
  let upserted = 0;
  let enriched = 0;
  let skipped = 0;
  const claimedSflKeys = new Set(); // SFL keys matched/minted this cycle — never reused twice

  for (const vf of vfShips ?? []) {
    const lat = vf?.lat;
    const lon = vf?.lon;
    if (!isFiniteNum(lat) || !isFiniteNum(lon)) { skipped++; continue; }
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) { skipped++; continue; }
    if (lat === 0 && lon === 0) { skipped++; continue; } // null-island

    const realMmsi = isRealMmsi(vf.mmsi);

    let key;
    if (realMmsi) {
      key = vf.mmsi;
    } else {
      // No-MMSI SFL gap-fill: correlate to the nearest existing SFL track within
      // a plausible movement budget so a MOVING blip refreshes the SAME entry
      // across polls (stable identity) instead of minting a fresh position-hash
      // key every cycle (which orphaned the old key → ghost build-up, unbounded
      // cache growth, billboard churn). Unmatched → mint a stable synthetic id.
      const { matchedKey } = correlateVfBlip(vf, cache, nowMs, claimedSflKeys, correlationParams);
      key = matchedKey ?? mintSflKey();
      claimedSflKeys.add(key);
    }
    const existing = cache.get(key);

    // ── AIS owns this MMSI → AIS is authoritative for position + lifecycle ──
    // Only fill STATIC fields AIS is missing. Never touch lat/lon/sog/cog/
    // heading/lastSeen so AIS stays fully in control of motion and eviction.
    if (existing && existing.source !== 'vesselfinder') {
      const patch = {};
      if (!existing.name && vf.name) patch.name = vf.name;
      if (existing.flag == null && realMmsi) {
        const f = mmsiToFlag(key);
        if (f) patch.flag = f;
      }
      // Type: only when AIS has no usable classification yet. computeShipType
      // reads the AIS numeric code / navStatus; VF's pre-classified shipType
      // string bridges the gap until AIS ShipStaticData arrives.
      if (
        vf.shipType && vf.shipType !== 'other' &&
        computeShipType(existing) === 'other' &&
        (!existing.shipType || existing.shipType === 'other')
      ) {
        patch.shipType = vf.shipType;
      }
      if (Object.keys(patch).length > 0) {
        cache.set(key, { ...existing, ...patch });
        enriched++;
      }
      continue;
    }

    // ── VF-only vessel (no AIS sighting, or previously VF) → VF owns it ──
    cache.set(key, {
      ...(existing ?? {}),
      mmsi: key,
      lat,
      lon,
      sog: isFiniteNum(vf.sog) ? vf.sog : 0,
      cog: isFiniteNum(vf.cog) ? vf.cog : 0,
      heading: isFiniteNum(vf.cog) ? vf.cog : 0, // VF has no true heading → use COG
      navStatus: 15, // AIS "not defined" — VF does not expose nav status
      name: vf.name || existing?.name || '',
      shipType: vf.shipType || existing?.shipType || 'other',
      flag: realMmsi ? mmsiToFlag(key) : (existing?.flag ?? null),
      source: 'vesselfinder',
      lastSeen: nowMs,
    });
    upserted++;
  }

  // Eviction — keep the cache self-maintaining even if the AIS path is idle
  // (e.g. AISSTREAM_API_KEY unset). Same rolling window as applyShipUnionUpdate.
  let evicted = 0;
  for (const [k, v] of cache) {
    if (v.lastSeen < cutoffMs) {
      cache.delete(k);
      evicted++;
    }
  }

  return { upserted, enriched, evicted, skipped };
}

/**
 * Create and register the always-on VesselFinder snapshot collector.
 *
 * Registration hands the poll lifecycle (interval, overlap guard, stats, admin
 * pause/resume) to the collector registry — identical to the GDELT/jamming
 * collectors. No DB or pool is required: this collector merges into the shared
 * in-memory shipCache, which `/api/ships/global` already serves.
 *
 * @returns {{stop: () => void}} No-op stop handle (the registry owns the timer)
 */
export function createVesselfinderCollector() {
  async function poll() {
    // refreshVesselFinderData never throws — it returns { ships, error? }.
    const data = await refreshVesselFinderData();
    const ships = Array.isArray(data?.ships) ? data.ships : [];

    if (data?.error) {
      // Fail-safe: a sick upstream skips the cycle, never crashes the collector.
      console.warn(`[vesselfinder] upstream error — skipping merge this cycle: ${data.error}`);
      return { newSnapshots: 0 };
    }
    if (ships.length === 0) {
      console.info('[vesselfinder] 0 ships returned — nothing to merge this cycle');
      return { newSnapshots: 0 };
    }

    const cache = getShipCache();
    const nowMs = Date.now();
    const stats = mergeVesselFinderIntoCache(cache, ships, nowMs, nowMs - UNION_WINDOW_MS);

    console.info(
      `[vesselfinder] merged ${ships.length} VF ships → ${stats.upserted} vf-owned, ` +
      `${stats.enriched} ais-enriched, ${stats.evicted} evicted, ${stats.skipped} skipped ` +
      `(cache size ${cache.size})`,
    );

    // The registry uses `newSnapshots` for throughput + last_batch_size — report
    // the number of cache writes (VF-owned upserts + AIS static enrichments).
    return { newSnapshots: stats.upserted + stats.enriched };
  }

  registerCollector({
    name: VESSELFINDER_COLLECTOR_NAME,
    intervalMs: VF_POLL_INTERVAL_MS,
    enabled: true,
    poll,
  });

  return { stop() { /* registry owns the interval; nothing extra to tear down */ } };
}
