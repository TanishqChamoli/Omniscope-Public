-- Omniscope flight history schema.
-- Bootstrapped idempotently on proxy startup (CREATE ... IF NOT EXISTS).
-- No migration framework: Phase 1 keeps the schema additive and self-healing.
--
-- Perf audit 2026-05-31 (notes/perf-audit.md): dropped 6 redundant indexes
-- (~2.6 GB, halves write amplification on snapshot inserts):
--   idx_snapshots_hex_ts, idx_flight_snapshots_ts_lat_lon, idx_ships_last_seen,
--   idx_flights_last_seen, idx_flights_db_flags, idx_ship_snapshots_mmsi_ts.

-- Planner tuning (perf audit 2026-05-31 / notepad p11, F5): the server default
-- random_page_cost=4 is a spinning-disk value. On SSD/NVMe (with
-- effective_cache_size=4GB) random reads are nearly as cheap as sequential, so 4
-- over-penalizes index/nested-loop plans and biases the planner toward seq-scan +
-- big sort — exactly the plans that hurt the playback/window queries. Lower it to
-- 1.1 DB-wide. Set via ALTER DATABASE (persists in the catalog, applies to NEW
-- sessions; reversible with `ALTER DATABASE <db> RESET random_page_cost`). Run in
-- a DO block with current_database() so it honours the configurable POSTGRES_DB
-- name and is idempotent on every startup bootstrap.
DO $omniscope$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET random_page_cost = %L', current_database(), '1.1');
END $omniscope$;

-- Dimension table: one row per aircraft ever seen.
CREATE TABLE IF NOT EXISTS flights (
  hex TEXT PRIMARY KEY,             -- ICAO24 hex code (lowercase)
  callsign TEXT,                    -- last known callsign
  registration TEXT,                -- tail number (r field)
  type TEXT,                        -- aircraft type (t field)
  db_flags INTEGER NOT NULL DEFAULT 0,
  first_seen TIMESTAMPTZ NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL,
  last_lat DOUBLE PRECISION,
  last_lon DOUBLE PRECISION,
  last_alt INTEGER,
  last_gs DOUBLE PRECISION,
  last_track DOUBLE PRECISION
);

-- Fact table: position snapshots over time.
CREATE TABLE IF NOT EXISTS flight_snapshots (
  hex TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lon DOUBLE PRECISION NOT NULL,
  alt INTEGER,                      -- alt_baro in feet (null when on ground)
  gs DOUBLE PRECISION,              -- ground speed in knots
  track DOUBLE PRECISION,           -- heading in degrees
  baro_rate INTEGER,                -- vertical rate ft/min
  squawk TEXT,                      -- 4-digit transponder code
  nic INTEGER,                      -- Navigation Integrity Category (0-11); 0 = position integrity lost
  nac_p INTEGER,                    -- Navigation Accuracy Category - Position (0-11); <=4 = degraded
  PRIMARY KEY (hex, ts)
);

-- Idempotent column additions so existing deployments gain the integrity fields
-- without a migration framework (the schema is bootstrapped on every startup).
ALTER TABLE flight_snapshots ADD COLUMN IF NOT EXISTS nic INTEGER;
ALTER TABLE flight_snapshots ADD COLUMN IF NOT EXISTS nac_p INTEGER;

CREATE INDEX IF NOT EXISTS idx_snapshots_ts ON flight_snapshots(ts DESC);

-- Pre-aggregated 2-minute rollup of flight_snapshots (perf audit 2026-05-31 /
-- notepad p11, F1/#4; re-architected 2026-06-01). One row per (aircraft, 2-min
-- bucket): the wide-window playback path (/api/flights/window) reads these
-- pre-bucketed rows instead of sorting millions of raw snapshots, which is what
-- made 6h+ windows time out.
--
-- This is a TRUE DOWNSAMPLE FROM RAW: db/rollupBackfill.mjs derives one row per
-- (hex, 2-min bucket) = the LAST raw fix in that bucket (forward populate for new
-- data, bounded backward walk for history), so the row count is provably <= the
-- raw distinct entity-bucket count. bucket_ts is the 2-min floor (FLIGHT_ROLLUP_
-- BUCKET_SEC in rollupConfig.mjs). Retained only ROLLUP_RETENTION_HOURS (24h) —
-- the playback horizon — NOT the raw 5-day retention. Columns mirror exactly what
-- getFlightWindow projects (lat/lon/alt/gs/track); db_flags still comes from the
-- flights dimension JOIN at read time.
CREATE TABLE IF NOT EXISTS flight_snapshots_1m (
  hex TEXT NOT NULL,
  bucket_ts TIMESTAMPTZ NOT NULL,   -- floor(ts to 2-min) — bucket start (FLIGHT_ROLLUP_BUCKET_SEC)
  lat DOUBLE PRECISION NOT NULL,
  lon DOUBLE PRECISION NOT NULL,
  alt INTEGER,                      -- alt_baro in feet (null when on ground)
  gs DOUBLE PRECISION,              -- ground speed in knots
  track DOUBLE PRECISION,           -- heading in degrees
  PRIMARY KEY (hex, bucket_ts)
);

