/**
 * Shareable URL state — pure codec.
 *
 * Encodes/decodes a {@link ShareState} to/from a compact, human-ish `key=value`
 * fragment string (joined by `&`), e.g.
 *
 * ```
 * s=1&v=12.5,48.2,1500000,355,-85&m=dark&q=balanced&sm=3D&l=flights,ships&ev=acled,gdacs
 * ```
 *
 * The string is designed to live in the URL hash (`#…`). It is intentionally
 * NOT `URLSearchParams`-encoded so layer ids / numbers stay readable; every
 * token we emit is already URL-safe (`[a-z0-9.,_-]`).
 *
 * This module is PURE — no DOM, store, or Cesium runtime access — so it is
 * fully unit-testable. `decodeShareState` is total: it never throws and returns
 * `null` for anything it cannot confidently parse.
 */
import type { GlobeMode, RenderQuality } from '@/lib/cesium';
import type { SceneMode } from '@/store/useAppStore';
import {
  EVENT_SUBSOURCES,
  GLOBE_MODES,
  RENDER_QUALITIES,
  SCENE_MODES,
  SCHEMA_VERSION,
  SHAREABLE_LAYER_IDS,
  type CameraPose,
  type ShareableLayerId,
  type ShareState,
} from './types';

/** Round `n` to `dp` decimal places, returning a finite number. */
function round(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

/** Normalise a heading into the `[0, 360)` range. */
function normHeading(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Serialize a {@link ShareState} into the fragment string (without a leading
 * `#`). Default / zero-valued optional fields are omitted to keep links short;
 * the schema version and (when known) the camera + appearance presets are
 * always included so a decoded link restores an exact view.
 */
export function encodeShareState(state: ShareState): string {
  const parts: string[] = [`s=${SCHEMA_VERSION}`];

  if (state.camera) {
    const c = state.camera;
    parts.push(
      `v=${round(c.longitude, 5)},${round(c.latitude, 5)},${round(c.height, 0)},` +
        `${round(normHeading(c.heading), 1)},${round(clamp(c.pitch, -90, 90), 1)}`,
    );
  }

  if (state.globeMode) parts.push(`m=${state.globeMode}`);
  if (state.renderQuality) parts.push(`q=${state.renderQuality}`);
  if (state.sceneMode) parts.push(`sm=${state.sceneMode}`);

  if (state.loadAll) parts.push('la=1');
  if (typeof state.flightMinKts === 'number' && state.flightMinKts > 0) {
    parts.push(`f=${Math.round(state.flightMinKts)}`);
  }
  if (typeof state.shipMinKts === 'number' && state.shipMinKts > 0) {
    parts.push(`sp=${Math.round(state.shipMinKts)}`);
  }

  if (state.layers.length > 0) {
    parts.push(`l=${state.layers.join(',')}`);
  }

  if (state.events) {
    const on = EVENT_SUBSOURCES.filter((s) => state.events![s]);
    parts.push(`ev=${on.join(',')}`);
  }

  return parts.join('&');
}

/** Parse the raw fragment into a key→value map, tolerating `#`/`?` prefixes. */
function parsePairs(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  let s = raw.trim();
  if (s.startsWith('#')) s = s.slice(1);
  if (s.startsWith('?')) s = s.slice(1);
  if (!s) return map;
  for (const pair of s.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const key = pair.slice(0, eq);
    const value = pair.slice(eq + 1);
    if (!map.has(key)) map.set(key, value);
  }
  return map;
}

function parseCamera(raw: string | undefined): CameraPose | undefined {
  if (!raw) return undefined;
  const nums = raw.split(',').map(Number);
  if (nums.length !== 5 || !nums.every((n) => Number.isFinite(n))) return undefined;
  const lon = nums[0]!;
  const lat = nums[1]!;
  const height = nums[2]!;
  const heading = nums[3]!;
  const pitch = nums[4]!;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90 || height <= 0) return undefined;
  return {
    longitude: lon,
    latitude: lat,
    height,
    heading: normHeading(heading),
    pitch: clamp(pitch, -90, 90),
  };
}

/**
 * Parse a fragment string into a {@link ShareState}. Returns `null` when the
 * input is empty, the schema version is missing/unrecognised, or anything is
 * structurally invalid. Individual malformed fields (bad camera, unknown layer
 * ids, out-of-set enums) are silently dropped rather than failing the whole
 * parse — a partial restore is always preferable to a crash.
 */
export function decodeShareState(raw: string | null | undefined): ShareState | null {
  if (raw == null) return null;
  try {
    const map = parsePairs(raw);
    if (map.size === 0) return null;
    if (map.get('s') !== String(SCHEMA_VERSION)) return null;

    const out: ShareState = { layers: [] };

    const camera = parseCamera(map.get('v'));
    if (camera) out.camera = camera;

    const l = map.get('l');
    if (l) {
      const valid = new Set<string>(SHAREABLE_LAYER_IDS);
      const seen = new Set<ShareableLayerId>();
      for (const id of l.split(',')) {
        if (valid.has(id)) seen.add(id as ShareableLayerId);
      }
      out.layers = Array.from(seen);
    }

    const m = map.get('m');
    if (m && (GLOBE_MODES as readonly string[]).includes(m)) out.globeMode = m as GlobeMode;

    const q = map.get('q');
    if (q && (RENDER_QUALITIES as readonly string[]).includes(q)) {
      out.renderQuality = q as RenderQuality;
    }

    const sm = map.get('sm');
    if (sm && (SCENE_MODES as readonly string[]).includes(sm)) out.sceneMode = sm as SceneMode;

    if (map.get('la') === '1') out.loadAll = true;

    const f = map.get('f');
    if (f !== undefined) {
      const n = Number(f);
      if (Number.isFinite(n) && n >= 0) out.flightMinKts = Math.round(n);
    }

    const sp = map.get('sp');
    if (sp !== undefined) {
      const n = Number(sp);
      if (Number.isFinite(n) && n >= 0) out.shipMinKts = Math.round(n);
    }

    const ev = map.get('ev');
    if (ev !== undefined) {
      const on = new Set(ev.split(',').filter(Boolean));
      out.events = {
        acled: on.has('acled'),
        gdacs: on.has('gdacs'),
        gdelt: on.has('gdelt'),
      };
    }

    return out;
  } catch {
    return null;
  }
}
