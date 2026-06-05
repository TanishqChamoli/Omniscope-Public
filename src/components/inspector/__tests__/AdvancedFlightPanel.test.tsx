// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Aircraft } from '@/lib/flights/types';
import { AdvancedFlightPanel } from '../AdvancedFlightPanel';

/**
 * Headless render smoke test for the Tier-2 Advanced inspector panel.
 *
 * We render the real component to static markup via `react-dom/server`
 * (no browser / jsdom required). `useEffect` does not run during static
 * rendering, so the photo + history fetches never fire — this verifies the
 * pure render output (squawk badge, deep links, graceful no-data fallbacks)
 * deterministically and without touching the network.
 */

function makeAircraft(overrides: Partial<Aircraft> = {}): Aircraft {
  return {
    icao24: 'hov001',
    callsign: 'RESCUE1',
    registration: 'D-HDRP',
    aircraftType: 'EC35',
    category: 'A7',
    longitude: 9.2,
    latitude: 48.7,
    altitudeM: 300,
    velocityMS: null,
    heading: null,
    verticalRateMS: null,
    squawk: '7700',
    onGround: false,
    isMilitary: false,
    isInteresting: false,
    lastContact: 1780000000,
    originCountry: null,
    ...overrides,
  };
}

describe('AdvancedFlightPanel — render smoke test', () => {
  it('renders collapsed by default with only the Advanced toggle', () => {
    const html = renderToStaticMarkup(<AdvancedFlightPanel aircraft={makeAircraft()} />);
    expect(html).toContain('Advanced');
    expect(html).toContain('aria-expanded="false"');
    // Expanded-only content must be absent while collapsed.
    expect(html).not.toContain('Planespotters');
    expect(html).not.toContain('EMERGENCY');
    expect(html).not.toContain('Squawk');
  });

  it('expands to show an emergency squawk badge for 7700', () => {
    const html = renderToStaticMarkup(
      <AdvancedFlightPanel aircraft={makeAircraft({ squawk: '7700' })} defaultExpanded />,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('EMERGENCY');
    expect(html).toContain('7700');
    expect(html).toContain('General emergency');
    // The general-emergency glyph.
    expect(html).toContain('\u26A0\uFE0F');
  });

  it('decodes a hijack squawk (7500)', () => {
    const html = renderToStaticMarkup(
      <AdvancedFlightPanel aircraft={makeAircraft({ squawk: '7500' })} defaultExpanded />,
    );
    expect(html).toContain('HIJACK');
    expect(html).toContain('7500');
  });

  it('decodes a radio-failure squawk (7600)', () => {
    const html = renderToStaticMarkup(
      <AdvancedFlightPanel aircraft={makeAircraft({ squawk: '7600' })} defaultExpanded />,
    );
    expect(html).toContain('RADIO FAIL');
    expect(html).toContain('7600');
  });

  it('shows a normal squawk quietly (no emergency styling)', () => {
    const html = renderToStaticMarkup(
      <AdvancedFlightPanel aircraft={makeAircraft({ squawk: '1000' })} defaultExpanded />,
    );
    expect(html).toContain('Squawk');
    expect(html).toContain('1000');
    expect(html).not.toContain('EMERGENCY');
    expect(html).not.toContain('HIJACK');
    expect(html).not.toContain('RADIO FAIL');
  });

  it('renders deep links with correctly-derived URLs', () => {
    const html = renderToStaticMarkup(
      <AdvancedFlightPanel
        aircraft={makeAircraft({ icao24: 'hov001', registration: 'D-HDRP', callsign: 'RESCUE1' })}
        defaultExpanded
      />,
    );
    // Planespotters uses the upper-cased hex.
    expect(html).toContain('href="https://www.planespotters.net/hex/HOV001"');
    // FR24 uses the lower-cased registration.
    expect(html).toContain('href="https://www.flightradar24.com/data/aircraft/d-hdrp"');
    // FlightAware uses the upper-cased callsign.
    expect(html).toContain('href="https://flightaware.com/live/flight/RESCUE1"');
    // External links open in a new tab safely.
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('omits registration/callsign deep links when those fields are missing', () => {
    const html = renderToStaticMarkup(
      <AdvancedFlightPanel
        aircraft={makeAircraft({ registration: null, callsign: null })}
        defaultExpanded
      />,
    );
    // Planespotters (hex-based) always present...
    expect(html).toContain('https://www.planespotters.net/hex/');
    // ...but the registration/callsign-derived links are gracefully dropped.
    expect(html).not.toContain('flightradar24.com');
    expect(html).not.toContain('flightaware.com');
  });

  it('hides sparklines when no history data is present', () => {
    // With effects not running, there is no fetched history — the panel must
    // degrade gracefully (no chart labels, no broken <img>) while still showing
    // always-available content (squawk + deep links).
    // Photo has moved to the InspectorPanel header; no <img> here regardless.
    const html = renderToStaticMarkup(
      <AdvancedFlightPanel aircraft={makeAircraft()} defaultExpanded />,
    );
    expect(html).not.toContain('Altitude'); // MetricSparkline label only renders with data
    expect(html).not.toContain('Ground speed');
    expect(html).not.toContain('<img'); // no image elements in Advanced
    // Graceful: the panel is still useful without network data.
    expect(html).toContain('EMERGENCY');
    expect(html).toContain('https://www.planespotters.net/hex/');
  });
});
