<div align="center">

# 🌍 Omniscope

### A real-time, browser-based 3D-globe intelligence dashboard — built entirely on free & open data.

Omniscope aggregates live flights, ships, satellites, conflict, weather, and
critical infrastructure into a single Palantir-style situational-awareness view,
running on an interactive CesiumJS globe in your browser.

![Omniscope](docs/screenshots/hero.png)

<sub>Replace the banner above by dropping <code>hero.png</code> into <code>docs/screenshots/</code> — see <a href="docs/screenshots/README.md">the capture guide</a>.</sub>

<br/>

![React 19](https://img.shields.io/badge/React-19-149ECA?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.5-3178C6?logo=typescript&logoColor=white)
![Vite 6](https://img.shields.io/badge/Vite-6-646CFF?logo=vite&logoColor=white)
![CesiumJS](https://img.shields.io/badge/CesiumJS-1.125-48B?logo=cesium&logoColor=white)
![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker_Compose-ready-2496ED?logo=docker&logoColor=white)
![Tests](https://img.shields.io/badge/tests-2%2C600%2B%20%28vitest%29-6E9F18?logo=vitest&logoColor=white)
![Data](https://img.shields.io/badge/data-100%25%20free%20%2F%20open-success)
![License](https://img.shields.io/badge/license-MIT-blue)

</div>

---

## What is this?

**Omniscope** is a single-pane "command-and-control" globe that pulls dozens of
public, real-world data feeds onto one interactive 3D Earth — the kind of
situational-awareness picture you'd associate with expensive intelligence
platforms, rebuilt as an open web app.

- 🛰️ **Everything in one view** — ~40 toggleable layers across 10 domains
  (aviation, maritime, space, geophysical, weather, infrastructure, news,
  geopolitical events) on a single CesiumJS globe.
- ⏪ **Live *and* historical** — flip from a live feed into a time-travel
  **playback** scrubber and watch aircraft, ships, satellites, wildfires,
  earthquakes, and conflict events replay where and when they actually happened
  (history depth is configurable; defaults to the last 1 day).
- 🔎 **Investigation tooling** — a ⌘K global entity search, per-entity inspectors,
  draw tools (measure / tripwire / geofence with live + playback detection),
  area scans, saved views, and shareable deep-links.
- 💸 **100% free data** — every source is free or open (a handful need a free
  API key). No paid feeds, no licensed datasets.
- 🌐 **Browser-based** — renders client-side with WebGL; a small Node proxy +
  PostgreSQL handle CORS, API keys, and history recording for playback.

> ⚠️ Omniscope is a **personal / portfolio project** for learning and
> demonstration. It is not an operational intelligence product, and several feeds
> are best-effort or unofficial (see [Data Sources](#-data-sources)).

---

## ✨ Features

Layers are organised into a clean ~10-domain taxonomy in the left **Layer
Panel** (with its own fuzzy search and per-category sub-filters). Every layer is
an independent toggle; most carry a settings popover and a colour legend.

![Layer panel taxonomy](docs/screenshots/layer-panel.png)
<sub><b>Layer Panel</b> — the 10 domains and ~40 layers, with search and sub-filters.</sub>

### 🌍 Basemap & Globe
Terrain, real-time sun lighting (day/night terminator), base imagery, **NASA
GIBS** satellite-imagery overlays, place labels, photorealistic 3D tiles, and
visual-enhancement controls (bloom, atmosphere tint, imagery grading) for the
dark "tactical" aesthetic.

### ✈️ Aviation
Live **flights** from a global ADS-B feed (global / military / viewport modes,
type & speed filters, history trails), plus two derived flight-intelligence
children — **emergency squawks** (7500/7600/7700) and **surveillance / military
aircraft**. Also **airports**, **restricted / special-use airspace**, static
**no-fly zones**, and live FAA **TFRs** (temporary flight restrictions).

![Globe with flights](docs/screenshots/globe-with-flights.png)
<sub><b>Aviation</b> — global ADS-B traffic with a selected aircraft's trail.</sub>

### 🚢 Maritime
Live **ships** via AIS (type & speed filters, history trails, AIS spoofing
detection) with an **OFAC sanctioned-vessel** highlight overlay, plus
**seaports** (NGA World Port Index) and **submarine cables**.

### 🛰️ Space
**Satellites** — ~8,000 objects propagated with SGP4 (`satellite.js`) in a Web
Worker, category-filtered (Starlink / ISS & crewed / GPS & GNSS / military /
other), with orbit paths, coverage footprints, and an **Eyes-on-Point** overhead
finder. Plus upcoming/recent rocket **launches** and the live **aurora** oval.

### 🌋 Geophysical
**Earthquakes** (USGS, magnitude-graded), **volcanoes** (NASA EONET + USGS
alert levels), and **tectonic plate** boundaries.

### 🌦️ Weather & Climate
Tropical **cyclones** (NHC tracks + forecast cones), **lightning** strikes
(live), **NWS severe-weather alerts**, **wildfires** (NASA FIRMS thermal
hotspots), and the **NASA EONET** global natural-events feed.

### ⚡ Infrastructure
**Power plants** (WRI global database) with a **nuclear-only** child overlay,
**military installations** (OpenStreetMap), major oil & gas **pipelines**, and
**internet infrastructure / data centres** (PeeringDB).

### 📰 News & Media
A unified **Events** layer of geolocated, near-real-time news & conflict
reporting — **GDELT** news-events, **ACLED** armed-conflict events, and
**Liveuamap** conflict headlines — each an independent sub-toggle.

### 🎯 Events & Intel
**GPS jamming / interference** rendered as H3 hex cells — combining gpsjam.org's
daily aggregate with a layer *derived in-house* from aircraft NIC/NACp integrity
readings. Also surfaces **GDACS** disasters and **maritime piracy (NGA ASAM)**
incidents through the Events store.

### 📐 Analysis Tools
The investigation toolkit:

| Capability | What it does |
|---|---|
| ⏯️ **Playback / time-travel** | Scrub back through recorded history (depth configurable via `HISTORY_RETENTION_DAYS`, default 1 day); day picker, draggable time cursor, and 1×–60× speed. Flights, ships, satellites, wildfires, quakes & events all replay. |
| 🔎 **⌘K global search** | Fuzzy-find any live entity (callsign, vessel, satellite, place) or jump to coordinates, toggle layers, and trigger camera presets. |
| 📏 **Draw tools** | **Measure** distances, drop a **tripwire** line, or draw a **geofence** polygon — with live **and** playback intersection detection. |
| 🛰️ **Area scan / Eyes-on-Point** | Place a scan centre + radius and list every aircraft, ship, and overhead satellite in range. |
| 🔖 **Saved views** | One-click capture & restore of camera + active layers + playback cursor; quick camera bookmarks too. |
| 🖱️ **Right-click context menu** | Copy coordinates, fly here, drop a tripwire, start a geofence, or "eyes on this point" anywhere on the globe. |
| 🔗 **Shareable deep-links** | The full scene (camera, layers, mode) encodes into the URL to share an exact view. |
| 🧭 **Inspectors** | Click any entity for a detailed panel with copy-to-clipboard buttons on every identifier. |
| ⚙️ **Performance** | Marker clustering / LOD, viewport-bounded fetching, GPU-batched billboards, and a render-quality preset for weaker GPUs. |

<table>
<tr>
<td width="50%"><img src="docs/screenshots/playback-scrubber.png" alt="Playback time-travel scrubber"/><br/><sub><b>Playback</b> — historical time-travel scrubber.</sub></td>
<td width="50%"><img src="docs/screenshots/cmd-k-search.png" alt="Command palette global search"/><br/><sub><b>⌘K</b> — global entity search & commands.</sub></td>
</tr>
<tr>
<td width="50%"><img src="docs/screenshots/tripwire-geofence.png" alt="Tripwire and geofence draw tools"/><br/><sub><b>Draw tools</b> — tripwire + geofence detection.</sub></td>
<td width="50%"><img src="docs/screenshots/inspector.png" alt="Entity inspector panel"/><br/><sub><b>Inspector</b> — per-entity detail with copy buttons.</sub></td>
</tr>
</table>

---

## 📡 Data Sources

Omniscope is built on **free and open data**. Most feeds need **no key at all**;
a few use a **free** API key (kept server-side and never shipped to the browser).
CORS-friendly feeds are fetched directly in the browser; the rest are proxied.

> **Access** legend — 🟢 no key · 🔑 free key required · 🧪 unofficial/best-effort

### Movement & tracking

| Source | Layer / what | Access | Live / Static |
|---|---|---|---|
| [adsb.lol](https://adsb.lol) | Live flights (ADS-B), ODbL 1.0 | 🟢 (server-side) | **Live** — 5 s poll |
| [AISStream.io](https://aisstream.io) | Live ships (AIS) | 🔑 free | **Live** — WebSocket |
| [VesselFinder](https://www.vesselfinder.com) | Ships (supplementary coverage) | 🧪 unofficial | Live, best-effort |
| [CelesTrak](https://celestrak.org) | Satellite catalog (TLE/OMM + SATCAT) | 🟢 | Daily elements → SGP4 |
| [Mike McCants — classfd](https://www.mmccants.org/tles/) | Classified/amateur-tracked satellites | 🟢 (server-side) | ~Daily (12–24 h cache) |

### Earth, sky & weather

| Source | Layer / what | Access | Live / Static |
|---|---|---|---|
| [USGS Earthquake Hazards](https://earthquake.usgs.gov/) | Earthquakes | 🟢 | **Live** feeds |
| [NASA EONET](https://eonet.gsfc.nasa.gov/) | Natural events / volcanoes | 🟢 | **Live** |
| [USGS Volcano Hazards](https://volcanoes.usgs.gov/) | Volcano alert levels | 🟢 | **Live** |
| [Peter Bird / PB2002](https://github.com/fraxen/tectonicplates) | Tectonic plate boundaries | 🟢 | Static |
| [NOAA NHC](https://www.nhc.noaa.gov/) | Tropical cyclone tracks + cones | 🟢 | **Live** advisories |
| [NOAA / NWS](https://www.weather.gov/documentation/services-web-api) | Severe-weather alerts | 🟢 | **Live** |
| [Blitzortung](https://www.blitzortung.org/) | Lightning strikes | 🟢 (server relay) | **Live** stream |
| [NOAA SWPC — OVATION](https://www.swpc.noaa.gov/products/aurora-30-minute-forecast) | Aurora forecast oval | 🟢 | **Live** — 30 min |
| [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/) | Active wildfires (thermal NRT) | 🔑 free | **Live** — NRT |
| [NASA GIBS](https://www.earthdata.nasa.gov/engage/open-data-services-software/earthdata-developer-portal/gibs) | Satellite-imagery basemap (WMTS) | 🟢 | Daily tiles |

### Infrastructure & boundaries

| Source | Layer / what | Access | Live / Static |
|---|---|---|---|
| [OpenAIP](https://www.openaip.net/) | Restricted / special-use airspace | 🔑 free (server-side) | Static — 24 h AIRAC |
| [FAA TFR](https://tfr.faa.gov/) | Temporary flight restrictions | 🟢 (server-side) | **Live** — ~15 min |
| [OurAirports](https://ourairports.com/data/) | Airports | 🟢 | Static |
| [NGA World Port Index](https://msi.nga.mil/Publications/WPI) | Seaports | 🟢 (server-side) | Static |
| [TeleGeography](https://www.submarinecablemap.com/) | Submarine cables | 🟢 (server-side) | ~Static |
| [WRI Global Power Plant DB](https://datasets.wri.org/dataset/globalpowerplantdatabase) | Power & nuclear plants | 🟢 | Static |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) | Military installations | 🟢 (server-side) | Static (cached) |
| [PeeringDB](https://www.peeringdb.com/) | Internet infra / data centres | 🟢 | ~Static |
| Curated GeoJSON (in-repo) | Major oil & gas pipelines | 🟢 | Static |
| [The Space Devs — Launch Library 2](https://thespacedevs.com/llapi) | Rocket launches | 🟢 (server-side) | **Live** — ~15 min |

### Geopolitical, intel & anomalies

| Source | Layer / what | Access | Live / Static |
|---|---|---|---|
| [GDELT](https://www.gdeltproject.org/) | Geolocated news events | 🟢 (server collector) | **Live** — ~7–15 min |
| [Liveuamap](https://liveuamap.com/) | Conflict news headlines | 🟢 (server collector) | **Live** |
| [GDACS](https://www.gdacs.org/) | Global disaster alerts | 🟢 (server-side) | **Live** — 5 min |
| [ACLED](https://acleddata.com/) | Armed-conflict events | 🔑 free account (OAuth2) | Live † |
| [NGA MSI — ASAM](https://msi.nga.mil/) | Maritime piracy incidents | 🟢 (server-side) | Periodic † |
| [OFAC SDN](https://ofac.treasury.gov/specially-designated-nationals-and-blocked-persons-list-sdn-human-readable-lists) | Sanctioned-vessel overlay | 🟢 (server-side) | Static — 24 h |
| [gpsjam.org](https://gpsjam.org/) | GPS interference (aggregated) | 🟢 (server-side) | Daily |
| *Derived in Omniscope* | GPS jamming from ADS-B NIC/NACp | — | **Live** |

> † Some government feeds occasionally restructure or rate-limit server-side
> access. These integrations are fully wired and **degrade gracefully** (the
> layer is simply empty rather than crashing); where a live route is currently
> blocked upstream, previously-ingested events still replay in **playback**.

---

## 🧱 Tech Stack

| Area | Technology |
|---|---|
| Globe / rendering | [CesiumJS](https://cesium.com/) 1.125 via [Resium](https://resium.reearth.io/) |
| Framework | [React](https://react.dev/) 19 + [Vite](https://vite.dev/) 6 |
| Language | [TypeScript](https://www.typescriptlang.org/) 5.5 (strict) |
| State | [Zustand](https://zustand-demo.pmnd.rs/) 5 (with `persist` for user prefs) |
| Styling / UI | [Tailwind CSS](https://tailwindcss.com/) v4 + [Radix UI](https://www.radix-ui.com/) primitives + [Framer Motion](https://www.framer.com/motion/) |
| Orbital math | [satellite.js](https://github.com/shashwatak/satellite-js) 7 (SGP4/SDP4) in a Web Worker |
| Geospatial indexing | [h3-js](https://github.com/uber/h3-js) 4 (GPS-jamming hex cells) |
| Client cache | [idb-keyval](https://github.com/jakearchibald/idb-keyval) 6 (IndexedDB) |
| Validation | [Zod](https://zod.dev/) 4 |
| Backend | [Node.js](https://nodejs.org/) (ESM, zero-framework HTTP) + [PostgreSQL](https://www.postgresql.org/) 16 via `pg` |
| DB admin | [pgweb](https://github.com/sosedoff/pgweb) sidecar (auth-gated) |
| Testing | [Vitest](https://vitest.dev/) — **2,600+** unit tests |
| Packaging | [Docker Compose](https://docs.docker.com/compose/) (nginx + proxy + postgres + pgweb) |

---

## 🏗️ Architecture

The browser does the rendering; a small **Node proxy** exists for two reasons —
to bypass CORS / inject free API keys for feeds that browsers can't call
directly, and to **record history to PostgreSQL** so the playback time-travel
feature can replay past state. Many CORS-friendly feeds (USGS, EONET, NWS,
CelesTrak, OurAirports, WRI, NOAA SWPC, tectonic plates) are fetched **directly**
from the browser and never touch the backend.

```mermaid
flowchart LR
    subgraph Browser["🌐 Browser — React + CesiumJS SPA"]
        Globe["3D Globe + ~40 layers"]
        HUD["HUD · Inspectors · ⌘K · Draw tools · Playback"]
    end

    subgraph Server["🐳 Server — Docker Compose"]
        NGINX["nginx<br/>static SPA + /api/* reverse proxy"]
        PROXY["Node proxy (ESM)<br/>collectors + JSON API"]
        PG[("PostgreSQL 16<br/>history store")]
        PGWEB["pgweb<br/>(admin-gated)"]
    end

    direct["CORS-friendly feeds<br/>(USGS · EONET · NWS · CelesTrak · …)"]
    proxied["Key'd / CORS-blocked feeds<br/>(ADS-B · AIS · OpenAIP · FAA · GDELT · …)"]

    Globe <-->|HTTPS| NGINX
    HUD <-->|HTTPS| NGINX
    NGINX -->|"/api/*"| PROXY
    PROXY <--> PG
    PGWEB -.-> PG
    PROXY <-->|poll / stream| proxied
    Browser <-->|fetch directly| direct
```

**Live vs. playback windowing.** In *live* mode the globe reads the latest
in-memory/Postgres snapshot per layer. In *playback* mode the `usePlaybackData`
hook fetches adaptive-width **time windows** (`/api/<layer>/window?start&end`)
bounded to the current viewport, with look-ahead prefetch so scrubbing stays
smooth. Background collectors continuously ingest the live feeds into Postgres on
a rolling, configurable retention window (`HISTORY_RETENTION_DAYS`, default 1 day):

```
adsb.lol ─5s─▶ flight collector ─▶ Postgres (flight_snapshots)
                     └─▶ jamming collector ─▶ Postgres (jamming_windows, NIC/NACp)
AIS (AISStream) ───▶ ships collector ──▶ Postgres (ship_snapshots)
GDELT · Liveuamap · ASAM · GDACS ─▶ events collectors ─▶ Postgres (events, unified)

Browser ── live      ──▶ nginx ▶ proxy ▶ latest snapshot (in-memory / DB)
Browser ── playback  ──▶ nginx ▶ proxy ▶ Postgres window query (configurable history)
```

Code is organised **one folder per layer** across `src/components/` (rendering),
`src/lib/` (API clients, parsers, math), and `src/store/` (Zustand stores).
The backend lives in `proxy/` (`server.mjs`, `db/` collectors + schema, route
modules).

---

## 🚀 Getting Started

### Prerequisites

- [**Docker**](https://docs.docker.com/get-docker/) + Docker Compose (the
  simplest path), **or** [**Node.js 22**](https://nodejs.org/) + npm for local dev.
- A free [**Cesium Ion token**](https://ion.cesium.com/tokens) — the only key the
  app really wants (without it the globe falls back to degraded OSM imagery and
  has no terrain).

### Run with Docker (recommended)

```bash
git clone https://github.com/TanishqChamoli/Omniscope.git
cd Omniscope
cp .env.example .env
#   → open .env and set VITE_CESIUM_ION_TOKEN (and any optional keys below)
docker compose up -d --build
```

Open **http://localhost** — toggle **FLIGHTS** in the layer panel and aircraft
appear within ~15 s (the collector needs a few cycles to warm up the database).

The Compose stack runs four services: `frontend` (nginx, serves the SPA + proxies
`/api/*`), `proxy` (Node + collectors), `postgres` (history store, internal-only),
and `pgweb` (admin-gated DB UI).

### Run locally (dev)

```bash
npm install
cp .env.example .env.local      # .env.local is gitignored; takes priority
npm run dev:all                 # Vite dev server + Node proxy together
```

Open **http://localhost:5173**. (`npm run dev` alone starts only the frontend —
flights, ships, cables, GPS jamming, no-fly zones, and events need the proxy, so
use `dev:all`.) Other scripts: `npm run build`, `npm run test` (Vitest).

### Environment variables

All keys are **optional except `VITE_CESIUM_ION_TOKEN`** — every other layer
degrades gracefully (its toggle is disabled or empty) when its key is missing.
`VITE_*` vars are baked into the bundle at **build time**, so re-run
`docker compose up -d --build` after changing them.

| Variable | Required | Unlocks | Get it (free) |
|---|---|---|---|
| `VITE_CESIUM_ION_TOKEN` | **Yes** | 3D terrain + high-res imagery | [ion.cesium.com/tokens](https://ion.cesium.com/tokens) |
| `VITE_FIRMS_API_KEY` | Optional | Wildfires (NASA FIRMS) | [firms.modaps.eosdis.nasa.gov](https://firms.modaps.eosdis.nasa.gov/api/map_key/) |
| `AISSTREAM_API_KEY` | Optional | Ships (live AIS) · server-side | [aisstream.io](https://aisstream.io) |
| `OPENAIP_API_KEY` | Optional | Restricted/special-use airspace · server-side | [openaip.net](https://www.openaip.net/) |
| `ACLED_USERNAME` / `ACLED_PASSWORD` / `ACLED_CLIENT_ID` | Optional | ACLED conflict events · server-side | [acleddata.com](https://acleddata.com/) |
| `ADMIN_USER` / `ADMIN_PASS` | Optional | Admin dashboard creds (default `admin`/`admin`) | — change before exposing |
| `PROXY_HOST_PORT` / `FRONTEND_HOST_PORT` | Optional | Host port overrides | — |
| `POSTGRES_*` | Optional | Override Compose DB credentials | — |
| `HISTORY_RETENTION_DAYS` | Optional | Playback history depth (days) — see note below (default `1`) | — |

> 🔒 **Never commit real secrets.** `.env` and `.env.local` are gitignored; keep
> keys out of version control. Server-side keys (`AISSTREAM_API_KEY`,
> `OPENAIP_API_KEY`, `ACLED_*`) are injected by the proxy and are **never**
> bundled into the browser.

> 🗃️ **History retention (`HISTORY_RETENTION_DAYS`).** Background collectors
> keep a rolling window of flight / ship / event history in Postgres for the
> playback scrubber, and the `/api/<layer>/window` endpoints are capped to the
> same horizon. The default is **1 day**, which keeps the database tiny — a good
> fit for a laptop or a free-tier host. Raise it (e.g. `HISTORY_RETENTION_DAYS=7`
> in `.env` then `docker compose up -d` to restart the proxy, or just re-export
> in your shell for `npm run dev:all`) for a deeper time-travel window at the
> cost of more disk. The live ship / flight in-memory caches (~3 h / 90 s) are
> independent and unaffected — this knob controls **history only**.

---

## 🖼️ Screenshots

> Drop images into [`docs/screenshots/`](docs/screenshots/README.md) using the
> exact filenames below — the gallery and the feature sections above pick them up
> automatically. Each file has a description of what to capture in the
> [screenshots guide](docs/screenshots/README.md).

| | |
|---|---|
| ![Hero](docs/screenshots/hero.png)<br/><sub>`hero.png` — the full globe with multiple layers live.</sub> | ![Layer panel](docs/screenshots/layer-panel.png)<br/><sub>`layer-panel.png` — domain taxonomy + search.</sub> |
| ![Flights](docs/screenshots/globe-with-flights.png)<br/><sub>`globe-with-flights.png` — ADS-B traffic + trail.</sub> | ![Airspace](docs/screenshots/airspace.png)<br/><sub>`airspace.png` — restricted airspace, no-fly & TFRs.</sub> |
| ![Playback](docs/screenshots/playback-scrubber.png)<br/><sub>`playback-scrubber.png` — time-travel scrubber.</sub> | ![Command palette](docs/screenshots/cmd-k-search.png)<br/><sub>`cmd-k-search.png` — ⌘K global search.</sub> |
| ![Draw tools](docs/screenshots/tripwire-geofence.png)<br/><sub>`tripwire-geofence.png` — tripwire + geofence.</sub> | ![Inspector](docs/screenshots/inspector.png)<br/><sub>`inspector.png` — entity detail + copy buttons.</sub> |

---

## 🙏 Acknowledgements & Attribution

Omniscope exists only because of the organisations and communities that publish
their data **freely and openly**. Please respect each provider's terms when
reusing this project, and **credit them** in any derived work:

- **Aviation & maritime:** [adsb.lol](https://adsb.lol) (flights, ODbL 1.0 —
  attribution shown in-app), [AISStream.io](https://aisstream.io) (AIS),
  [VesselFinder](https://www.vesselfinder.com) (supplementary, unofficial — not
  affiliated), [OurAirports](https://ourairports.com/), [NGA World Port
  Index](https://msi.nga.mil/Publications/WPI), [TeleGeography](https://www.submarinecablemap.com/)
  (submarine cables, © TeleGeography), [FAA](https://tfr.faa.gov/),
  [OpenAIP](https://www.openaip.net/).
- **Space:** [CelesTrak](https://celestrak.org) (Dr. T.S. Kelso) and
  [Mike McCants](https://www.mmccants.org/tles/) for satellite elements;
  [The Space Devs](https://thespacedevs.com/) Launch Library 2.
- **Earth & weather:** [USGS](https://earthquake.usgs.gov/),
  [NASA EONET / FIRMS / GIBS / EOSDIS](https://www.earthdata.nasa.gov/),
  [NOAA](https://www.noaa.gov/) (NHC, NWS, SWPC), [Blitzortung](https://www.blitzortung.org/)
  and its volunteer station operators, and the
  [PB2002 tectonic plate model](https://github.com/fraxen/tectonicplates) (Peter Bird).
- **Infrastructure:** [World Resources Institute](https://www.wri.org/) (Global
  Power Plant Database), [OpenStreetMap](https://www.openstreetmap.org/copyright)
  contributors (© OpenStreetMap, ODbL), [PeeringDB](https://www.peeringdb.com/).
- **Geopolitical & intel:** [ACLED](https://acleddata.com/) (**attribution
  required** in any published output), [GDACS](https://www.gdacs.org/),
  [GDELT](https://www.gdeltproject.org/), [Liveuamap](https://liveuamap.com/),
  [NGA MSI ASAM](https://msi.nga.mil/), the U.S. Treasury
  [OFAC SDN list](https://ofac.treasury.gov/), and [gpsjam.org](https://gpsjam.org/) (John Wiseman).
- **The engine:** [CesiumJS](https://cesium.com/) and the broader open-source
  ecosystem listed in the [tech stack](#-tech-stack).

Logos and trademarks belong to their respective owners. Omniscope is not
affiliated with or endorsed by any of the data providers above.

---

## 📄 License

Released under the **MIT License** — see [`LICENSE`](LICENSE).

> The MIT license covers Omniscope's **own source code only**. The third-party
> **data** it displays is governed by each provider's own terms and licenses
> (see [Attribution](#-acknowledgements--attribution)); review them before any
> non-personal or commercial use.

---

<div align="center">
<sub>Built as a personal / portfolio project by <a href="https://github.com/TanishqChamoli">Tanishq Chamoli</a>. Data is free and open; the views are yours to explore.</sub>
</div>
