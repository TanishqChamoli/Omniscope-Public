// Live GPS-jamming detection collector.
//
// Complements the external GPSJam.org daily feed (which lags ~24h) with a
// self-computed, ~30-second-fresh signal. Every cycle it:
//   1. pulls the latest in-window snapshot per aircraft that broadcasts a
//      navigation-integrity reading (nic / nac_p),
//   2. bins each aircraft to its H3 res-4 cell (≈60km, matching GPSJam tiles),
//   3. classifies it good/bad, counts per hex, and
//   4. writes one row per *jammed* hex (>= MIN_AIRCRAFT and badPct above
//      threshold) to `jamming_windows`, replacing the prior cycle.
// /api/gpsjam/live then serves the most recent window.
//
// The classification rule mirrors the canonical, unit-tested spec in
// src/lib/gpsjam/types.ts (`classifyIntegrity`). The proxy is a separate
// Docker-built package and cannot import from src/, so the trivial rule is
// duplicated here; the frontend tests pin the shared behaviour.

import { latLngToCell } from 'h3-js';
import { registerCollector } from './registry.mjs';
import { getRecentIntegrity, replaceJammingWindows } from './queries.mjs';

/** Registry name for the live GPS-jamming collector. */
export const JAMMING_COLLECTOR_NAME = 'gps-jamming-live';

const POLL_INTERVAL_MS = 30_000; // 30 seconds (registry/DB may override)
const WINDOW_MINUTES = 15; // rolling aggregation window
const H3_RESOLUTION = 4; // ~60km hexes — matches the GPSJam.org H3 tiles
const MIN_AIRCRAFT = 5; // ignore sparse hexes (statistically meaningless)
const BAD_PCT_THRESHOLD = 0.3; // emit a hex only when >30% of aircraft are bad

/**
 * Classify one aircraft's GPS health from its broadcast navigation-integrity
 * fields.
 *
 * Returns `'bad'` when navigation integrity is lost (`nic === 0`) or position
 * accuracy is degraded (`nacP <= 4`) — both classic jamming/spoofing
 * signatures — and `'good'` otherwise. Returns `null` when neither field is
 * present (no signal; the caller should skip the aircraft).
 *
 * Mirrors `classifyIntegrity` in src/lib/gpsjam/types.ts.
 *
 * @param {number|null|undefined} nic - Navigation Integrity Category (0-11)
 * @param {number|null|undefined} nacP - Navigation Accuracy Category-Position (0-11)
 * @returns {'good'|'bad'|null}
 */
export function classifyIntegrity(nic, nacP) {
  const hasNic = typeof nic === 'number' && Number.isFinite(nic);
  const hasNacP = typeof nacP === 'number' && Number.isFinite(nacP);
  if (!hasNic && !hasNacP) return null;
  if (hasNic && nic === 0) return 'bad';
  if (hasNacP && nacP <= 4) return 'bad';
  return 'good';
}

/**
 * Aggregate per-aircraft integrity samples into per-hex jamming windows.
 *
 * Each sample is one aircraft already binned to its H3 cell. Samples that can't
 * be classified (no nic/nac_p) are ignored. A hex is emitted only when it has
 * at least `minAircraft` classified aircraft AND its bad fraction exceeds
 * `badPctThreshold`.
 *
 * @param {Array<{hex:string, nic:number|null, nacP:number|null}>} samples
 * @param {{minAircraft?:number, badPctThreshold?:number}} [opts]
 * @returns {Array<{hex:string, goodCount:number, badCount:number, badPct:number}>}
 *   Jammed hexes only; `badPct` is a fraction in (threshold, 1].
 */
export function aggregateHexes(samples, opts = {}) {
  const minAircraft = opts.minAircraft ?? MIN_AIRCRAFT;
  const threshold = opts.badPctThreshold ?? BAD_PCT_THRESHOLD;

  /** @type {Map<string, {good:number, bad:number}>} */
  const counts = new Map();
  for (const s of samples) {
    const cls = classifyIntegrity(s.nic, s.nacP);
    if (cls === null) continue;
    let c = counts.get(s.hex);
    if (!c) {
      c = { good: 0, bad: 0 };
      counts.set(s.hex, c);
    }
    if (cls === 'bad') c.bad += 1;
    else c.good += 1;
  }

  const out = [];
  for (const [hex, c] of counts) {
    const total = c.good + c.bad;
    if (total < minAircraft) continue;
    const badPct = c.bad / total;
    if (badPct <= threshold) continue;
    out.push({ hex, goodCount: c.good, badCount: c.bad, badPct });
  }
  return out;
}

/**
 * Bin raw integrity rows (from {@link getRecentIntegrity}) to H3 cells.
 * Rows with non-finite coordinates, or coordinates H3 rejects, are dropped.
 *
 * @param {Array<{lat:number, lon:number, nic:number|null, nac_p:number|null}>} rows
 * @param {number} [resolution]
 * @returns {Array<{hex:string, nic:number|null, nacP:number|null}>}
 */
export function binSamplesToHexes(rows, resolution = H3_RESOLUTION) {
  const samples = [];
  for (const r of rows) {
    if (typeof r.lat !== 'number' || typeof r.lon !== 'number') continue;
    if (!Number.isFinite(r.lat) || !Number.isFinite(r.lon)) continue;
    if (r.lat < -90 || r.lat > 90 || r.lon < -180 || r.lon > 180) continue;
    let hex;
    try {
      hex = latLngToCell(r.lat, r.lon, resolution);
    } catch {
      continue; // H3 rejected the coordinate
    }
    samples.push({ hex, nic: r.nic, nacP: r.nac_p });
  }
  return samples;
}

/**
 * Create and register the live GPS-jamming collector against a Postgres pool.
 * Registration hands the poll lifecycle (interval, overlap guard, stats) to the
 * collector registry — identical to the flights collector.
 *
 * @param {import('pg').Pool} pool
 * @returns {{stop: () => void}} No-op stop handle (the registry owns the timer)
 */
export function createJammingCollector(pool) {
  async function poll() {
    const windowEnd = new Date();
    const windowStart = new Date(windowEnd.getTime() - WINDOW_MINUTES * 60 * 1_000);

    const rows = await getRecentIntegrity(pool, WINDOW_MINUTES);
    const samples = binSamplesToHexes(rows);
    const jammed = aggregateHexes(samples);

    await replaceJammingWindows(pool, {
      windowStart: windowStart.toISOString(),
      windowEnd: windowEnd.toISOString(),
      rows: jammed,
    });

    // The registry uses `newSnapshots` for throughput + last_batch_size — report
    // the number of jammed hexes written this cycle.
    return { newSnapshots: jammed.length };
  }

  registerCollector({
    name: JAMMING_COLLECTOR_NAME,
    intervalMs: POLL_INTERVAL_MS,
    enabled: true,
    poll,
  });

  return { stop() { /* registry owns the interval; nothing extra to tear down */ } };
}
