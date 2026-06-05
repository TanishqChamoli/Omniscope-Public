import { useEffect, useRef, useCallback } from 'react';
import { useSatellitesStore } from '@/store/useSatellitesStore';
import type { PropagateRequest, PropagateResponse } from './propagator.worker';
import type { TLEJsonRecord } from './types';

const PROPAGATION_INTERVAL_MS = 1_000;

/**
 * Manages the satellite propagation lifecycle:
 * - Fetches TLE data when satellites are enabled
 * - Spawns a Web Worker for SGP4 propagation at ~1Hz
 * - Sends packed Float32Array positions to the store
 * - Cleans up worker on disable/unmount
 *
 * Mount once at app root (App.tsx). The hook itself carries no static
 * dependency on `satellite.js`: the CelesTrak/McCants/SATCAT modules (which
 * import the WASM SGP4 library) are loaded via dynamic `import()` only once
 * the satellites layer is first enabled, keeping satellite.js out of the
 * initial bundle.
 */
export function useSatellitePropagator(): void {
  const satellitesEnabled = useSatellitesStore((s) => s.satellitesEnabled);
  const tleRecords = useSatellitesStore((s) => s.tleRecords);
  const setTleRecords = useSatellitesStore((s) => s._setTleRecords);
  const setPositions = useSatellitesStore((s) => s._setPositions);
  const setLoading = useSatellitesStore((s) => s._setLoading);
  const setLoadError = useSatellitesStore((s) => s._setLoadError);

  const workerRef = useRef<Worker | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const tleRecordsRef = useRef<TLEJsonRecord[]>(tleRecords);

  tleRecordsRef.current = tleRecords;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const stopWorker = useCallback(() => {
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current);
      intervalRef.current = null;
    }
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
  }, []);

  const startWorker = useCallback(
    (initialRecords: TLEJsonRecord[]) => {
      stopWorker();
      tleRecordsRef.current = initialRecords;

      try {
        const worker = new Worker(
          new URL('./propagator.worker.ts', import.meta.url),
          { type: 'module' },
        );

        worker.onmessage = (event: MessageEvent<PropagateResponse>) => {
          if (!mountedRef.current) return;
          const { positions, count, propagatedAt } = event.data;
          setPositions(positions, count, propagatedAt);
        };

        worker.onerror = (err) => {
          console.warn('[Satellites] Worker error, falling back:', err.message);
          stopWorker();
        };

        workerRef.current = worker;

        const sendPropagation = () => {
          if (!workerRef.current || tleRecordsRef.current.length === 0) return;

          const msg: PropagateRequest = {
            type: 'propagate',
            tleJsonRecords: tleRecordsRef.current,
            currentTime: Date.now(),
          };
          workerRef.current.postMessage(msg);
        };

        sendPropagation();
        intervalRef.current = setInterval(sendPropagation, PROPAGATION_INTERVAL_MS);
      } catch (err) {
        console.warn('[Satellites] Failed to create worker:', err);
        setLoadError('Worker initialization failed');
      }
    },
    [stopWorker, setPositions, setLoadError],
  );

  useEffect(() => {
    if (!satellitesEnabled) {
      stopWorker();
      if (abortRef.current) {
        abortRef.current.abort('disabled');
        abortRef.current = null;
      }
      return;
    }

    if (tleRecords.length > 0) {
      startWorker(tleRecords);
      return () => stopWorker();
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);

    // Defer satellite.js (and the CelesTrak/McCants/SATCAT modules that import
    // it) out of the initial bundle — they are only fetched once the satellites
    // layer is enabled, so first load never pays for the WASM SGP4 library.
    Promise.all([import('./celestrak'), import('./mccants'), import('./satcat')])
      .then(([{ fetchTLEJson, mergeMilitarySupplemental }, { mergeMcCantsClassified }, { loadSatcat }]) =>
        fetchTLEJson('active', controller.signal)
          .then((records) => mergeMilitarySupplemental(records, controller.signal))
          .then((records) => mergeMcCantsClassified(records, controller.signal))
          .then((records) => {
            if (!mountedRef.current || controller.signal.aborted) return;
            setTleRecords(records);
            setLoading(false);
            startWorker(records);
            // Pre-warm the SATCAT catalog in the background (7-day TTL, ~3 MB).
            // This ensures purpose labels are populated by the time the user opens
            // Eyes-on-Point, without blocking the propagation startup path.
            loadSatcat().catch(() => {});
          }),
      )
      .catch((err) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Unknown fetch error';
        setLoadError(msg);
      });

    return () => {
      controller.abort('cleanup');
      stopWorker();
    };
  }, [satellitesEnabled, tleRecords.length, startWorker, stopWorker, setTleRecords, setLoading, setLoadError]);
}
