import { describe, it, expect } from 'vitest';
import {
  computeDensityGrid,
  normalizeDensity,
  densityColorStop,
  densityAlpha,
  heatmapCellSizeForHeight,
  type DensityPoint,
} from '@/lib/heatmap/density';

// Mirror of HeatmapLayer.collectPoints: ships use {lat,lon}, aircraft use {latitude,longitude}.
interface ShipLike { lat: number; lon: number }
interface AircraftLike { latitude: number; longitude: number }

function collectPoints(
  source: 'ships' | 'flights' | 'both',
  ships: ShipLike[],
  aircraft: AircraftLike[],
): DensityPoint[] {
  const pts: DensityPoint[] = [];
  if (source === 'ships' || source === 'both') {
    for (const s of ships) pts.push({ lat: s.lat, lon: s.lon });
  }
  if (source === 'flights' || source === 'both') {
    for (const a of aircraft) pts.push({ lat: a.latitude, lon: a.longitude });
  }
  return pts;
}

// Realistic distribution: a dense English-Channel shipping lane + a sparse mid-Atlantic
// flight corridor — exactly the "lanes pop out of noise" scenario the heatmap targets.
function makeShips(): ShipLike[] {
  const ships: ShipLike[] = [];
  for (let i = 0; i < 400; i++) {
    ships.push({ lat: 50.5 + (Math.sin(i) * 0.05), lon: 1.0 + i * 0.01 }); // tight lane
  }
  for (let i = 0; i < 30; i++) {
    ships.push({ lat: -20 + i, lon: -40 + i * 2 }); // scattered open-ocean
  }
  return ships;
}

function makeAircraft(): AircraftLike[] {
  const ac: AircraftLike[] = [];
  for (let i = 0; i < 150; i++) {
    ac.push({ latitude: 45 + Math.sin(i / 10) * 2, longitude: -30 + i * 0.3 }); // N-Atlantic corridor
  }
  return ac;
}

describe('HeatmapLayer runtime compute pipeline (integration)', () => {
  const ships = makeShips();
  const aircraft = makeAircraft();

  it('produces a bounded, density-ranked grid for "both" at a mid zoom', () => {
    const cellSizeDeg = heatmapCellSizeForHeight(3_000_000); // ~mid altitude
    expect(cellSizeDeg).toBeGreaterThan(0);

    const pts = collectPoints('both', ships, aircraft);
    expect(pts.length).toBe(ships.length + aircraft.length); // 580

    const grid = computeDensityGrid(pts, cellSizeDeg);
    expect(grid.cells.length).toBeGreaterThan(0);
    // Grid is bounded by resolution, never exceeds the global cell count for this size.
    const maxCols = Math.ceil(360 / cellSizeDeg) * Math.ceil(180 / cellSizeDeg);
    expect(grid.cells.length).toBeLessThanOrEqual(maxCols);
    // The dense Channel lane must dominate the count distribution.
    expect(grid.maxCount).toBeGreaterThan(1);
    const total = grid.cells.reduce((n, c) => n + c.count, 0);
    expect(total).toBe(pts.length); // every point binned exactly once
  });

  it('source selector changes which entities are aggregated', () => {
    const cell = heatmapCellSizeForHeight(3_000_000);
    const shipGrid = computeDensityGrid(collectPoints('ships', ships, aircraft), cell);
    const flightGrid = computeDensityGrid(collectPoints('flights', ships, aircraft), cell);
    const bothGrid = computeDensityGrid(collectPoints('both', ships, aircraft), cell);

    const sum = (g: typeof shipGrid) => g.cells.reduce((n, c) => n + c.count, 0);
    expect(sum(shipGrid)).toBe(ships.length);
    expect(sum(flightGrid)).toBe(aircraft.length);
    expect(sum(bothGrid)).toBe(ships.length + aircraft.length);
  });

  it('log-normalized color ramp spans blue→red and densest cell is hottest', () => {
    const grid = computeDensityGrid(collectPoints('both', ships, aircraft), heatmapCellSizeForHeight(3_000_000));
    const ts = grid.cells.map((c) => normalizeDensity(c.count, grid.maxCount));
    expect(Math.max(...ts)).toBeCloseTo(1, 5); // densest cell normalizes to 1
    expect(Math.min(...ts)).toBeGreaterThanOrEqual(0);

    const hot = densityColorStop(1);   // red  [239, 68, 68]
    const cold = densityColorStop(0);  // blue [37, 99, 235]
    expect(hot[0]).toBeGreaterThan(hot[2]);   // red channel dominant at peak
    expect(cold[2]).toBeGreaterThan(cold[0]); // blue channel dominant at floor
  });

  it('opacity multiplies through alpha; denser cells are less transparent', () => {
    const grid = computeDensityGrid(collectPoints('both', ships, aircraft), heatmapCellSizeForHeight(3_000_000));
    const sorted = [...grid.cells].sort((a, b) => b.count - a.count);
    const densest = sorted[0]!;
    const faintest = sorted[sorted.length - 1]!;

    const tDense = normalizeDensity(densest.count, grid.maxCount);
    const tFaint = normalizeDensity(faintest.count, grid.maxCount);

    const aFull = densityAlpha(tDense, 1.0);
    const aHalf = densityAlpha(tDense, 0.5);
    expect(aHalf).toBeCloseTo(aFull * 0.5, 5); // opacity scales linearly
    expect(densityAlpha(tDense, 0.7)).toBeGreaterThan(densityAlpha(tFaint, 0.7));
  });

  it('cell size grows as the camera zooms out (LOD)', () => {
    const near = heatmapCellSizeForHeight(150_000);
    const far = heatmapCellSizeForHeight(20_000_000);
    expect(far).toBeGreaterThanOrEqual(near);
  });
});
