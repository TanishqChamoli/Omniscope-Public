/**
 * Build searchable {@link EntityCandidate} lists from the live entity stores.
 *
 * These functions are PURE — they take plain store data (iterables / arrays /
 * the packed satellite Float32Array) and return candidates, so they're unit
 * testable without React or Zustand. The SearchBox memoizes the results and
 * feeds them to {@link rankEntities}.
 *
 * Satellite candidates intentionally carry NO position: the propagated
 * positions update ~1/s, and rebuilding ~thousands of candidates that often
 * would be wasteful when ranking only needs the name/id. The current position
 * is resolved lazily at select-time via {@link getSatellitePosition}.
 */
import type { Aircraft } from '@/lib/flights/types';
import type { Ship } from '@/lib/ships/types';
import type { TLEJsonRecord } from '@/lib/satellites/types';
import { FLOATS_PER_SATELLITE } from '@/lib/satellites/types';
import type { Port } from '@/lib/ports/types';
import type { EntityCandidate } from './types';

/** Lowercase + trim, returning `null` for empty/whitespace-only input. */
function term(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = value.trim().toLowerCase();
  return t.length > 0 ? t : null;
}

/**
 * Build flight candidates indexed by callsign, ICAO24 hex, and registration.
 *
 * The display label prefers the callsign, then the registration, then a
 * bracketed hex fallback so every aircraft is selectable even mid-handshake
 * before a callsign arrives.
 *
 * @param aircraft Live aircraft (e.g. `useFlightsStore.aircraft.values()`).
 * @returns One candidate per aircraft.
 */
export function buildFlightCandidates(aircraft: Iterable<Aircraft>): EntityCandidate[] {
  const out: EntityCandidate[] = [];
  for (const ac of aircraft) {
    const callsign = ac.callsign?.trim() ?? '';
    const registration = ac.registration?.trim() ?? '';
    const hex = ac.icao24;
    const label = callsign || registration || `[${hex.toUpperCase()}]`;
    const terms = [term(callsign), term(hex), term(registration)].filter(
      (t): t is string => t !== null,
    );
    out.push({
      kind: 'flight',
      id: hex,
      label,
      sublabel: hex.toUpperCase(),
      terms,
      lat: ac.latitude,
      lon: ac.longitude,
    });
  }
  return out;
}

/**
 * Build ship candidates indexed by vessel name and MMSI.
 *
 * Nameless vessels (AIS static data not yet received) fall back to an
 * `MMSI <id>` label so they remain selectable.
 *
 * @param ships Live ships (e.g. `useShipsStore.ships.values()`).
 * @returns One candidate per ship.
 */
export function buildShipCandidates(ships: Iterable<Ship>): EntityCandidate[] {
  const out: EntityCandidate[] = [];
  for (const ship of ships) {
    const name = ship.name?.trim() ?? '';
    const mmsi = ship.mmsi;
    const label = name || `MMSI ${mmsi}`;
    const terms = [term(name), term(mmsi)].filter((t): t is string => t !== null);
    out.push({
      kind: 'ship',
      id: mmsi,
      label,
      sublabel: `MMSI ${mmsi}`,
      terms,
      lat: ship.lat,
      lon: ship.lon,
    });
  }
  return out;
}

/**
 * Build satellite candidates indexed by object name, NORAD id, and intl designator.
 *
 * Position is left `null` — resolve it at select-time with
 * {@link getSatellitePosition} against the store's packed positions array.
 *
 * @param records TLE/OMM records (e.g. `useSatellitesStore.tleRecords`).
 * @returns One candidate per record.
 */
export function buildSatelliteCandidates(records: TLEJsonRecord[]): EntityCandidate[] {
  const out: EntityCandidate[] = [];
  for (const rec of records) {
    const name = rec.OBJECT_NAME?.trim() ?? '';
    const noradId = rec.NORAD_CAT_ID;
    const intlId = rec.OBJECT_ID?.trim() ?? '';
    const label = name || `NORAD ${noradId}`;
    const terms = [term(name), term(String(noradId)), term(intlId)].filter(
      (t): t is string => t !== null,
    );
    out.push({
      kind: 'satellite',
      id: String(noradId),
      label,
      sublabel: `NORAD ${noradId}`,
      terms,
      lat: null,
      lon: null,
    });
  }
  return out;
}

/**
 * Build port candidates indexed by port name and country.
 *
 * Ports are a static dataset (NGA World Port Index) loaded into the store only
 * while the ports layer is enabled, so candidates exist only when that data is
 * present. Nameless rows fall back to a `Port <id>` label so they stay
 * selectable; the country, when present, is added as a secondary search term
 * and shown as the dimmed sublabel.
 *
 * @param ports Live ports (e.g. `usePortsStore.ports`).
 * @returns One candidate per port.
 */
export function buildPortCandidates(ports: Iterable<Port>): EntityCandidate[] {
  const out: EntityCandidate[] = [];
  for (const port of ports) {
    const name = port.name?.trim() ?? '';
    const country = port.country?.trim() ?? '';
    const label = name || `Port ${port.id}`;
    const terms = [term(name), term(country)].filter((t): t is string => t !== null);
    out.push({
      kind: 'port',
      id: port.id,
      label,
      sublabel: country || 'Port',
      terms,
      lat: port.lat,
      lon: port.lon,
    });
  }
  return out;
}

/** A satellite's current geodetic position, extracted from the packed array. */
export interface SatellitePosition {
  lat: number;
  lon: number;
  altitudeKm: number;
}

/**
 * Resolve a satellite's current position from the packed propagation array.
 *
 * The store holds positions as a Float32Array of 5-float records
 * `[noradId, longitude, latitude, altitudeKm, velocityKmS]`
 * (see {@link FLOATS_PER_SATELLITE}). This scans for the matching NORAD id.
 *
 * @param noradId       The satellite's NORAD catalog id.
 * @param positions     The packed positions array, or `null` before first propagation.
 * @param positionCount Number of valid satellite records packed in `positions`.
 * @returns The position, or `null` when the satellite isn't in the current snapshot.
 */
export function getSatellitePosition(
  noradId: number,
  positions: Float32Array | null,
  positionCount: number,
): SatellitePosition | null {
  if (!positions) return null;
  const count = Math.min(positionCount, Math.floor(positions.length / FLOATS_PER_SATELLITE));
  for (let i = 0; i < count; i++) {
    const offset = i * FLOATS_PER_SATELLITE;
    if (positions[offset] === noradId) {
      return {
        lon: positions[offset + 1]!,
        lat: positions[offset + 2]!,
        altitudeKm: positions[offset + 3]!,
      };
    }
  }
  return null;
}
