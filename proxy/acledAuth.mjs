// proxy/acledAuth.mjs
// OAuth2 token manager for the ACLED conflict data API.
//
// ACLED uses the OAuth2 password-grant flow:
//   POST https://acleddata.com/oauth/token
//   grant_type=password, client_id=acled, username, password, scope=authenticated
//
// Returned tokens are cached in memory. A proactive refresh fires 5 minutes
// before expiry using the refresh_token grant. If that fails, the module falls
// back to the original password credentials.

import https from 'node:https';

const ACLED_TOKEN_URL = 'https://acleddata.com/oauth/token';

/** Milliseconds before token expiry to trigger a proactive refresh. */
const REFRESH_BUFFER_MS = 5 * 60 * 1000;

/** @type {{ accessToken: string|null, refreshToken: string|null, expiresAt: number }} */
let tokenCache = {
  accessToken: null,
  refreshToken: null,
  expiresAt: 0,
};

/**
 * POST a URL-encoded body to an HTTPS endpoint and return the parsed JSON.
 *
 * @param {string} url
 * @param {Record<string, string>} params - Form fields
 * @returns {Promise<object>}
 */
function httpsPost(url, params) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(params).toString();
    const parsed = new URL(url);

    const req = https.request(
      {
        hostname: parsed.hostname,
        path: parsed.pathname + parsed.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': Buffer.byteLength(body),
          'Accept': 'application/json',
        },
        timeout: 20_000,
        family: 4,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
          } catch (e) {
            reject(new Error(`ACLED token endpoint returned non-JSON: ${e.message}`));
          }
        });
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('ACLED token request timed out')));
    req.write(body);
    req.end();
  });
}

/**
 * Attempt to acquire a token using the password grant.
 *
 * @param {string} username
 * @param {string} password
 * @param {string} clientId
 * @returns {Promise<void>} Resolves on success; rejects with clear error on failure.
 */
async function acquireWithPassword(username, password, clientId) {
  console.info('[acled-auth] acquiring token via password grant');
  const { status, body } = await httpsPost(ACLED_TOKEN_URL, {
    grant_type: 'password',
    client_id: clientId,
    username,
    password,
    scope: 'authenticated',
  });

  if (status !== 200 || !body.access_token) {
    throw new Error(`ACLED password grant failed (HTTP ${status}): ${body.error ?? body.message ?? JSON.stringify(body)}`);
  }

  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 86400;
  tokenCache = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAt: Date.now() + expiresIn * 1000,
  };
  console.info(`[acled-auth] token acquired (expires in ${expiresIn}s)`);
}

/**
 * Attempt to refresh the token using the stored refresh_token.
 *
 * @param {string} clientId
 * @returns {Promise<boolean>} true on success, false if the refresh token was rejected.
 */
async function refreshWithRefreshToken(clientId) {
  if (!tokenCache.refreshToken) return false;
  console.info('[acled-auth] refreshing token via refresh_token grant');
  let status, body;
  try {
    ({ status, body } = await httpsPost(ACLED_TOKEN_URL, {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: tokenCache.refreshToken,
    }));
  } catch (err) {
    console.warn('[acled-auth] refresh_token request failed:', err.message);
    return false;
  }

  if (status !== 200 || !body.access_token) {
    console.warn(`[acled-auth] refresh_token grant rejected (HTTP ${status})`);
    return false;
  }

  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 86400;
  tokenCache = {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? tokenCache.refreshToken,
    expiresAt: Date.now() + expiresIn * 1000,
  };
  console.info(`[acled-auth] token refreshed (expires in ${expiresIn}s)`);
  return true;
}

/**
 * Return a valid ACLED Bearer access token, refreshing if necessary.
 *
 * Strategy:
 *  1. If a cached token exists and is more than REFRESH_BUFFER_MS from expiry → return it.
 *  2. If a refresh_token is available → try refresh grant.
 *  3. Fall back to password grant using ACLED_USERNAME / ACLED_PASSWORD env vars.
 *
 * @returns {Promise<string>} Bearer token string
 * @throws If credentials are missing or all grant attempts fail.
 */
export async function getAcledToken() {
  const username  = process.env.ACLED_USERNAME  ?? '';
  const password  = process.env.ACLED_PASSWORD  ?? '';
  const clientId  = process.env.ACLED_CLIENT_ID ?? 'acled';

  if (!username || !password) {
    throw new Error('ACLED credentials not configured: set ACLED_USERNAME and ACLED_PASSWORD in proxy/.env');
  }

  // Fast path: token is still valid with buffer time to spare
  if (tokenCache.accessToken && Date.now() < tokenCache.expiresAt - REFRESH_BUFFER_MS) {
    return tokenCache.accessToken;
  }

  // Attempt refresh_token grant first (preferred — doesn't consume password quota)
  if (tokenCache.refreshToken) {
    const ok = await refreshWithRefreshToken(clientId);
    if (ok) return tokenCache.accessToken;
  }

  // Fall back to full password grant
  await acquireWithPassword(username, password, clientId);
  return tokenCache.accessToken;
}
