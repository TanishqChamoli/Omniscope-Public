// proxy/militaryBasesFallback.mjs
//
// Static, committed fallback dataset of MAJOR military installations worldwide,
// stored as a standard GeoJSON FeatureCollection (Point geometries, [lon, lat]).
//
// WHY THIS EXISTS
// The Military Bases layer is normally populated from OpenStreetMap via the
// Overpass API (proxy/militaryBases.mjs). Overpass is routinely rate-limited or
// unreachable from server/datacenter IPs (e.g. EC2), so a live deployment can
// run for a long time before — or without ever — landing a successful upstream
// fetch. The prior behaviour ("graceful empty") left the layer showing nothing,
// which is not useful. This dataset guarantees the layer is NEVER silently empty:
// it is served whenever no live/durable Overpass result is available yet.
//
// It is intentionally a CURATED, SMALL set (~80) of well-known, public-record
// installations — enough to make the layer immediately meaningful at global
// zoom — not an attempt to mirror Overpass's thousands of features. Once a single
// Overpass fetch succeeds (this process, or any prior process via the durable
// Postgres cache) the richer live data supersedes this fallback.
//
// SHAPE: each Feature has a stable `id` ("fallback/<slug>" — namespaced so it can
// never collide with an OSM "node/way/relation/<id>") and `properties.{name,kind}`
// where `kind` is an OSM-style military classification
// (base | airfield | naval_base | barracks | military). Coordinates are
// [longitude, latitude] per the GeoJSON spec.
//
// All coordinates are approximate site centroids drawn from public knowledge;
// they are for global-scale map rendering, not navigation.

/**
 * @typedef {object} MilitaryBaseFeature
 * @property {'Feature'} type
 * @property {string} id - Stable "fallback/<slug>" id (namespaced away from OSM ids).
 * @property {{ name: string, kind: string }} properties - Display name + OSM-style military kind.
 * @property {{ type: 'Point', coordinates: [number, number] }} geometry - [lon, lat].
 */

/** Compact builder so the big literal below stays readable: (id, name, kind, lat, lon). */
function f(id, name, kind, lat, lon) {
  return {
    type: 'Feature',
    id: `fallback/${id}`,
    properties: { name, kind },
    geometry: { type: 'Point', coordinates: [lon, lat] },
  };
}

/**
 * Curated fallback military installations as a GeoJSON FeatureCollection.
 * Served by the proxy whenever no live/durable Overpass result exists yet, so the
 * Military Bases layer is never silently empty. Exported for direct import by
 * {@link import('./militaryBases.mjs')} and for unit testing.
 *
 * @type {{ type: 'FeatureCollection', features: MilitaryBaseFeature[] }}
 */
