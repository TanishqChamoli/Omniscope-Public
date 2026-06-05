/**
 * Min-speed visibility filter shared by entity trails.
 *
 * The billboard layers (`FlightLayer`, `ShipLayer`, `PlaybackLayer`) hide any
 * vessel/aircraft whose speed is below the user's minimum-speed slider. The
 * trail layers (`FlightTrails`, `ShipTrails`, `PlaybackTrails`) must apply the
 * *identical* test so a filtered-out entity has neither a billboard nor a
 * trail — otherwise trails for hidden entities keep rendering.
 *
 * Canonical threshold units are **knots** (see `units.ts`). Ship speed (`sog`)
 * and the playback interpolated speeds (`gs`, `sog`) are already in knots; the
 * live aircraft store keeps raw `velocityMS` in metres/second, so
 * {@link velocityMsToKnots} converts it with the same factor `FlightLayer`
 * applies inline.
 */

/** 1 knot = 0.514444 m/s (international definition); matches FlightLayer's inline factor. */
export const MS_PER_KNOT = 0.514444;

/**
 * Convert a raw metres-per-second velocity to knots.
 *
 * `null`/`undefined` (unknown speed) maps to `0` kts so speed-unknown aircraft
 * are treated as stationary and hidden whenever the threshold is `> 0` — this
 * mirrors FlightLayer's "hide parked planes" intent.
 *
 * @param velocityMS Raw velocity in metres/second (e.g. `Aircraft.velocityMS`), or null.
 * @returns Ground speed in knots (0 when input is null/undefined).
 */
export function velocityMsToKnots(velocityMS: number | null | undefined): number {
  return velocityMS != null ? velocityMS / MS_PER_KNOT : 0;
}

/**
 * True when an entity moving at `speedKts` should remain visible under the
 * `minKts` threshold.
 *
 * `null`/`undefined` speed is treated as `0` kts. A threshold of `0` (the
 * default "show all") always returns `true`. The comparison is `>=` so an
 * entity travelling at exactly the threshold stays visible — matching the
 * `speed < min ⇒ hide` test used by the billboard layers.
 *
 * @param speedKts Current speed in knots (ship SOG, flight ground speed), or null.
 * @param minKts   Minimum-speed threshold in knots (0 = show all).
 */
export function passesMinSpeed(speedKts: number | null | undefined, minKts: number): boolean {
  return (speedKts ?? 0) >= minKts;
}