-- Range-scan index for the window query's bucket_ts BETWEEN predicate (the read
-- gathers a [start,end) slice across all aircraft, then groups by hex).
CREATE INDEX IF NOT EXISTS idx_flight_snapshots_1m_bucket ON flight_snapshots_1m(bucket_ts DESC);

-- Live GPS-jamming detection: aggregated navigation-integrity windows per H3 hex.
-- The gps-jamming-live collector (db/jammingCollector.mjs) bins recent snapshots
-- by H3 res-4 cell over a rolling window, classifies each aircraft good/bad from
-- its nic/nac_p, and writes one row per jammed hex here. /api/gpsjam/live reads
-- the most recent window. Rows are disposable — each collector cycle replaces the
-- prior window, and a TTL prunes anything older.
CREATE TABLE IF NOT EXISTS jamming_windows (
  hex TEXT NOT NULL,                -- H3 res-4 cell index
  window_start TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL,
  good_count INTEGER NOT NULL,
  bad_count INTEGER NOT NULL,
  bad_pct DOUBLE PRECISION NOT NULL, -- fraction in [0,1] (bad / (good + bad))
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (hex, window_end)
);

CREATE INDEX IF NOT EXISTS idx_jamming_windows_created ON jamming_windows(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jamming_windows_end ON jamming_windows(window_end DESC);

-- ---------------------------------------------------------------------------
-- Ships: vessel dimension + position snapshots.
-- The ships backend maintains one always-on AIS WebSocket connection,
-- populates an in-memory shipCache, and writes here every 30 s.
-- ---------------------------------------------------------------------------

-- Dimension table: one row per vessel ever seen.
CREATE TABLE IF NOT EXISTS ships (
  mmsi TEXT PRIMARY KEY,            -- 9-digit Maritime Mobile Service Identity
  name TEXT,                        -- vessel name from ShipStaticData (enriched)
  ship_type_code INTEGER,           -- raw AIS type code (0-99) from ShipStaticData
  flag TEXT,                        -- ISO 3166-1 alpha-2 derived from MID
  destination TEXT,                 -- destination from ShipStaticData
  first_seen TIMESTAMPTZ NOT NULL,
  last_seen TIMESTAMPTZ NOT NULL,
  last_lat DOUBLE PRECISION,
  last_lon DOUBLE PRECISION,
  last_sog DOUBLE PRECISION,        -- speed over ground, knots
  last_cog DOUBLE PRECISION,        -- course over ground, degrees
  last_heading INTEGER              -- true heading (511 = not available)
);

-- Fact table: position snapshots over time.
CREATE TABLE IF NOT EXISTS ship_snapshots (
  mmsi TEXT NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lon DOUBLE PRECISION NOT NULL,
  sog DOUBLE PRECISION,             -- speed over ground, knots
  cog DOUBLE PRECISION,             -- course over ground, degrees
  heading INTEGER,                  -- true heading (511 = not available)
  PRIMARY KEY (mmsi, ts)
);

CREATE INDEX IF NOT EXISTS idx_ship_snapshots_ts ON ship_snapshots(ts DESC);

-- Perf audit 2026-05-31 (notepad p11 / notes/perf-audit.md): dropped the
-- composite (ts, lat, lon) index idx_ship_snapshots_ts_lat_lon (547 MB). It was
-- confirmed unused — with ts as the leading range column the planner cannot seek
-- on lat/lon, so it always preferred the smaller idx_ship_snapshots_ts and
-- applied the bbox as a heap filter (7,544 lifetime scans / ~1 tuple each / 546
-- heap fetches for 547 MB). Dropping it freed 547 MB and removes one of three
-- index writes per ship_snapshots insert. For real ts+bbox acceleration later,
-- prefer BRIN multi-minmax or PostGIS GiST rather than a leading-ts btree.
--
-- Existing deployments created this index before the audit, so merely not
-- recreating it (above) leaves their 547 MB in place. Drop it idempotently on
-- every startup bootstrap so the space is reclaimed on the next deploy. Plain
-- DROP INDEX (not CONCURRENTLY): the schema file runs as one implicit
-- multi-statement transaction where CONCURRENTLY is illegal, and dropping an
-- index is fast so the brief ACCESS EXCLUSIVE lock is negligible.
DROP INDEX IF EXISTS idx_ship_snapshots_ts_lat_lon;

-- VesselFinder persistence (2026-06-02): tag each snapshot/vessel with the source
-- that wrote its latest position. MMSI-bearing VesselFinder vessels are now
-- persisted alongside AIS (so they accumulate a track/history like AIS ships),
-- and this column keeps the two sources distinguishable for analytics. DEFAULT
-- 'ais' is backfill-safe: every row predating this column was written by the
-- AIS-only path, so the default classifies all historical data correctly. Adding
-- a column with a constant default is metadata-only in PG11+, so this stays fast
-- even on the large fact table. The *_1m rollup intentionally omits source —
-- playback rendering never needs it (it reads lat/lon/sog/cog/heading only).
ALTER TABLE ship_snapshots ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'ais';
ALTER TABLE ships          ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'ais';

-- Pre-aggregated 5-minute rollup of ship_snapshots (perf audit 2026-05-31 /
-- notepad p11, F1/#4; re-architected 2026-06-01) — the ship analogue of
-- flight_snapshots_1m. One row per (vessel, 5-min bucket); /api/ships/window
-- reads these for wide windows instead of sorting millions of raw snapshots (a
-- global 6h ship window sorted ~2.5M rows / ~13.8s, over the 10s statement
-- timeout). Ships move slowly and AIS is sparse, so a 5-min bucket loses nothing.
--
-- TRUE DOWNSAMPLE FROM RAW (see flight_snapshots_1m): db/rollupBackfill.mjs keeps
-- one row per (mmsi, 5-min bucket) = the LAST raw fix in that bucket, so the row
-- count is provably <= the raw distinct entity-bucket count. bucket_ts is the
-- 5-min floor (SHIP_ROLLUP_BUCKET_SEC in rollupConfig.mjs). Retained only
-- ROLLUP_RETENTION_HOURS (24h), NOT the raw 5-day retention. Columns mirror what
-- getShipWindow projects (lat/lon/sog/cog/heading); ship_type_code from ships JOIN.
CREATE TABLE IF NOT EXISTS ship_snapshots_1m (
  mmsi TEXT NOT NULL,
  bucket_ts TIMESTAMPTZ NOT NULL,   -- floor(ts to 5-min) — bucket start (SHIP_ROLLUP_BUCKET_SEC)
  lat DOUBLE PRECISION NOT NULL,
  lon DOUBLE PRECISION NOT NULL,
  sog DOUBLE PRECISION,             -- speed over ground, knots
  cog DOUBLE PRECISION,             -- course over ground, degrees
  heading INTEGER,                  -- true heading (511 = not available)
  PRIMARY KEY (mmsi, bucket_ts)
);

CREATE INDEX IF NOT EXISTS idx_ship_snapshots_1m_bucket ON ship_snapshots_1m(bucket_ts DESC);

-- Cursor state for the bounded, non-blocking rollup maintenance (db/rollupBackfill.mjs).
-- ONE row per source drives BOTH directions of the from-raw downsample:
--   • forward_ts — FORWARD populate watermark (inclusive lower bound). Each tick
--     downsamples raw rows written since forward_ts into the rollup and advances it,
--     so new data is rolled up exactly once. Replaces the old "emit the whole live
--     cache every minute" populate that bloated ship_snapshots_1m to ~16M rows.
--   • cursor_ts — BACKWARD backfill's next slice upper bound (exclusive). Fills the
--     HISTORY that predates the watermark, walking BACKWARD one bounded chunk per
--     tick — never the giant synchronous scan of all 24M+ raw rows that previously
--     hung for hours. done = the walk reached the ROLLUP_RETENTION_HOURS (24h) horizon.
-- Persisting both lets the walk + watermark resume across proxy restarts.
CREATE TABLE IF NOT EXISTS rollup_backfill_state (
  source     TEXT PRIMARY KEY,            -- 'flights' | 'ships'
  cursor_ts  TIMESTAMPTZ NOT NULL,        -- backward walk's next slice upper bound (exclusive)
  done       BOOLEAN NOT NULL DEFAULT FALSE,
  forward_ts TIMESTAMPTZ,                 -- forward populate watermark (nullable; seeded on first use)
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- forward_ts was added in the 2026-06-01 re-architecture; add it idempotently for
-- deployments whose rollup_backfill_state predates the column. Nullable on purpose —
-- db/rollupBackfill.mjs seeds it to the current bucket floor on first use.
ALTER TABLE rollup_backfill_state ADD COLUMN IF NOT EXISTS forward_ts TIMESTAMPTZ;

-- One-time schema migrations that must run EXACTLY ONCE (never on every bootstrap,
-- unlike the idempotent CREATE/ALTER/DROP statements above). Gating destructive
-- data fixes on a recorded id is what keeps them safe to leave in the bootstrap path.
CREATE TABLE IF NOT EXISTS schema_migrations (
  id          TEXT PRIMARY KEY,
  applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2026-06-01 rollup re-architecture, self-healing data fix. The previous *_1m
-- rollups were 1-minute, cache-emitted, and 5-day-retained, which bloated
-- ship_snapshots_1m to ~16M rows (≈ the raw table it was meant to summarise).
-- The new design is a coarse per-entity DOWNSAMPLE FROM RAW (flights 2-min, ships
-- 5-min — rollupConfig.mjs) retained only ROLLUP_RETENTION_HOURS (24h). The old
-- rows are invalid (wrong bucket width + bloat), so wipe them ONCE and clear the
-- backfill cursors; db/rollupBackfill.mjs then reseeds the state on first tick and
-- repopulates from raw on the new boundaries (forward + bounded backward walk).
--
-- Gated on schema_migrations so it fires exactly once — NOT on every bootstrap,
-- which would TRUNCATE the freshly-populated rollup on every proxy restart.
-- TRUNCATE is instant and safe here: the rollups are derived/disposable.
DO $rollupfix$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM schema_migrations WHERE id = 'rollup_rearch_2026_06_01') THEN
    TRUNCATE TABLE flight_snapshots_1m;
    TRUNCATE TABLE ship_snapshots_1m;
    DELETE FROM rollup_backfill_state;  -- readRollupState() reseeds cursor_ts + forward_ts per source
    INSERT INTO schema_migrations (id) VALUES ('rollup_rearch_2026_06_01');
    RAISE NOTICE '[schema] rollup_rearch_2026_06_01: truncated *_1m rollups and reset backfill state';
  END IF;
END $rollupfix$;

-- Collector control plane: one row per registered background collector.
-- The registry (db/registry.mjs) seeds a row per collector on startup, loads
-- enabled/interval_ms config from here (so pause/resume/interval survive
-- restarts), and writes runtime stats back after every cycle.
CREATE TABLE IF NOT EXISTS collectors (
  name TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT true,
  interval_ms INTEGER NOT NULL,
  last_run_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_error TEXT,
  last_error_at TIMESTAMPTZ,
  total_runs BIGINT NOT NULL DEFAULT 0,
  total_failures BIGINT NOT NULL DEFAULT 0,
  last_duration_ms INTEGER,
  last_batch_size INTEGER,
  metadata JSONB NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One-time migration: reset gps-jamming-live interval from the old 5-min
-- default (300000 ms) to the new 30-second default (30000 ms).  Only fires
-- when the row is still at the old value — any interval a user set via the
-- admin dashboard will differ from 300000 and is left untouched.
UPDATE collectors
  SET interval_ms = 30000, updated_at = now()
  WHERE name = 'gps-jamming-live' AND interval_ms = 300000;

-- ---------------------------------------------------------------------------
-- GDELT 2.0 news/events: geocoded conflict/protest events from global media.
-- The gdelt-events collector (db/gdeltCollector.mjs) polls the GDELT 15-minute
-- raw CSV every 7 minutes, filters to geolocated conflict events (CAMEO root
-- code 10-20, >= 2 mentions), and upserts new rows here keyed on the globally
-- unique GLOBALEVENTID. ON CONFLICT DO NOTHING dedupes — every poll inserts only
-- events not already stored. /api/events/gdelt serves the last 7 days. A 7-day
-- TTL prune (matching the collector's RETENTION_DAYS) keeps the table bounded.
CREATE TABLE IF NOT EXISTS gdelt_events (
  event_id        BIGINT PRIMARY KEY,            -- GDELT GLOBALEVENTID (col 0, unique)
  sqldate         INTEGER NOT NULL,              -- SQLDATE (col 1) as YYYYMMDD integer
  actor1          TEXT,                          -- Actor1Name (col 6)
  actor2          TEXT,                          -- Actor2Name (col 16)
  event_root_code SMALLINT NOT NULL,             -- EventRootCode (col 28), 10-20
  quad_class      SMALLINT NOT NULL,             -- QuadClass (col 29), 1-4
  goldstein       REAL,                          -- GoldsteinScale (col 30), -10..+10
  num_mentions    INTEGER NOT NULL,              -- NumMentions (col 31)
  avg_tone        REAL,                          -- AvgTone (col 34), -100..+100
  geo_fullname    TEXT,                          -- ActionGeo_FullName (col 50)
  lat             DOUBLE PRECISION NOT NULL,     -- ActionGeo_Lat (col 53)
  lon             DOUBLE PRECISION NOT NULL,     -- ActionGeo_Long (col 54)
  source_url      TEXT,                          -- SOURCEURL (col 57)
  ingested_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Primary access pattern: most-recently-ingested events first, last-N-days gated.
CREATE INDEX IF NOT EXISTS idx_gdelt_events_ingested ON gdelt_events(ingested_at DESC);

-- ---------------------------------------------------------------------------
-- Unified events store: ONE normalized row per geopolitical event, for
-- time-travel PLAYBACK (/api/events/window). Sources: ACLED conflict events,
-- GDACS disasters, GDELT news events.
--
-- WHY a unified table (schema choice, 2026-06-01): the three sources have very
-- different raw shapes (ACLED fatalities/actors, GDACS alert level/magnitude,
-- GDELT CAMEO codes), but PLAYBACK only needs a common projection — where (lat,
-- lon), when (ts), what (category/title/severity/url). A single table gives the
-- window read ONE query, ONE (ts) index, and ONE prune, which is far simpler and
-- cheaper than UNION-ing three per-source tables with divergent columns + per-
-- source ts derivations. Source-specific richness stays in `raw` (JSONB) and in
-- the existing LIVE routes (which are unchanged — see below).
--
-- ADDITIVE / non-breaking: the live routes are untouched. /api/events/acled and
-- /api/events/gdacs still fetch upstream live; /api/events/gdelt still reads
-- gdelt_events. This table is written ALONGSIDE those paths:
--   • ACLED + GDACS: upserted from eventsRoutes.mjs on each successful upstream
--     fetch (cache-miss), so they finally survive restarts + appear in playback.
--   • GDELT: the gdelt-events collector additionally writes a normalized row
--     here (gdelt_events remains the live source of truth). The small storage
--     duplication buys a single-table playback read — a deliberate tradeoff.
--
-- ts = the event's own time (ACLED event_date / GDACS fromdate / GDELT sqldate),
-- NOT ingestion time, so playback places events when they happened. ACLED + GDELT
-- carry date-only event times → those land at 00:00:00Z of their date (a known,
-- documented granularity limit of those feeds). ingested_at drives retention.
--
-- Dedup key (source, source_event_id): ACLED data_id + GDELT GLOBALEVENTID are
-- globally unique; GDACS ids are unique only within an event type, so the writer
-- prefixes them (e.g. 'EQ:1000123'). ON CONFLICT DO NOTHING dedupes re-fetches.
CREATE TABLE IF NOT EXISTS events (
  source           TEXT NOT NULL,                -- 'acled' | 'gdacs' | 'gdelt'
  source_event_id  TEXT NOT NULL,                -- unique id within the source (dedup key)
  ts               TIMESTAMPTZ NOT NULL,         -- event time (NOT ingestion time) — playback axis
  lat              DOUBLE PRECISION NOT NULL,
  lon              DOUBLE PRECISION NOT NULL,
  category         TEXT,                          -- event type/category (source-specific vocabulary)
  title            TEXT,                          -- short human label
  summary          TEXT,                          -- longer description/notes (nullable)
  severity         DOUBLE PRECISION,              -- numeric magnitude/intensity (fatalities/quake-M/goldstein); nullable
  url              TEXT,                          -- source article/report URL (nullable)
  raw              JSONB,                         -- source-specific extras (actors, alert level, CAMEO codes…)
  ingested_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (source, source_event_id)
);

-- Window scans gate on the event-time axis: ts BETWEEN [start,end]. A second
-- (source, ts) index serves the common `source = ANY(...) AND ts BETWEEN` filter.
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts DESC);
CREATE INDEX IF NOT EXISTS idx_events_source_ts ON events(source, ts DESC);

-- ───────────────────────────────────────────────────────────────────────────
-- TFR events — Temporary Flight Restrictions (FAA), logged for 5-day replay.
-- ───────────────────────────────────────────────────────────────────────────
-- The FAA publishes a live list of active TFRs at tfr.faa.gov/tfrapi/exportTfrList.
-- That feed is a SNAPSHOT of what is active "now" — it has no history, so an
-- analyst cannot ask "which TFRs were active at 14:05 yesterday?". The TFR
-- collector (proxy/tfr.mjs) polls that list every ~15 min and UPSERTs each NOTAM
-- here keyed on notam_id, building the history the live feed lacks.
--
-- effective_ts / expire_ts come from parsing the FAA `description` prose (the
-- list endpoint carries the active window only as text, e.g. "… Tuesday, June 2,
-- 2026 through Thursday, July 2, 2026 Local"); either may be NULL when the prose
-- is unparseable. geometry is JSONB (a GeoJSON polygon) but is NULL for rows
-- sourced from the list endpoint, which carries no coordinates — the column
-- exists so a later detail-fetch enrichment can populate it without a migration.
-- raw preserves the untouched FAA object for forensic/debug use.
--
-- Replay reads gate on [effective_ts, expire_ts]: a TFR is active at time t when
-- effective_ts <= t AND expire_ts >= t. Retention prunes rows whose expire_ts is
-- older than the 5-day replay window (TFR_RETENTION_DAYS in queries.mjs); a TFR
-- still in (or ahead of) its active window is always kept regardless of age.
CREATE TABLE IF NOT EXISTS tfr_events (
  notam_id     TEXT PRIMARY KEY,             -- FAA NOTAM id (e.g. "6/4811") — dedup key
  name         TEXT,                          -- short label derived from the description
  type         TEXT,                          -- FAA type, e.g. SECURITY | HAZARDS | VIP | SPORTS
  geometry     JSONB,                         -- GeoJSON polygon; NULL from the list endpoint (no coords)
  effective_ts TIMESTAMPTZ,                   -- start of the active window (parsed from prose; nullable)
  expire_ts    TIMESTAMPTZ,                   -- end of the active window (parsed from prose; nullable)
  raw          JSONB NOT NULL,                -- untouched FAA list entry (forensics/enrichment)
  ingested_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The replay/window read is `WHERE effective_ts <= t AND expire_ts >= t`; a
-- composite (effective_ts, expire_ts) index serves it directly. The standalone
-- expire_ts index serves the retention prune (`expire_ts < now() - 5d`).
CREATE INDEX IF NOT EXISTS idx_tfr_events_window ON tfr_events(effective_ts, expire_ts);
CREATE INDEX IF NOT EXISTS idx_tfr_events_expire ON tfr_events(expire_ts);

-- ───────────────────────────────────────────────────────────────────────────
-- Military bases — DURABLE cache of the OSM Overpass "Military Bases" layer.
-- ───────────────────────────────────────────────────────────────────────────
-- The layer is sourced from OpenStreetMap via the Overpass API (proxy/
-- militaryBases.mjs). Overpass is routinely rate-limited / unreachable from
-- server/datacenter IPs (e.g. EC2), so a successful upstream fetch can be rare.
-- Without durable storage that success lived ONLY in process memory and was lost
-- on every restart, so the layer kept reverting to empty (or to the static
-- fallback) until Overpass happened to let another request through.
--
-- This table makes a SINGLE successful fetch durable: the proxy upserts the whole
-- normalized snapshot here on success and re-hydrates the in-memory cache from it
-- on startup, so one lucky Overpass success populates the layer permanently and
-- is served on every subsequent request (refreshed opportunistically on the 7-day
-- TTL). The snapshot is a static-ish dataset (military sites don't move) of a few
-- thousand small {id,name,kind,lat,lon} objects, so a single JSONB row is the
-- simplest correct representation — no per-feature fact table is warranted.
--
-- Singleton: the CHECK + DEFAULT pin exactly one row (id = 1); writes are an
-- INSERT ... ON CONFLICT (id) DO UPDATE that replaces the snapshot wholesale.
CREATE TABLE IF NOT EXISTS military_bases_cache (
  id         INTEGER PRIMARY KEY DEFAULT 1,
  bases      JSONB NOT NULL,                       -- MilitaryBase[] (the normalized snapshot)
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),   -- epoch of the successful Overpass fetch
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT military_bases_cache_singleton CHECK (id = 1)
);
