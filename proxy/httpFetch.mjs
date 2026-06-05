// proxy/httpFetch.mjs
//
// Small shared HTTP(S) text-fetch helpers for the slow-changing, proxy-cached
// intel/infra layers (OFAC sanctions, NGA seaports, OSM military bases). These
// three modules each need the same polite-client plumbing — an identifying
// User-Agent, IPv4-forced + timeout-guarded requests, transparent gzip/deflate/
// brotli decoding, and (for GET) redirect following — so it lives here once
// instead of being triplicated.
//
// Design notes:
//   • Returns the DECODED body as a UTF-8 string plus the status + headers; the
//     caller decides what a non-2xx means (these helpers do NOT throw on 4xx/5xx,
//     they only reject on transport/timeout/decetompress failures).
//   • IPv4-forced (family: 4) + an explicit timeout mirror the proxy's other
//     upstream fetch helpers (vesselfinderSource.mjs / launches.mjs).
//   • GET follows up to `maxRedirects` 3xx hops (resolving relative Locations);
//     POST does not follow redirects (the only POST user, Overpass, never 3xx's).

import https from 'node:https';
import http from 'node:http';
import { gunzipSync, inflateSync, inflateRawSync, brotliDecompressSync } from 'node:zlib';

/** Default upstream request timeout (ms). Generous — some of these payloads are large/slow. */
export const DEFAULT_TIMEOUT_MS = 60_000;

/** Default cap on followed GET redirects. */
const DEFAULT_MAX_REDIRECTS = 5;

/**
 * @typedef {object} TextResponse
 * @property {number} statusCode - HTTP status code (0 if none).
 * @property {Record<string, string|string[]|undefined>} headers - Response headers (Node-style, lowercased keys).
 * @property {string} text - Decoded (decompressed) UTF-8 response body.
 */

/**
 * Decompress a response body Buffer according to its `content-encoding`. Returns
 * the body unchanged when the encoding is absent/identity. Supports gzip,
 * deflate (zlib + raw), and brotli — whatever an upstream might send back even
 * if we only advertised gzip.
 *
 * @param {Buffer} body
 * @param {string|undefined} contentEncoding - The `content-encoding` header value.
 * @returns {Buffer}
 */
export function decompressBody(body, contentEncoding) {
  const enc = String(contentEncoding ?? '').trim().toLowerCase();
  if (enc === '' || enc === 'identity') return body;
  if (enc === 'gzip' || enc === 'x-gzip') return gunzipSync(body);
  if (enc === 'br') return brotliDecompressSync(body);
  if (enc === 'deflate') {
    // Some servers send raw deflate (no zlib header); fall back if zlib-framed fails.
    try {
      return inflateSync(body);
    } catch {
      return inflateRawSync(body);
    }
  }
  return body; // unknown encoding — return as-is and let the caller try to parse
}

/**
 * Parse an HTTP `Retry-After` header (delta-seconds OR an HTTP date) into a
 * backoff in milliseconds. Returns null when unparseable. Capped to `capMs`
 * (default 1 hour) so a hostile/huge value can't wedge a layer offline for long.
 *
 * @param {string|string[]|undefined} value - The `retry-after` header value.
 * @param {number} [capMs] - Maximum backoff to return (default 1h).
 * @returns {number|null}
 */
export function parseRetryAfter(value, capMs = 60 * 60 * 1000) {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw == null || raw === '') return null;
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(secs * 1000, capMs);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? Math.min(delta, capMs) : 0;
  }
  return null;
}

/** Whether an HTTP status is a redirect we should follow on GET. */
function isRedirect(statusCode) {
  return statusCode === 301 || statusCode === 302 || statusCode === 303 ||
    statusCode === 307 || statusCode === 308;
}

/**
 * Single GET request (no redirect handling). Resolves with the raw Buffer body
 * plus status/headers; rejects only on transport/timeout/decompress failure.
 *
 * @param {string} url
 * @param {{headers: Record<string,string>, timeoutMs: number}} opts
 * @returns {Promise<{statusCode: number, headers: object, body: Buffer}>}
 */
