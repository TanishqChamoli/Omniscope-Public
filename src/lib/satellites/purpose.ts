/**
 * Infers the purpose/use of a satellite from its name and object type.
 * Returns a human-readable string with an emoji prefix.
 */
export function inferPurpose(name: string, objectType: string): string {
  const upper = name.toUpperCase();

  // Communications constellations
  if (upper.startsWith('STARLINK')) return '📡 Communications (SpaceX Starlink)';
  if (upper.startsWith('ONEWEB')) return '📡 Communications (OneWeb broadband)';
  if (upper.startsWith('IRIDIUM')) return '📡 Communications (Iridium)';
  if (upper.includes('INTELSAT')) return '📡 Communications (Intelsat GEO)';
  if (upper.includes('SES')) return '📡 Communications (SES)';
  if (upper.includes('INMARSAT')) return '📡 Communications (Inmarsat)';
  if (upper.includes('EUTELSAT')) return '📡 Communications (Eutelsat)';
  if (upper.includes('TELESAT')) return '📡 Communications (Telesat)';
  if (upper.includes('VIASAT')) return '📡 Communications (Viasat)';
  if (upper.includes('ORBCOMM')) return '📡 Communications (ORBCOMM M2M)';
  if (upper.includes('GLOBALSTAR')) return '📡 Communications (Globalstar)';

  // Television / broadcast
  if (upper.includes('ECHOSTAR')) return '📺 Television broadcast (EchoStar)';
  if (upper.includes('DIRECTV') || upper.includes('DIRECT TV')) return '📺 Television broadcast (DirecTV)';
  if (upper.includes('SIRIUS') || upper.includes('XM')) return '📺 Satellite radio (SiriusXM)';

  // Navigation
  if (upper.startsWith('GPS') || upper.startsWith('NAVSTAR')) return '🧭 Navigation (US GPS)';
  if (upper.startsWith('GLONASS')) return '🧭 Navigation (Russia GLONASS)';
  if (upper.startsWith('GALILEO')) return '🧭 Navigation (EU Galileo)';
  if (upper.startsWith('BEIDOU') || upper.includes('COMPASS')) return '🧭 Navigation (China BeiDou)';
  if (upper.includes('IRNSS') || upper.includes('NAVIC')) return '🧭 Navigation (India NavIC)';
  if (upper.startsWith('QZSS') || upper.includes('MICHIBIKI')) return '🧭 Navigation (Japan QZSS)';

  // Earth observation
  if (upper.startsWith('LANDSAT')) return '🛰️ Earth observation (Landsat)';
  if (upper.startsWith('SENTINEL')) return '🛰️ Earth observation (ESA Copernicus)';
  if (upper.includes('WORLDVIEW')) return '🛰️ Earth observation (Maxar)';
  if (upper.includes('PLANET') || upper.startsWith('FLOCK') || upper.startsWith('DOVE'))
    return '🛰️ Earth observation (Planet Labs)';
  if (upper.includes('SPOT')) return '🛰️ Earth observation (SPOT)';
  if (upper.includes('RAPIDEYE')) return '🛰️ Earth observation (RapidEye)';

  // Weather
  if (upper.startsWith('NOAA')) return '🌦️ Weather observation (NOAA)';
  if (upper.startsWith('GOES')) return '🌦️ Weather observation (GOES GEO)';
  if (upper.startsWith('METEOSAT')) return '🌦️ Weather observation (EUMETSAT)';
  if (upper.startsWith('HIMAWARI')) return '🌦️ Weather observation (Japan)';
  if (upper.startsWith('TIROS')) return '🌦️ Weather observation (legacy)';
  if (upper.includes('DMSP')) return '🌦️ Weather (US military)';
  if (upper.startsWith('FENGYUN') || upper.startsWith('FY-')) return '🌦️ Weather observation (China)';
  if (upper.includes('SUOMI') || upper.includes('NPP')) return '🌦️ Weather observation (Suomi NPP)';

  // Reconnaissance / Military
  if (upper.includes('USA ') || upper.startsWith('USA-')) return '🕵️ Military/classified (USA)';
  if (upper.includes('KH-') || upper.includes('KEYHOLE')) return '🕵️ Reconnaissance (US)';
  if (upper.includes('LACROSSE') || upper.includes('ONYX')) return '🕵️ Reconnaissance (US radar)';
  if (upper.includes('NROL') || upper.includes('NRO')) return '🕵️ Intelligence (NRO)';
  if (upper.startsWith('COSMOS') || upper.startsWith('KOSMOS'))
    return '🕵️ Military/dual-use (Russia)';

  // Crewed / Stations
  if (upper.includes('ISS') || upper.includes('ZARYA') || upper.includes('NAUKA'))
    return '👨‍🚀 International Space Station';
  if (upper.includes('TIANGONG') || upper.includes('TIANHE') || upper.includes('WENTIAN') || upper.includes('MENGTIAN'))
    return '👨‍🚀 China Space Station (Tiangong)';
  if (upper.includes('CREW DRAGON') || upper.includes('SOYUZ'))
    return '👨‍🚀 Crew vehicle';

  // Astronomy / Science
  if (upper.includes('HUBBLE') || upper.includes('HST')) return '🔭 Astronomy (Hubble)';
  if (upper.includes('JWST') || upper.includes('JAMES WEBB')) return '🔭 Astronomy (James Webb)';
  if (upper.includes('CHANDRA')) return '🔭 Astronomy (Chandra X-ray)';
  if (upper.includes('KEPLER')) return '🔭 Astronomy (Kepler)';
  if (upper.includes('TESS')) return '🔭 Astronomy (TESS)';
  if (upper.includes('FERMI')) return '🔭 Astronomy (Fermi gamma-ray)';

  // CubeSats
  if (upper.includes('CUBESAT') || upper.includes('LEMUR') || upper.includes('SPIRE'))
    return '🛸 Smallsat / CubeSat';

  // Cargo / resupply
  if (upper.includes('DRAGON') || upper.includes('CYGNUS') || upper.includes('PROGRESS') || upper.includes('HTV'))
    return '🚀 Cargo resupply vehicle';

  // Fallback by object type
  const objUpper = objectType.toUpperCase();
  if (objUpper === 'ROCKET BODY' || objUpper === 'R/B') return '🚀 Spent rocket upper stage';
  if (objUpper === 'DEBRIS' || objUpper === 'DEB') return '🪨 Space debris';
  if (objUpper === 'PAYLOAD' || objUpper === 'PAY') return '❓ Payload (purpose unknown)';

  return '❓ Unknown object';
}
