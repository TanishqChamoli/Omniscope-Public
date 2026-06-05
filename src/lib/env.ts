/**
 * Environment variable helpers.
 *
 * Vite injects `import.meta.env.*` values at build time (and dev-server start
 * time). These helpers normalize raw env values so that common user mistakes —
 * trailing whitespace or surrounding quotes — don't cause a key to be treated
 * as missing.
 *
 * IMPORTANT: After adding or changing a key in `.env.local`, the Vite dev
 * server must be restarted (Ctrl+C, then `npm run dev`). For Docker/EC2
 * deployments the image must be rebuilt (`docker compose up -d --build`)
 * because Vite bakes env vars into the bundle at build time.
 */

/**
 * Read an env var and strip surrounding quotes + whitespace.
 *
 * @param value - Raw `import.meta.env.*` value (may be undefined)
 * @returns Cleaned string, or empty string if unset/blank
 *
 * @example
 * cleanEnv('  "abc123" ') // => 'abc123'
 * cleanEnv(undefined)     // => ''
 */
export function cleanEnv(value: string | undefined): string {
  return (value ?? '').trim().replace(/^["']|["']$/g, '').trim();
}

/**
 * Whether an env var is present after cleaning (non-empty).
 *
 * @param value - Raw `import.meta.env.*` value (may be undefined)
 * @returns `true` if a non-blank value remains after trimming/quote-stripping
 */
export function hasEnv(value: string | undefined): boolean {
  return cleanEnv(value).length > 0;
}
