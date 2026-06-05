/**
 * Shared tuning constants for viewport-bounded loading + rendering.
 *
 * These govern how much of the world Omniscope fetches and draws for the
 * high-count live layers (flights, ships). Satellites are exempt — they are a
 * static, bounded set and are never viewport-culled.
 */

/**
 * Fractional margin added around the visible rectangle when deriving the
 * **fetch** bounds. A value of 0.2 grows the box by 20% on each side so
 * entities just off-screen are preloaded and panning does not cause visible
 * pop-in. The unexpanded rectangle is still used for the render cull.
 */
export const VIEWPORT_MARGIN_FRAC = 0.2;

/**
 * Maximum radius (nautical miles) used for the flights point query. The radius
 * is derived from the visible rectangle but capped here so a moderately
 * zoomed-out view does not request a near-global set. Beyond
 * {@link WHOLE_GLOBE_RADIUS_NM} the fetch falls back to a single global call.
 */
export const MAX_VIEWPORT_RADIUS_NM = 2500;

/**
 * When the radius needed to cover the viewport exceeds this threshold the view
 * is treated as "whole globe": flights fall back to a global fetch and ships
 * drop the bbox filter, rendering the full in-view set (no count cap).
 */
export const WHOLE_GLOBE_RADIUS_NM = 2200;

/**
 * Longitudinal span (degrees) at or above which the view is treated as covering
 * the whole globe, regardless of the derived radius. Guards the case where the
 * camera sees almost all longitudes (e.g. a polar or fully zoomed-out view).
 */
export const WHOLE_GLOBE_LON_SPAN_DEG = 270;

/**
 * Debounce (ms) applied to camera-driven refetches. A burst of `moveEnd`
 * events (inertia, successive drags) collapses into a single refetch this long
 * after the camera finally settles, so panning/zooming never spams the APIs.
 */
export const VIEWPORT_REFETCH_DEBOUNCE_MS = 400;

/**
 * Server-side `limit` sent on bbox-scoped `/api/ships/global` requests. Set
 * high enough that it never truncates the vessels actually inside a viewport
 * (even very dense coastal regions hold only a few thousand), so the in-view
 * geographic bbox — not an arbitrary count — is the sole limiter on what the
 * ship layer draws. Not sent for whole-globe requests, so the true global
 * total is still reported for the stats strip.
 */
export const SHIP_FETCH_LIMIT = 50_000;
