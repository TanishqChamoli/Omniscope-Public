import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import cesium from 'vite-plugin-cesium';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

export default defineConfig({
  plugins: [
    react(),
    cesium(),
    tailwindcss(),
  ],
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        // Split stable, heavy vendors into their own long-term-cacheable chunks
        // so they download in parallel and don't re-bloat the app's main chunk
        // (which previously shipped as a single ~1.3 MB file). Each predicate
        // matches by node_modules path; anything unmatched stays with the app.
        manualChunks(id) {
          // Vite injects a dynamic-import preload helper (virtual module
          // "\0vite/preload-helper") that the entry needs for every React.lazy
          // import. Left to Rollup's default placement it can be co-located
          // inside a purely-lazy vendor chunk (here: satellite), which then
          // forces the entry to statically import that vendor just to read the
          // helper — dragging it into the initial load even though no eager
          // code path uses it. Pin the helper to react-vendor (already a
          // critical-path static import) so lazy vendors stay lazy.
          if (id.includes('vite/preload-helper')) {
            return 'react-vendor';
          }

          if (!id.includes('node_modules')) return undefined;

          // CesiumJS engine. (The prebuilt static assets — Workers, Assets,
          // Widgets — are copied separately by vite-plugin-cesium and fetched
          // on demand; this only groups the imported JS API surface.)
          if (id.includes('node_modules/cesium/') || id.includes('node_modules/@cesium/')) {
            return 'cesium';
          }

          // satellite.js (WASM SGP4). Only reached via dynamic import() (the
          // propagator hook) and the propagator web worker, so this chunk is
          // never part of the initial load.
          if (id.includes('node_modules/satellite.js/')) {
            return 'satellite';
          }

          // framer-motion animation runtime (+ its motion-* sibling packages).
          if (
            id.includes('node_modules/framer-motion/') ||
            id.includes('node_modules/motion-dom/') ||
            id.includes('node_modules/motion-utils/')
          ) {
            return 'framer-motion';
          }

          // recharts is not currently a dependency — rule reserved so a future
          // charts addition code-splits cleanly instead of growing main again.
          if (id.includes('node_modules/recharts/')) {
            return 'recharts';
          }

          // React core kept together (react + react-dom + scheduler) to avoid
          // cross-chunk initialization-order hazards.
          if (
            id.includes('node_modules/react/') ||
            id.includes('node_modules/react-dom/') ||
            id.includes('node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }

          return undefined;
        },
      },
    },
  },
  optimizeDeps: {
    esbuildOptions: {
      target: 'esnext',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  worker: {
    format: 'es',
  },
  server: {
    proxy: {
      '/api/flights': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/faa': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/gpsjam': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/cables': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/ports': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/military-bases': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/ais': {
        target: 'http://localhost:8787',
        ws: true,
      },
      '/api/ships': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/sanctions': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/events': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/launches': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/cyclones': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/lightning': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/airspace': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
      '/api/tfr': {
        target: 'http://localhost:8787',
        changeOrigin: false,
      },
    },
  },
});
