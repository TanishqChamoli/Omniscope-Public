// Postgres connection pool, startup retry, and idempotent schema bootstrap.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const { Pool } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

export const POOL_MAX = 10;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Create a Postgres connection pool from POSTGRES_* environment variables.
 * Defaults match the docker-compose service (host `postgres`, db `omniscope`).
 *
 * @returns {import('pg').Pool} A configured node-postgres Pool (max 10 clients)
 */
export function createPool() {
  return new Pool({
    host: process.env.POSTGRES_HOST ?? 'postgres',
    port: Number(process.env.POSTGRES_PORT ?? 5432),
    user: process.env.POSTGRES_USER ?? 'omniscope',
    password: process.env.POSTGRES_PASSWORD ?? 'omniscope',
    database: process.env.POSTGRES_DB ?? 'omniscope',
    max: POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

/**
 * Repeatedly attempt to acquire a working connection until success or timeout.
 * Postgres may not be ready the instant the proxy boots even with a compose
 * healthcheck (e.g. on a cold volume), so we retry for up to `maxWaitMs`.
 *
 * @param {import('pg').Pool} pool - The pool to connect through
 * @param {{maxWaitMs?: number, intervalMs?: number}} [opts]
 * @returns {Promise<void>} Resolves once a `SELECT 1` succeeds
 * @throws {Error} If no connection succeeds within `maxWaitMs`
 */
export async function connectWithRetry(pool, { maxWaitMs = 30_000, intervalMs = 1_500 } = {}) {
  const start = Date.now();
  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    attempt += 1;
    try {
      const client = await pool.connect();
      try {
        await client.query('SELECT 1');
      } finally {
        client.release();
      }
      console.log(`[db] connected after ${attempt} attempt(s) in ${Date.now() - start}ms`);
      return;
    } catch (err) {
      if (Date.now() - start >= maxWaitMs) {
        throw new Error(`could not connect within ${maxWaitMs}ms: ${err.message}`);
      }
      console.log(`[db] connect attempt ${attempt} failed (${err.message}); retrying in ${intervalMs}ms...`);
      await sleep(intervalMs);
    }
  }
}

// Fixed advisory-lock key serializing concurrent schema bootstraps. The whole
// schema.sql runs as one implicit transaction of idempotent CREATE ... IF NOT
// EXISTS DDL; two such transactions racing (multiple proxy instances starting
// at once, or parallel vitest files each calling bootstrapSchema) can deadlock
// acquiring system-catalog locks in a different order. A transaction-scoped
// advisory lock makes the second caller WAIT for the first instead. Arbitrary
// constant ('omni' as a 32-bit int) — only its global uniqueness matters.
const SCHEMA_BOOTSTRAP_LOCK_KEY = 0x6f6d6e69;

/**
 * Apply the schema DDL. Every statement is `CREATE ... IF NOT EXISTS`, so this
 * is safe to run on every startup and acts as the migration story for Phase 1.
 *
 * Concurrency-safe: the DDL runs inside one transaction guarded by a
 * transaction-scoped advisory lock ({@link SCHEMA_BOOTSTRAP_LOCK_KEY}), so
 * concurrent callers serialize rather than deadlock on catalog locks. The lock
 * auto-releases on COMMIT/ROLLBACK, so it can never leak onto a pooled client.
 *
 * @param {import('pg').Pool} pool - The pool to run DDL through
 * @returns {Promise<void>}
 */
export async function bootstrapSchema(pool) {
  const ddl = await readFile(SCHEMA_PATH, 'utf8');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [SCHEMA_BOOTSTRAP_LOCK_KEY]);
    await client.query(ddl);
    await client.query('COMMIT');
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      /* connection may already be aborted — best effort */
    }
    throw err;
  } finally {
    client.release();
  }
  console.log('[db] schema bootstrapped (CREATE TABLE IF NOT EXISTS)');
}
