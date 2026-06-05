import { describe, it, expect } from 'vitest';
import { buildSubscribeMessage } from './aisStream';

describe('buildSubscribeMessage', () => {
  it('produces valid JSON', () => {
    const msg = buildSubscribeMessage();
    expect(() => JSON.parse(msg)).not.toThrow();
  });

  it('includes global bounding box by default', () => {
    const parsed = JSON.parse(buildSubscribeMessage());
    expect(parsed.BoundingBoxes).toEqual([[[-90, -180], [90, 180]]]);
  });

  it('filters to PositionReport messages only', () => {
    const parsed = JSON.parse(buildSubscribeMessage());
    expect(parsed.FilterMessageTypes).toEqual(['PositionReport']);
  });

  it('does NOT include an APIKey field — key is injected server-side', () => {
    const parsed = JSON.parse(buildSubscribeMessage());
    // Security invariant: the client must never send the API key.
    expect(Object.prototype.hasOwnProperty.call(parsed, 'APIKey')).toBe(false);
    expect(parsed.APIKey).toBeUndefined();
  });

  it('accepts custom bounding boxes', () => {
    const boxes = [[[48, -5], [52, 2]]]; // rough North Sea box
    const parsed = JSON.parse(buildSubscribeMessage(boxes));
    expect(parsed.BoundingBoxes).toEqual(boxes);
  });

  it('preserves multiple bounding boxes', () => {
    const boxes = [
      [[-90, -180], [0, 0]],
      [[0, 0], [90, 180]],
    ];
    const parsed = JSON.parse(buildSubscribeMessage(boxes));
    expect(parsed.BoundingBoxes).toHaveLength(2);
    expect(parsed.BoundingBoxes).toEqual(boxes);
  });

  it('produces a message the proxy can parse and augment with APIKey', () => {
    // Simulate what the proxy does: parse, inject key, re-serialize.
    const clientMsg = buildSubscribeMessage();
    const proxied = JSON.parse(clientMsg);
    proxied.APIKey = 'test-server-key';
    const forwarded = JSON.parse(JSON.stringify(proxied));

    expect(forwarded.APIKey).toBe('test-server-key');
    expect(forwarded.BoundingBoxes).toEqual([[[-90, -180], [90, 180]]]);
    expect(forwarded.FilterMessageTypes).toEqual(['PositionReport']);
  });
});
