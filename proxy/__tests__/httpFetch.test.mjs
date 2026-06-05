// @vitest-environment node
//
// Tests for proxy/httpFetch.mjs — the shared GET/POST text-fetch helpers used by
// the sanctions / ports / military-bases layers.
//
//   • Pure helpers: decompressBody (gzip/br/deflate/identity) and parseRetryAfter.
//   • REAL HTTP integration against a throwaway node:http server bound to
//     127.0.0.1 (no external network, no mocks) — exercising the actual code path
//     for plain text, transparent gzip decode, redirect following, redirect-loop
//     protection, non-2xx passthrough, POST body delivery, and the timeout guard.

import { createServer } from 'node:http';
import { gzipSync, brotliCompressSync, deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { fetchText, fetchTextPost, decompressBody, parseRetryAfter } from '../httpFetch.mjs';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

describe('decompressBody', () => {
  it('returns the body unchanged for identity / absent encoding', () => {
    const buf = Buffer.from('plain text');
    expect(decompressBody(buf, undefined).toString()).toBe('plain text');
    expect(decompressBody(buf, 'identity').toString()).toBe('plain text');
    expect(decompressBody(buf, '').toString()).toBe('plain text');
  });

  it('decodes gzip, brotli, and deflate', () => {
    const src = 'the quick brown fox';
    expect(decompressBody(gzipSync(Buffer.from(src)), 'gzip').toString()).toBe(src);
    expect(decompressBody(brotliCompressSync(Buffer.from(src)), 'br').toString()).toBe(src);
    expect(decompressBody(deflateSync(Buffer.from(src)), 'deflate').toString()).toBe(src);
  });

  it('is case-insensitive on the encoding token', () => {
    const src = 'CASE';
    expect(decompressBody(gzipSync(Buffer.from(src)), 'GZIP').toString()).toBe(src);
  });
});

describe('parseRetryAfter', () => {
  it('parses delta-seconds into milliseconds', () => {
    expect(parseRetryAfter('120')).toBe(120_000);
    expect(parseRetryAfter('0')).toBe(0);
  });

  it('caps the backoff at the provided cap', () => {
    expect(parseRetryAfter('999999')).toBe(60 * 60 * 1000); // default 1h cap
    expect(parseRetryAfter('30', 10_000)).toBe(10_000); // 30s capped to 10s
  });

  it('parses an HTTP-date into a future delta', () => {
    const future = new Date(Date.now() + 5_000).toUTCString();
    const ms = parseRetryAfter(future, 60_000);
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThanOrEqual(6_000);
  });

  it('returns null for missing/garbage values and accepts header arrays', () => {
    expect(parseRetryAfter(undefined)).toBeNull();
    expect(parseRetryAfter('')).toBeNull();
    expect(parseRetryAfter('not-a-date')).toBeNull();
    expect(parseRetryAfter(['90'])).toBe(90_000); // Node can hand back string[]
  });
});

// ---------------------------------------------------------------------------
// Real HTTP integration (throwaway 127.0.0.1 server)
// ---------------------------------------------------------------------------

describe('fetchText / fetchTextPost — real localhost server', () => {
  /** @type {import('node:http').Server} */
  let server;
  let base;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/plain') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('hello world');
        return;
      }
      if (url === '/gzip') {
        const body = gzipSync(Buffer.from('compressed payload'));
        res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'text/plain' });
        res.end(body);
        return;
      }
      if (url === '/redirect') {
        res.writeHead(302, { Location: '/plain' });
        res.end();
        return;
      }
      if (url === '/redirect-rel') {
        res.writeHead(301, { Location: '/redirect' }); // chained relative redirect
        res.end();
        return;
      }
      if (url === '/loop') {
        res.writeHead(302, { Location: '/loop' });
        res.end();
        return;
      }
      if (url === '/404') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found body');
        return;
      }
      if (url === '/429') {
        res.writeHead(429, { 'Retry-After': '42' });
        res.end('slow down');
        return;
      }
      if (url === '/slow') {
        setTimeout(() => {
          res.writeHead(200);
          res.end('eventually');
        }, 300);
        return;
      }
      if (url === '/post' && req.method === 'POST') {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end(`got:${Buffer.concat(chunks).toString('utf8')};ct:${req.headers['content-type']}`);
        });
        return;
      }
      res.writeHead(500);
      res.end('unhandled');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    base = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it('GETs a plain 200 body', async () => {
    const res = await fetchText(`${base}/plain`);
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe('hello world');
  });

  it('transparently gzip-decodes the response', async () => {
    const res = await fetchText(`${base}/gzip`);
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe('compressed payload');
  });

  it('follows a redirect to the final 200', async () => {
    const res = await fetchText(`${base}/redirect`);
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe('hello world');
  });

  it('follows a chained relative redirect', async () => {
    const res = await fetchText(`${base}/redirect-rel`);
    expect(res.statusCode).toBe(200);
    expect(res.text).toBe('hello world');
  });

  it('rejects a redirect loop once maxRedirects is exceeded', async () => {
    await expect(fetchText(`${base}/loop`, { maxRedirects: 3 })).rejects.toThrow(/too many redirects/i);
  });

  it('passes a non-2xx status through WITHOUT throwing (serve-stale decision is the caller\'s)', async () => {
    const res = await fetchText(`${base}/404`);
    expect(res.statusCode).toBe(404);
    expect(res.text).toBe('not found body');
  });

  it('exposes the Retry-After header on a 429 (no throw)', async () => {
    const res = await fetchText(`${base}/429`);
    expect(res.statusCode).toBe(429);
    expect(parseRetryAfter(res.headers['retry-after'])).toBe(42_000);
  });

  it('rejects when the per-hop timeout elapses', async () => {
    await expect(fetchText(`${base}/slow`, { timeoutMs: 50 })).rejects.toThrow(/timeout/i);
  });

  it('POSTs a form body and round-trips it', async () => {
    const res = await fetchTextPost(`${base}/post`, { body: 'data=hello%20overpass' });
    expect(res.statusCode).toBe(200);
    expect(res.text).toContain('got:data=hello%20overpass');
    expect(res.text).toContain('ct:application/x-www-form-urlencoded');
  });
});
