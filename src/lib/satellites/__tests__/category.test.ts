import { describe, it, expect } from 'vitest';
import { classifySatellite } from '../category';

const ISS_NORAD_ID = 25544;

describe('classifySatellite', () => {
  // ── Starlink ──────────────────────────────────────────────────────────────

  it('classifies STARLINK-1234 as starlink', () => {
    expect(classifySatellite('STARLINK-1234', 99999)).toBe('starlink');
  });

  it('classifies a Gen-2 Starlink as starlink', () => {
    expect(classifySatellite('STARLINK-G10-5', 88888)).toBe('starlink');
  });

  it('is case-insensitive for starlink', () => {
    expect(classifySatellite('starlink-100', 77777)).toBe('starlink');
  });

  // ── ISS / Crewed ──────────────────────────────────────────────────────────

  it('classifies NORAD 25544 as iss regardless of name', () => {
    expect(classifySatellite('RANDOM NAME', ISS_NORAD_ID)).toBe('iss');
  });

  it('classifies CSS (Tianhe) as iss by name', () => {
    expect(classifySatellite('CSS (TIANHE)', 999)).toBe('iss');
  });

  it('classifies TIANGONG-1 as iss by name', () => {
    expect(classifySatellite('TIANGONG-1', 37820)).toBe('iss');
  });

  it('classifies ZARYA as iss by name', () => {
    expect(classifySatellite('ZARYA', 25544)).toBe('iss'); // also covered by NORAD ID
  });

  it('classifies ZVEZDA as iss by name', () => {
    expect(classifySatellite('ZVEZDA', 25544)).toBe('iss');
  });

  // ── GPS / GNSS ────────────────────────────────────────────────────────────

  it('classifies NAVSTAR as gps', () => {
    expect(classifySatellite('NAVSTAR 82 (USA 319)', 12345)).toBe('gps');
  });

  it('classifies GPS BIIF as gps', () => {
    expect(classifySatellite('GPS BIIF-1 (USA-213)', 12345)).toBe('gps');
  });

  it('classifies GLONASS-M as gps', () => {
    expect(classifySatellite('GLONASS-M', 12345)).toBe('gps');
  });

  it('classifies GALILEO as gps', () => {
    expect(classifySatellite('GALILEO-FOC M1', 12345)).toBe('gps');
  });

  it('classifies BEIDOU as gps', () => {
    expect(classifySatellite('BEIDOU-3 M1', 12345)).toBe('gps');
  });

  it('classifies IRNSS as gps', () => {
    expect(classifySatellite('IRNSS-1A', 39199)).toBe('gps');
  });

  it('classifies QZSS as gps', () => {
    expect(classifySatellite('QZSS-1 (MICHIBIKI)', 37158)).toBe('gps');
  });

  // ── GPS precedes military (regression) ───────────────────────────────────
  // GPS sats commonly include "(USA-NNN)" in their names; they must stay 'gps'.

  it('GPS with USA suffix stays gps, not military', () => {
    expect(classifySatellite('NAVSTAR 82 (USA 319)', 12345)).toBe('gps');
  });

  it('GPS BIIF with USA-NNN suffix stays gps, not military', () => {
    expect(classifySatellite('GPS BIIF-1 (USA-213)', 99901)).toBe('gps');
  });

  // ── Military ──────────────────────────────────────────────────────────────

  it('classifies USA-224 (classified US payload) as military', () => {
    expect(classifySatellite('USA-224', 38753)).toBe('military');
  });

  it('classifies "USA 276" (with space) as military', () => {
    expect(classifySatellite('USA 276', 41588)).toBe('military');
  });

  it('classifies COSMOS 2542 (Russian military) as military', () => {
    expect(classifySatellite('COSMOS 2542', 44945)).toBe('military');
  });

  it('classifies KOSMOS 2516 (alt transliteration) as military', () => {
    expect(classifySatellite('KOSMOS 2516', 43508)).toBe('military');
  });

  it('classifies LACROSSE 5 (US radar recce) as military', () => {
    expect(classifySatellite('LACROSSE 5', 28646)).toBe('military');
  });

  it('classifies ONYX (radar recce) as military', () => {
    expect(classifySatellite('ONYX', 28646)).toBe('military');
  });

  it('classifies NROL-xx as military', () => {
    expect(classifySatellite('NROL-76', 42689)).toBe('military');
  });

  it('classifies NRO payload by name as military', () => {
    expect(classifySatellite('NRO PAYLOAD', 99000)).toBe('military');
  });

  it('classifies DMSP (US military weather) as military', () => {
    expect(classifySatellite('DMSP 5D-3 F18', 35951)).toBe('military');
  });

  it('classifies SAR-LUPE 1 (German military) as military', () => {
    expect(classifySatellite('SAR-LUPE 1', 29650)).toBe('military');
  });

  it('classifies YAOGAN-30 (Chinese recce) as military', () => {
    expect(classifySatellite('YAOGAN-30 01A', 43097)).toBe('military');
  });

  it('classifies PERSONA (Russian optical recce) as military', () => {
    expect(classifySatellite('PERSONA', 36123)).toBe('military');
  });

  it('classifies ARKON (Russian radar recce) as military', () => {
    expect(classifySatellite('ARKON-2', 40895)).toBe('military');
  });

  it('classifies PRAETORIAN (GROUP=military sat) as military', () => {
    expect(classifySatellite('PRAETORIAN', 99902)).toBe('military');
  });

  it('classifies SAPPHIRE (Canadian DND) as military', () => {
    expect(classifySatellite('SAPPHIRE', 39086)).toBe('military');
  });

  // ── OneWeb ──────────────────────────────────────────────────────────────────

  it('classifies ONEWEB-0012 as oneweb', () => {
    expect(classifySatellite('ONEWEB-0012', 44057)).toBe('oneweb');
  });

  it('is case-insensitive for oneweb', () => {
    expect(classifySatellite('oneweb-0100', 45000)).toBe('oneweb');
  });

  // ── Weather ─────────────────────────────────────────────────────────────────

  it('classifies NOAA 19 as weather', () => {
    expect(classifySatellite('NOAA 19', 33591)).toBe('weather');
  });

  it('classifies GOES 16 as weather', () => {
    expect(classifySatellite('GOES 16', 41866)).toBe('weather');
  });

  it('classifies METEOR-M2 as weather', () => {
    expect(classifySatellite('METEOR-M2', 40069)).toBe('weather');
  });

  it('classifies METEOSAT as weather (distinct prefix from METEOR)', () => {
    expect(classifySatellite('METEOSAT-11', 40732)).toBe('weather');
  });

  it('classifies HIMAWARI as weather', () => {
    expect(classifySatellite('HIMAWARI-9', 41836)).toBe('weather');
  });

  it('classifies FENGYUN (non-debris) as weather', () => {
    expect(classifySatellite('FENGYUN 3D', 43010)).toBe('weather');
  });

  // ── Science / Earth observation ───────────────────────────────────────────────

  it('classifies HUBBLE SPACE TELESCOPE as science', () => {
    expect(classifySatellite('HUBBLE SPACE TELESCOPE', 20580)).toBe('science');
  });

  it('classifies HST (short name) as science', () => {
    expect(classifySatellite('HST', 20580)).toBe('science');
  });

  it('classifies SENTINEL-1A as science', () => {
    expect(classifySatellite('SENTINEL-1A', 39634)).toBe('science');
  });

  it('classifies LANDSAT 9 as science', () => {
    expect(classifySatellite('LANDSAT 9', 49260)).toBe('science');
  });

  it('classifies TERRA as science', () => {
    expect(classifySatellite('TERRA', 25994)).toBe('science');
  });

  // ── Debris / rocket bodies (precedence: wins over constellation & military) ──

  it('classifies a generic debris object as debris', () => {
    expect(classifySatellite('FENGYUN 1C DEB', 29228)).toBe('debris');
  });

  it('classifies STARLINK debris as debris (debris precedes starlink)', () => {
    expect(classifySatellite('STARLINK-1234 DEB', 99001)).toBe('debris');
  });

  it('classifies COSMOS debris as debris (debris precedes military)', () => {
    // Debris is matched FIRST so the Debris filter genuinely hides constellation
    // debris — even though "COSMOS …" otherwise matches the military pattern.
    expect(classifySatellite('COSMOS 2551 DEB', 56666)).toBe('debris');
  });

  it('classifies an SL-16 rocket body (R/B) as debris', () => {
    expect(classifySatellite('SL-16 R/B', 23705)).toBe('debris');
  });

  it('classifies a Falcon 9 rocket body as debris', () => {
    expect(classifySatellite('FALCON 9 R/B', 44235)).toBe('debris');
  });

  // ── Other ─────────────────────────────────────────────────────────────────

  it('classifies INTELSAT as other', () => {
    expect(classifySatellite('INTELSAT 34', 40941)).toBe('other');
  });

  it('classifies empty name with non-ISS noradId as other', () => {
    expect(classifySatellite('', 99999)).toBe('other');
  });
});
