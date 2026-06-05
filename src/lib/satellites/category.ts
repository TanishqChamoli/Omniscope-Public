/**
 * Satellite type classification by name prefix and NORAD ID.
 *
 * Classification is intentionally name-prefix-driven for performance
 * (~8 k calls/s at 1 Hz). Not 100% accurate for every edge case, but
 * correct for all major constellations that dominate the catalog.
 *
 * Precedence (highest → lowest):
 *   ISS (NORAD ID 25544) → Debris/R-B → Starlink → OneWeb → ISS/Crewed (by name)
 *   → GPS/GNSS → Military → Weather → Science → Other
 *
 * Debris / rocket bodies are matched FIRST (by the catalog's " DEB" / "R/B"
 * tokens) so the Debris filter genuinely hides them — even constellation debris
 * such as "COSMOS 2251 DEB" buckets as 'debris', not its parent type.
 *
 * GPS constellations are checked before military so a GPS sat with a name like
 * "NAVSTAR 82 (USA 319)" stays in 'gps' rather than 'military'; military is
 * checked before weather so "DMSP" (a military weather program) stays military.
 */

export type SatelliteType =
  | 'starlink'
  | 'oneweb'
  | 'gps'
  | 'weather'
  | 'iss'
  | 'science'
  | 'debris'
  | 'military'
  | 'other';

/**
 * Canonical display order for the category sub-filter chips + legend. Ordered
 * roughly by how a user prioritises them: the big LEO constellations first
 * (Starlink, OneWeb), then GNSS, weather, crewed, science, and finally the
 * declutter buckets (debris / military) and the catch-all.
 */
export const ALL_SATELLITE_TYPES: readonly SatelliteType[] = [
  'starlink',
  'oneweb',
  'gps',
  'weather',
  'iss',
  'science',
  'debris',
  'military',
  'other',
] as const;

/** Human-readable label for each satellite type. */
export const CATEGORY_LABEL: Record<SatelliteType, string> = {
  starlink:  'Starlink',
  oneweb:    'OneWeb',
  gps:       'GPS / GNSS',
  weather:   'Weather',
  iss:       'ISS / Crewed',
  science:   'Science',
  debris:    'Debris / R/B',
  military:  'Military',
  other:     'Other',
};

/**
 * Hex colour for each category — must stay in sync with the
 * corresponding Cesium Color constants in SatelliteLayer.tsx and
 * PlaybackSatellites.tsx (all three are kept in lock-step so a category renders
 * the same colour live, in playback, and on its filter chip / legend).
 */
export const CATEGORY_COLOR: Record<SatelliteType, string> = {
  starlink: '#22d3ee', // cyan
  oneweb:   '#a78bfa', // violet
  gps:      '#4ade80', // green
  weather:  '#38bdf8', // sky blue
  iss:      '#f59e0b', // amber
  science:  '#f472b6', // pink
  debris:   '#94a3b8', // slate  (muted — debris is the declutter bucket)
  military: '#ef4444', // red  (matches app-wide military convention)
  other:    '#ffffff', // white
};

/** NORAD ID of the International Space Station (Zarya module). */
const ISS_NORAD_ID = 25544;

/**
 * Classify a satellite into a display category based on its OBJECT_NAME
 * and NORAD catalog ID.
 *
 * @param name    - OBJECT_NAME from the TLE/OMM record (e.g. "STARLINK-1234")
 * @param noradId - NORAD catalog number
 * @returns       The satellite type bucket
 *
 * @example
 * classifySatellite('STARLINK-1234', 99999)    // → 'starlink'
 * classifySatellite('STARLINK-1234 DEB', 99001) // → 'debris' (debris wins)
 * classifySatellite('COSMOS 2251 DEB', 33442)   // → 'debris'
 * classifySatellite('SL-16 R/B', 23705)         // → 'debris'
 * classifySatellite('ONEWEB-0012', 44057)       // → 'oneweb'
 * classifySatellite('NAVSTAR 82', 12345)        // → 'gps'
 * classifySatellite('USA-224', 38753)           // → 'military'
 * classifySatellite('COSMOS 2542', 44945)       // → 'military'
 * classifySatellite('NOAA 19', 33591)           // → 'weather'
 * classifySatellite('GOES 16', 41866)           // → 'weather'
 * classifySatellite('HUBBLE SPACE TELESCOPE', 20580) // → 'science'
 * classifySatellite('SENTINEL-1A', 39634)       // → 'science'
 * classifySatellite('anything', 25544)          // → 'iss'
 */
