import { json2satrec, propagate, gstime, eciToGeodetic, radiansToDegrees } from 'satellite.js';
import type { TLEJsonRecord, ComputeOrbitRequest, ComputeOrbitResponse } from './types';
import { FLOATS_PER_SATELLITE } from './types';
import { isWithinEpochValidity } from './epochValidity';

export interface PropagateRequest {
  type: 'propagate';
  tleJsonRecords: TLEJsonRecord[];
  currentTime: number;
  /**
   * Optional. When set, records whose TLE epoch is more than this many days
   * from `currentTime` are skipped (SGP4 is unreliable that far from epoch).
   * The live propagator omits this (it always targets "now" with fresh TLEs);
   * playback sets it so scrubbing far from a satellite's epoch hides it rather
   * than drawing a wildly-wrong position.
   */
  maxEpochAgeDays?: number;
}

export interface PropagateResponse {
  type: 'propagation-result';
  positions: Float32Array;
  count: number;
  propagatedAt: number;
}

type WorkerMessage = PropagateRequest | ComputeOrbitRequest;

self.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const msg = event.data;

  if (msg.type === 'propagate') {
    const { tleJsonRecords, currentTime, maxEpochAgeDays } = msg;
    const result = propagateAll(tleJsonRecords, currentTime, maxEpochAgeDays);

    const response: PropagateResponse = {
      type: 'propagation-result',
      positions: result.positions,
      count: result.count,
      propagatedAt: currentTime,
    };

    (self as unknown as Worker).postMessage(response, [result.positions.buffer]);
  } else if (msg.type === 'computeOrbit') {
    const result = computeOrbit(msg.tleRecord, msg.periodMs, msg.sampleStepMs, msg.startTime);

    const response: ComputeOrbitResponse = {
      type: 'orbit-result',
      noradId: msg.tleRecord.NORAD_CAT_ID,
      positions: result.positions,
      pointCount: result.pointCount,
    };

    (self as unknown as Worker).postMessage(response, [result.positions.buffer]);
  }
};

function propagateAll(
  records: TLEJsonRecord[],
  timeMs: number,
  maxEpochAgeDays?: number,
): { positions: Float32Array; count: number } {
  const date = new Date(timeMs);
  const gmst = gstime(date);
  const maxSats = records.length;
  const buffer = new Float32Array(maxSats * FLOATS_PER_SATELLITE);
  let count = 0;

  for (let i = 0; i < records.length; i++) {
    const raw = records[i]!;

    // Skip records whose epoch is too far from the target to trust SGP4
    // (playback only — live omits maxEpochAgeDays so this never runs there).
    if (maxEpochAgeDays != null && !isWithinEpochValidity(raw.EPOCH, timeMs, maxEpochAgeDays)) continue;

    let satrec;
    try {
      satrec = json2satrec(raw as never);
      if (!satrec || satrec.error !== 0) continue;
    } catch {
      continue;
    }

    let result;
    try {
      result = propagate(satrec, date);
    } catch {
      continue;
    }

    if (!result || !result.position) continue;

    const posEci = result.position;
    if (typeof posEci.x !== 'number' || isNaN(posEci.x)) continue;

    const geodetic = eciToGeodetic(posEci, gmst);
    const longitude = radiansToDegrees(geodetic.longitude);
    const latitude = radiansToDegrees(geodetic.latitude);
    const altitude = geodetic.height;

    if (isNaN(longitude) || isNaN(latitude) || isNaN(altitude)) continue;
    if (altitude < -100 || altitude > 100_000) continue;

    let velocityKmS = 0;
    if (result.velocity) {
      const vx = result.velocity.x;
      const vy = result.velocity.y;
      const vz = result.velocity.z;
      velocityKmS = Math.sqrt(vx * vx + vy * vy + vz * vz);
    }

    const offset = count * FLOATS_PER_SATELLITE;
    buffer[offset] = raw.NORAD_CAT_ID;
    buffer[offset + 1] = longitude;
    buffer[offset + 2] = latitude;
    buffer[offset + 3] = altitude;
    buffer[offset + 4] = velocityKmS;
    count++;
  }

  const trimmed = buffer.slice(0, count * FLOATS_PER_SATELLITE);
  return { positions: trimmed, count };
}

function computeOrbit(
  tleRecord: TLEJsonRecord,
  periodMs: number,
  sampleStepMs: number,
  startTime: number,
): { positions: Float64Array; pointCount: number } {
  let satrec;
  try {
    satrec = json2satrec(tleRecord as never);
    if (!satrec || satrec.error !== 0) {
      return { positions: new Float64Array(0), pointCount: 0 };
    }
  } catch {
    return { positions: new Float64Array(0), pointCount: 0 };
  }

  const numSamples = Math.ceil(periodMs / sampleStepMs) + 1;
  const buffer = new Float64Array(numSamples * 3);
  let count = 0;

  for (let i = 0; i < numSamples; i++) {
    const t = startTime + i * sampleStepMs;
    const date = new Date(t);

    let result;
    try {
      result = propagate(satrec, date);
    } catch {
      continue;
    }

    if (!result || !result.position) continue;

    const posEci = result.position;
    if (typeof posEci.x !== 'number' || isNaN(posEci.x)) continue;

    const gmst = gstime(date);
    const geodetic = eciToGeodetic(posEci, gmst);
    const longitude = radiansToDegrees(geodetic.longitude);
    const latitude = radiansToDegrees(geodetic.latitude);
    const altitude = geodetic.height;

    if (isNaN(longitude) || isNaN(latitude) || isNaN(altitude)) continue;

    const offset = count * 3;
    buffer[offset] = longitude;
    buffer[offset + 1] = latitude;
    buffer[offset + 2] = altitude;
    count++;
  }

  const trimmed = buffer.slice(0, count * 3);
  return { positions: trimmed, pointCount: count };
}
