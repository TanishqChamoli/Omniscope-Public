/**
 * Frontend-only lookup tables for enriching flight data with country, airline,
 * and aircraft model information. All data is derived from fields already
 * present on an {@link Aircraft} (ICAO 24-bit address, callsign, type designator)
 * — no extra network calls or backend changes required.
 */
export {
  lookupCountry,
  ICAO24_COUNTRY_RANGES,
  type CountryInfo,
  type Icao24CountryRange,
} from './icao24-country';

export {
  lookupAirline,
  AIRLINE_CODES,
  type AirlineInfo,
  type AirlineRecord,
} from './airline-codes';

export {
  lookupAircraftType,
  EXTRA_AIRCRAFT_TYPES,
  type AircraftTypeInfo,
  type AircraftTypeRecord,
} from './aircraft-types';
