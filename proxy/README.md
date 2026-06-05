# Omniscope Proxy

Lightweight Node.js HTTP proxy that tunnels browser requests to upstream APIs
(airplanes.live, GPSJam, FAA, etc.), adding proper headers and CORS support
so the browser can access the data via same-origin relative paths.

## Architecture

```
Browser → localhost:5173/api/airplanes/* (Vite dev server)
       → localhost:8787/api/airplanes/* (Node proxy)
       → api.airplanes.live/v2/*       (upstream)
```

In production, replace Vite with nginx:
```
Browser → your-domain.com/api/airplanes/* (nginx)
       → localhost:8787/api/airplanes/*   (Node proxy)
       → api.airplanes.live/v2/*         (upstream)
```

## Running locally

```bash
# Terminal 1: start the proxy
cd proxy && npm start

# Terminal 2: start Vite dev server
npm run dev
```

Both start the proxy on `localhost:8787` and Vite on `localhost:5173`.
Vite is configured to forward `/api/airplanes/*` requests to the proxy.

## Self-test

On startup the proxy fires a test request to airplanes.live and prints:
- `✅ upstream OK (350 ms, 1580.2 KB)` — working
- `❌ upstream FAILED: ETIMEDOUT (30000 ms)` — host can't reach upstream

## Supported routes

| Local path | Upstream |
|---|---|
| `/api/airplanes/*` | `https://api.airplanes.live/v2/*` |
| `/api/gpsjam/*` | `https://gpsjam.org/h3/*` |
| `/api/faa/*` | `https://tfr.faa.gov/tfrapi/*` |
| `/api/cables/*` | `https://www.submarinecablemap.com/api/v3/*` |
| `/api/smithsonian/*` | `https://volcano.si.edu/*` |
| `/api/usgs-volcano/*` | `https://volcanoes.usgs.gov/*` |

## Key endpoints (airplanes.live)

- `/api/airplanes/mil` — all military aircraft worldwide
- `/api/airplanes/point/{lat}/{lon}/{radius}` — aircraft within radius (max 250nm)
- `/api/airplanes/pia` — Privacy ICAO Address aircraft
- `/api/airplanes/ladd` — FAA LADD-blocked aircraft

No authentication required. Rate limit: 1 request/second.

## Production (Docker)

The `docker-compose.yml` at the repo root builds and runs both the proxy
and the nginx frontend. The nginx config forwards all `/api/*` requests
to the proxy container.

## Adding more upstream APIs

Edit `ROUTES` in `server.mjs`:
```js
const ROUTES = {
  '/api/airplanes/': 'https://api.airplanes.live/v2/',
  '/api/gpsjam/': 'https://gpsjam.org/h3/',
  // Add new routes here
};
```