export const MILITARY_BASES_FALLBACK_GEOJSON = {
  type: 'FeatureCollection',
  features: [
    // ── United States — Army / Joint posts ───────────────────────────────────
    f('pentagon', 'The Pentagon', 'military', 38.8719, -77.0563),
    f('fort-liberty', 'Fort Liberty (Bragg)', 'base', 35.1411, -79.006),
    f('fort-cavazos', 'Fort Cavazos (Hood)', 'base', 31.1349, -97.7841),
    f('fort-moore', 'Fort Moore (Benning)', 'base', 32.3538, -84.97),
    f('fort-campbell', 'Fort Campbell', 'base', 36.6725, -87.4761),
    f('fort-carson', 'Fort Carson', 'base', 38.7375, -104.7889),
    f('fort-drum', 'Fort Drum', 'base', 44.0556, -75.7644),
    f('fort-sill', 'Fort Sill', 'base', 34.6592, -98.4023),
    f('fort-knox', 'Fort Knox', 'base', 37.8915, -85.9636),
    f('jblm', 'Joint Base Lewis-McChord', 'base', 47.0879, -122.5807),
    f('west-point', 'United States Military Academy (West Point)', 'base', 41.3915, -73.9568),
    f('usafa', 'United States Air Force Academy', 'base', 38.9983, -104.8613),
    f('schofield-barracks', 'Schofield Barracks', 'barracks', 21.4936, -158.0631),
    f('quantico', 'Marine Corps Base Quantico', 'base', 38.5223, -77.3045),
    f('camp-pendleton', 'Marine Corps Base Camp Pendleton', 'base', 33.3017, -117.3536),
    f('camp-lejeune', 'Marine Corps Base Camp Lejeune', 'base', 34.6404, -77.3398),

    // ── United States — Air Force ─────────────────────────────────────────────
    f('nellis-afb', 'Nellis AFB', 'airfield', 36.2361, -115.0342),
    f('edwards-afb', 'Edwards AFB', 'airfield', 34.9054, -117.8838),
    f('wright-patterson-afb', 'Wright-Patterson AFB', 'airfield', 39.8136, -84.0492),
    f('jb-andrews', 'Joint Base Andrews', 'airfield', 38.8108, -76.867),
    f('eglin-afb', 'Eglin AFB', 'airfield', 30.4833, -86.5254),
    f('travis-afb', 'Travis AFB', 'airfield', 38.2627, -121.9277),
    f('lackland-afb', 'JBSA-Lackland AFB', 'airfield', 29.3842, -98.6206),
    f('vandenberg-sfb', 'Vandenberg Space Force Base', 'airfield', 34.742, -120.5724),
    f('whiteman-afb', 'Whiteman AFB', 'airfield', 38.7301, -93.5479),
    f('minot-afb', 'Minot AFB', 'airfield', 48.4156, -101.3306),
    f('offutt-afb', 'Offutt AFB', 'airfield', 41.1183, -95.9126),
    f('tinker-afb', 'Tinker AFB', 'airfield', 35.4147, -97.3866),
    f('davis-monthan-afb', 'Davis-Monthan AFB', 'airfield', 32.1665, -110.883),
    f('luke-afb', 'Luke AFB', 'airfield', 33.535, -112.383),
    f('hill-afb', 'Hill AFB', 'airfield', 41.1239, -111.9731),

    // ── United States — Navy / Marine air / submarine ─────────────────────────
    f('ns-norfolk', 'Naval Station Norfolk', 'naval_base', 36.9467, -76.3286),
    f('nb-san-diego', 'Naval Base San Diego', 'naval_base', 32.68, -117.13),
    f('jb-pearl-harbor-hickam', 'Joint Base Pearl Harbor-Hickam', 'naval_base', 21.3469, -157.9397),
    f('nb-kitsap', 'Naval Base Kitsap', 'naval_base', 47.71, -122.71),
    f('subase-kings-bay', 'Naval Submarine Base Kings Bay', 'naval_base', 30.7969, -81.5103),
    f('nas-oceana', 'NAS Oceana', 'naval_base', 36.8205, -76.0333),
    f('nas-pensacola', 'NAS Pensacola', 'naval_base', 30.353, -87.319),
    f('nb-coronado', 'Naval Air Station North Island', 'naval_base', 32.6993, -117.215),

    // ── Europe — US & NATO ────────────────────────────────────────────────────
    f('ramstein-ab', 'Ramstein Air Base', 'airfield', 49.4369, 7.6003),
    f('spangdahlem-ab', 'Spangdahlem Air Base', 'airfield', 49.9727, 6.6925),
    f('grafenwoehr', 'Grafenwöhr Training Area', 'base', 49.6986, 11.9403),
    f('aviano-ab', 'Aviano Air Base', 'airfield', 46.0319, 12.5965),
    f('nas-sigonella', 'NAS Sigonella', 'naval_base', 37.4017, 14.9224),
    f('nsa-naples', 'Naval Support Activity Naples', 'naval_base', 40.8847, 14.29),
    f('ns-rota', 'Naval Station Rota', 'naval_base', 36.6453, -6.3494),
    f('souda-bay', 'Naval Support Activity Souda Bay', 'naval_base', 35.5317, 24.1469),
    f('incirlik-ab', 'Incirlik Air Base', 'airfield', 37.0017, 35.4259),
    f('raf-lakenheath', 'RAF Lakenheath', 'airfield', 52.4093, 0.561),
    f('raf-mildenhall', 'RAF Mildenhall', 'airfield', 52.3619, 0.4864),
    f('raf-brize-norton', 'RAF Brize Norton', 'airfield', 51.75, -1.5836),
    f('raf-marham', 'RAF Marham', 'airfield', 52.6483, 0.5506),
    f('hmnb-portsmouth', 'HMNB Portsmouth', 'naval_base', 50.8, -1.11),
    f('hmnb-clyde', 'HMNB Clyde (Faslane)', 'naval_base', 56.064, -4.82),
    f('hmnb-devonport', 'HMNB Devonport', 'naval_base', 50.385, -4.183),
    f('toulon-naval-base', 'Toulon Naval Base', 'naval_base', 43.1, 5.92),
    f('brest-naval-base', 'Brest Naval Base', 'naval_base', 48.364, -4.495),
    f('saint-dizier-ba113', 'Base aérienne 113 Saint-Dizier', 'airfield', 48.636, 4.8994),

    // ── Indo-Pacific — US & allied ────────────────────────────────────────────
    f('kadena-ab', 'Kadena Air Base', 'airfield', 26.3556, 127.7689),
    f('yokota-ab', 'Yokota Air Base', 'airfield', 35.7485, 139.3485),
    f('misawa-ab', 'Misawa Air Base', 'airfield', 40.7032, 141.3686),
    f('yokosuka', 'US Fleet Activities Yokosuka', 'naval_base', 35.2939, 139.6622),
    f('camp-humphreys', 'United States Army Garrison Humphreys', 'base', 36.965, 127.031),
    f('osan-ab', 'Osan Air Base', 'airfield', 37.0906, 127.0297),
    f('kunsan-ab', 'Kunsan Air Base', 'airfield', 35.9038, 126.6159),
    f('andersen-afb', 'Andersen AFB (Guam)', 'airfield', 13.584, 144.9244),
    f('nb-guam', 'Naval Base Guam', 'naval_base', 13.43, 144.65),
    f('raaf-tindal', 'RAAF Base Tindal', 'airfield', -14.5211, 132.3781),
    f('raaf-amberley', 'RAAF Base Amberley', 'airfield', -27.6406, 152.7122),
    f('hmas-stirling', 'HMAS Stirling', 'naval_base', -32.24, 115.69),

    // ── Middle East / Africa — US & allied ────────────────────────────────────
    f('al-udeid-ab', 'Al Udeid Air Base', 'airfield', 25.1173, 51.315),
    f('nsa-bahrain', 'Naval Support Activity Bahrain', 'naval_base', 26.2094, 50.6092),
    f('prince-sultan-ab', 'Prince Sultan Air Base', 'airfield', 24.0627, 47.5805),
    f('camp-lemonnier', 'Camp Lemonnier', 'base', 11.5472, 43.1597),
    f('pituffik-sb', 'Pituffik Space Base (Thule)', 'base', 76.5312, -68.7032),
    f('diego-garcia', 'Naval Support Facility Diego Garcia', 'naval_base', -7.3133, 72.4111),
    f('guantanamo-bay', 'Naval Station Guantanamo Bay', 'naval_base', 19.9061, -75.2078),

    // ── Other major powers (public-record principal installations) ────────────
    f('severomorsk', 'Severomorsk Naval Base', 'naval_base', 69.0769, 33.4169),
    f('kubinka-ab', 'Kubinka Air Base', 'airfield', 55.6075, 36.65),
    f('engels-2-ab', 'Engels-2 Air Base', 'airfield', 51.48, 46.21),
    f('hmeimim-ab', 'Hmeimim Air Base', 'airfield', 35.4011, 35.9486),
    f('yulin-naval-base', 'Yulin Naval Base', 'naval_base', 18.227, 109.53),
    f('qingdao-naval-base', 'Qingdao Naval Base', 'naval_base', 36.0986, 120.3719),
    f('ins-kadamba', 'INS Kadamba (Karwar)', 'naval_base', 14.82, 74.13),
    f('hindon-afs', 'Hindon Air Force Station', 'airfield', 28.7078, 77.3589),

    // ── Canada ────────────────────────────────────────────────────────────────
    f('cfb-halifax', 'CFB Halifax', 'naval_base', 44.65, -63.57),
    f('cfb-esquimalt', 'CFB Esquimalt', 'naval_base', 48.43, -123.44),
    f('cfb-trenton', 'CFB Trenton', 'airfield', 44.1189, -77.5281),
  ],
};