export function classifySatellite(name: string, noradId: number): SatelliteType {
  // ISS by NORAD ID — authoritative, independent of name
  if (noradId === ISS_NORAD_ID) return 'iss';

  const u = name.toUpperCase();

  // ── Debris / rocket bodies ────────────────────────────────────────────────
  // Matched FIRST so the Debris filter genuinely declutters: catalog debris is
  // suffixed " DEB" ("COSMOS 2251 DEB") and rocket bodies carry the "R/B" token
  // ("SL-16 R/B"). Checking before Starlink/Military means constellation debris
  // ("STARLINK-1234 DEB") and military debris bucket as 'debris', not the parent.
  if (u.includes(' DEB') || u.includes('R/B')) return 'debris';

  // Starlink — most common (~6 k of ~8 k active sats), fast-path next
  if (u.startsWith('STARLINK')) return 'starlink';

  // OneWeb — second-largest LEO broadband constellation ("ONEWEB-0012")
  if (u.startsWith('ONEWEB')) return 'oneweb';

  // Other crewed stations: CSS/Tiangong, Shenzhou, Crew Dragon, legacy ISS modules
  if (
    u.startsWith('CSS') ||
    u.startsWith('TIANGONG') ||
    u.startsWith('SHENZHOU') ||
    u.startsWith('CREW DRAGON') ||
    u.startsWith('ZARYA') ||
    u.startsWith('ZVEZDA')
  )
    return 'iss';

  // GPS / GNSS constellations — checked BEFORE military so that sats like
  // "NAVSTAR 82 (USA 319)" or "GPS BIIF-1 (USA-213)" stay in 'gps'.
  if (
    u.startsWith('NAVSTAR') ||
    u.startsWith('GPS') ||
    u.startsWith('GLONASS') ||
    u.startsWith('GALILEO') ||
    u.startsWith('BEIDOU') ||
    u.startsWith('IRNSS') ||
    u.startsWith('QZSS') ||
    u.startsWith('COMPASS')
  )
    return 'gps';

  // ── Military / Intelligence ───────────────────────────────────────────────
  // Patterns sourced from purpose.ts + supplemental GROUP=military names.
  // Checked BEFORE weather so "DMSP" (a military weather program) stays military.
  // Note: "USA " (with trailing space) and "USA-" prefix catch classified US
  // payloads without misclassifying e.g. "USAF TacSat" unless it matches.
  if (
    u.includes('USA ') ||         // classified US payloads (e.g. "USA 224")
    u.startsWith('USA-') ||       // hyphenated form (e.g. "USA-224")
    u.startsWith('COSMOS') ||     // Russian military/dual-use (Kosmos series)
    u.startsWith('KOSMOS') ||     // alternative transliteration
    u.includes('LACROSSE') ||     // US radar reconnaissance
    u.includes('ONYX') ||         // successor to Lacrosse
    u.includes('NROL') ||         // NRO launches
    u.includes('NRO') ||          // National Reconnaissance Office
    u.includes('DMSP') ||         // Defense Meteorological Satellite Program
    u.includes('SAR-LUPE') ||     // German military SAR constellation
    u.startsWith('YAOGAN') ||     // Chinese military reconnaissance
    u.includes('PERSONA') ||      // Russian optical reconnaissance
    u.includes('ARKON') ||        // Russian radar reconnaissance
    u.includes('PRAETORIAN') ||   // UK/allied military (GROUP=military)
    u.includes('SAPPHIRE')        // Canadian military surveillance (DND)
  )
    return 'military';

  // ── Weather / Meteorology ─────────────────────────────────────────────────
  // Civil weather + climate-observation programs (US, EU, Russia, China, India,
  // Japan). Checked after military so DMSP stays military.
  if (
    u.startsWith('NOAA') ||       // US polar-orbiting weather
    u.startsWith('GOES') ||       // US geostationary weather
    u.startsWith('METEOR') ||     // Russian polar weather (Meteor-M)
    u.startsWith('METEOSAT') ||   // EUMETSAT geostationary
    u.startsWith('MSG') ||        // Meteosat Second Generation
    u.startsWith('HIMAWARI') ||   // Japanese geostationary
    u.startsWith('FENGYUN') ||    // Chinese weather (Fengyun)
    u.startsWith('FY-') ||        // Fengyun alternative designation
    u.startsWith('INSAT') ||      // Indian geostationary
    u.startsWith('ELEKTRO') ||    // Russian geostationary weather
    u.startsWith('JPSS') ||       // Joint Polar Satellite System
    u.startsWith('SUOMI') ||      // Suomi NPP
    u.startsWith('DMSP')          // (defensive — already caught by military)
  )
    return 'weather';

  // ── Science / Earth observation ───────────────────────────────────────────
  // Major astrophysics + Earth-science / remote-sensing missions.
  if (
    u.includes('HUBBLE') ||
    u.startsWith('HST') ||
    u.includes('CHANDRA') ||
    u.includes('FERMI') ||
    u.includes('SWIFT') ||
    u.startsWith('JWST') ||
    u.includes('JAMES WEBB') ||
    u.startsWith('TESS') ||
    u.startsWith('KEPLER') ||
    u.startsWith('GAIA') ||
    u.startsWith('TERRA') ||
    u.startsWith('AQUA') ||
    u.startsWith('AURA') ||
    u.startsWith('LANDSAT') ||
    u.startsWith('SENTINEL') ||
    u.startsWith('JASON') ||
    u.startsWith('ICESAT') ||
    u.startsWith('GRACE') ||
    u.startsWith('SMAP') ||
    u.startsWith('CALIPSO') ||
    u.startsWith('CLOUDSAT') ||
    u.startsWith('SWOT')
  )
    return 'science';

  return 'other';
}