function getOnce(url, { headers, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const req = lib.get(url, { headers, timeout: timeoutMs, family: 4 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
      });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`GET timeout after ${timeoutMs}ms: ${url}`)));
  });
}

/**
 * GET a URL and return its decoded text body, following up to `maxRedirects`
 * redirects. Forces IPv4, applies a timeout, and transparently decompresses the
 * body. Does NOT throw on 4xx/5xx — it resolves with the status so the caller
 * can decide (serve-stale, back off, etc.). Rejects only on transport failure,
 * timeout, decompress error, or a redirect loop / missing Location.
 *
 * @param {string} url - Absolute http(s) URL.
 * @param {object} [opts]
 * @param {Record<string,string>} [opts.headers] - Extra request headers (User-Agent etc.).
 * @param {number} [opts.timeoutMs] - Per-hop timeout (default {@link DEFAULT_TIMEOUT_MS}).
 * @param {number} [opts.maxRedirects] - Max redirect hops to follow (default 5).
 * @returns {Promise<TextResponse>}
 */
export async function fetchText(url, opts = {}) {
  const { headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS, maxRedirects = DEFAULT_MAX_REDIRECTS } = opts;
  const reqHeaders = { 'Accept-Encoding': 'gzip', ...headers };

  let currentUrl = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    const { statusCode, headers: resHeaders, body } = await getOnce(currentUrl, {
      headers: reqHeaders,
      timeoutMs,
    });

    if (isRedirect(statusCode)) {
      const location = resHeaders.location;
      const loc = Array.isArray(location) ? location[0] : location;
      if (!loc) {
        throw new Error(`redirect ${statusCode} with no Location header: ${currentUrl}`);
      }
      if (hop === maxRedirects) {
        throw new Error(`too many redirects (>${maxRedirects}) starting at ${url}`);
      }
      currentUrl = new URL(loc, currentUrl).toString(); // resolve relative Location
      continue;
    }

    const decoded = decompressBody(body, resHeaders['content-encoding']);
    return { statusCode, headers: resHeaders, text: decoded.toString('utf8') };
  }
  // Unreachable (the loop either returns or throws), but satisfies the type.
  throw new Error(`fetchText: redirect handling fell through for ${url}`);
}

/**
 * POST a body to a URL and return its decoded text body. Forces IPv4, applies a
 * timeout, and transparently decompresses the response. Does NOT follow
 * redirects and does NOT throw on 4xx/5xx (resolves with the status). Used for
 * the OSM Overpass API (`application/x-www-form-urlencoded` `data=<QL>`).
 *
 * @param {string} url - Absolute http(s) URL.
 * @param {object} [opts]
 * @param {string} [opts.body] - Request body to write.
 * @param {Record<string,string>} [opts.headers] - Extra request headers.
 * @param {number} [opts.timeoutMs] - Timeout (default {@link DEFAULT_TIMEOUT_MS}).
 * @returns {Promise<TextResponse>}
 */
export function fetchTextPost(url, opts = {}) {
  const { body = '', headers = {}, timeoutMs = DEFAULT_TIMEOUT_MS } = opts;
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http://') ? http : https;
    const u = new URL(url);
    const payload = Buffer.from(body, 'utf8');
    const reqHeaders = {
      'Accept-Encoding': 'gzip',
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': String(payload.length),
      ...headers,
    };
    const req = lib.request(
      u,
      { method: 'POST', headers: reqHeaders, timeout: timeoutMs, family: 4 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let decoded;
          try {
            decoded = decompressBody(Buffer.concat(chunks), res.headers['content-encoding']);
          } catch (err) {
            reject(err);
            return;
          }
          resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, text: decoded.toString('utf8') });
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error(`POST timeout after ${timeoutMs}ms: ${url}`)));
    req.write(payload);
    req.end();
  });
}
