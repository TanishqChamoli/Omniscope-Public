// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AircraftPhoto } from '@/lib/flights/planespotters';
import { AircraftPhotoThumbnailView } from '../InspectorPanel';

/**
 * Headless render tests for the AircraftPhotoThumbnailView component shown in
 * the inspector header.  Uses react-dom/server renderToStaticMarkup so tests
 * run in the Node environment without jsdom — no network, no effects, fully
 * deterministic.
 *
 * The smart AircraftPhotoThumbnail wrapper is not tested here (it only
 * orchestrates state; correctness lives in the view).
 */

const fakePhoto: AircraftPhoto = {
  thumbnailUrl: 'https://cdn.planespotters.net/photo/thumbnail_large.jpg',
  link: 'https://www.planespotters.net/photo/12345',
  photographer: 'J. Doe',
};

describe('AircraftPhotoThumbnailView — loading state', () => {
  it('shows a loading indicator and no image or placeholder text', () => {
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView
        status="loading"
        photo={null}
        callsign="QTR651"
        icao24="a1b2c3"
      />,
    );
    expect(html).toContain('Loading');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('No photo');
    expect(html).not.toContain('available');
  });
});

describe('AircraftPhotoThumbnailView — empty state', () => {
  it('shows explicit "No photo available" and no image element', () => {
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView
        status="empty"
        photo={null}
        callsign="QTR651"
        icao24="a1b2c3"
      />,
    );
    expect(html).toContain('No photo');
    expect(html).toContain('available');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('Loading');
  });

  it('shows the no-photo placeholder even when callsign is null', () => {
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView status="empty" photo={null} callsign={null} icao24="a1b2c3" />,
    );
    expect(html).toContain('No photo');
  });
});

describe('AircraftPhotoThumbnailView — loaded state', () => {
  it('renders the photo image with correct src, link, and attribution', () => {
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView
        status="loaded"
        photo={fakePhoto}
        callsign="QTR651"
        icao24="a1b2c3"
      />,
    );
    expect(html).toContain(fakePhoto.thumbnailUrl);
    expect(html).toContain(`href="${fakePhoto.link}"`);
    expect(html).toContain('© J. Doe');
    expect(html).toContain('rel="noopener noreferrer"');
    // Must have the <img> element
    expect(html).toContain('<img');
    // Must not show the empty-state or loading text
    expect(html).not.toContain('No photo');
    expect(html).not.toContain('Loading');
  });

  it('uses callsign as the image alt text', () => {
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView
        status="loaded"
        photo={fakePhoto}
        callsign="QTR651"
        icao24="a1b2c3"
      />,
    );
    expect(html).toContain('alt="QTR651 aircraft"');
  });

  it('falls back to upper-cased ICAO24 when callsign is absent', () => {
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView
        status="loaded"
        photo={fakePhoto}
        callsign={null}
        icao24="a1b2c3"
      />,
    );
    expect(html).toContain('alt="A1B2C3 aircraft"');
  });

  it('shows "Planespotters.net" credit when photographer is an empty string', () => {
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView
        status="loaded"
        photo={{ ...fakePhoto, photographer: '' }}
        callsign="QTR651"
        icao24="a1b2c3"
      />,
    );
    expect(html).toContain('Planespotters.net');
    expect(html).not.toContain('©');
  });

  it('renders nothing (empty string) when status is "loaded" but photo is null', () => {
    // Guard for the impossible-in-practice state where loaded + null photo coincide.
    const html = renderToStaticMarkup(
      <AircraftPhotoThumbnailView
        status="loaded"
        photo={null}
        callsign="QTR651"
        icao24="a1b2c3"
      />,
    );
    expect(html).toBe('');
  });
});