/**
 * Build a pre-indexed `Map<noradId, boolean>` from TLE records and category filters.
 *
 * The map encodes — once — whether each satellite's category is currently enabled.
 * Callers can do an O(1) `map.get(noradId)` inside tight scan loops instead of
 * calling `classifySatellite(name, noradId)` (which allocates a new string via
 * `toUpperCase()` and runs ~10 string checks) for every satellite on every tick.
 *
 * @param tleRecords     - Array of TLE records (only name + NORAD ID are read).
 * @param categoryFilters - Current per-category enabled flags from the store.
 * @returns Map from NORAD catalog ID to enabled boolean.
 *
 * @example
 * // Build once when tleRecords or categoryFilters change:
 * const index = buildEnabledIndex(tleRecords, categoryFilters);
 * // Use in a hot loop:
 * const isEnabled = (id: number) => index.get(id) ?? true;
 */
export function buildEnabledIndex(
  tleRecords: ReadonlyArray<{ NORAD_CAT_ID: number; OBJECT_NAME: string }>,
  categoryFilters: Record<SatelliteType, boolean>,
): Map<number, boolean> {
  const map = new Map<number, boolean>();
  for (const rec of tleRecords) {
    const cat = classifySatellite(rec.OBJECT_NAME, rec.NORAD_CAT_ID);
    map.set(rec.NORAD_CAT_ID, categoryFilters[cat]);
  }
  return map;
}
