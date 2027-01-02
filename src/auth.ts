import { CLIENT_HEADER, DEFAULT_API_BASE, LISTING_PARAM, SRC, USER_AGENT, noKeyError, type CredentialFailure, type Env } from './api.ts';
import { MCP_PATH } from './surface-runtime.ts';
import { APPS_SURFACE, PROGRAM_SURFACE } from './surface.ts';

/**
 * The MCP authorization spec on top of the key rungs. A request with no bearer, or with a
 * bearer that is neither an Arcmira key nor a live OAuth token, gets a 401 whose
 * WWW-Authenticate names this server's protected-resource document; the document names
 * api.arcmira.com as the authorization server. Hosts that speak the spec then register, send
 * the person to arcmira.com to sign in and allow, and come back with a token. Hosts that do
 * not speak it send an arc_sk_ account key, which never reaches the token check.
 */
export const PROTECTED_RESOURCE_PATH = '/.well-known/oauth-protected-resource';
export const AUTHORIZATION_SERVER_PATH = '/.well-known/oauth-authorization-server';
const ARCMIRA_KEY_PREFIX = 'arc_';
const SESSION_PATH = '/api/auth/mcp/get-session';
const ME_PATH = '/v1/me';
export class AuthUnavailable extends Error {
  readonly status: number;
  readonly retryAfter: string | null;
  constructor(status: number, retryAfter: string | null) {
    super('Authentication upstream is temporarily unavailable. Keep the current credential and retry.');
    this.status = status;
    this.retryAfter = retryAfter;
  }
}
const CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2_000;

function cachePut(map: Map<string, Live>, key: string, entry: Live, now: number): void {
  if (map.size >= MAX_CACHE_ENTRIES && !map.has(key)) {
    for (const [k, v] of map) {
      if (v.until <= now) map.delete(k);
    }
    if (map.size >= MAX_CACHE_ENTRIES) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }
  map.set(key, entry);
}

/**
 * The scopes each MCP path asks for at sign-in. Hosts request every scope a path lists, and the consent screen
 * shows each one. /mcp keeps the full scope list. /mcp/apps asks for the data and monitor scopes its typed tools
 * use, plus offline_access: the newest MCP spec leaves offline_access for clients to add themselves, but hosts
 * that request only what a resource lists would otherwise get no refresh token and sign in again every hour.
 */
const SERVER_SCOPES = ['openid', 'profile', 'email', 'offline_access', 'read', 'recommendations:read', 'monitors:write', 'trackers:write'];
const APPS_SCOPES = ['read', 'offline_access', 'recommendations:read', 'monitors:write', 'trackers:write'];

export function apiBase(env: Env): string {
  const raw = env.ARCMIRA_API_BASE ?? DEFAULT_API_BASE;
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/**
 * A URL of an MCP endpoint with the source tag the host's address carried. RFC 9728 has a client compare the
 * document's `resource` with the URL it called, so a host that connected to a tagged address reads the same address
 * back and names it at sign-in, where the API reads the tag. Both `/mcp` and `/mcp/apps` echo their tag.
 */
function tagged(url: string, listing: string | null): string {
  return listing !== null ? `${url}?${LISTING_PARAM}=${listing}` : url;
}

/** The protected-resource document for one MCP path; `resource` is that path's own URL, as RFC 9728 requires. */
export function protectedResourceMetadata(origin: string, env: Env, path: string = MCP_PATH, listing: string | null = null): Record<string, unknown> {
  return {
    resource: tagged(`${origin}${path}`, listing),
    authorization_servers: [apiBase(env)],
    bearer_methods_supported: ['header'],
    scopes_supported: path === MCP_PATH ? SERVER_SCOPES : APPS_SCOPES,
    resource_name: 'Arcmira MCP',
    resource_documentation: 'https://arcmira.com/docs/authentication#oauth-for-mcp-clients',
  };
}

export function isOAuthBearer(key: string | null): key is string {
  return key !== null && !key.startsWith(ARCMIRA_KEY_PREFIX);
}

/** The 401 that starts the OAuth dance. The body names the sign-up, for a host that cannot run it. */
export function challenge(origin: string, reason: CredentialFailure = 'no_credential', path: string = MCP_PATH, listing: string | null = null): Response {
  const error = (path === MCP_PATH ? PROGRAM_SURFACE : APPS_SURFACE).error(noKeyError(reason));
  return Response.json(
    {
      jsonrpc: '2.0',
      error: { code: -32000, message: error.message, data: error },
      id: null,
    },
    {
      status: 401,
      headers: {
        'WWW-Authenticate':
          path === MCP_PATH
            ? `Bearer resource_metadata="${tagged(`${origin}${PROTECTED_RESOURCE_PATH}`, listing)}"`
            : `Bearer resource_metadata="${tagged(`${origin}${PROTECTED_RESOURCE_PATH}${path}`, listing)}", scope="${APPS_SCOPES.join(' ')}"`,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Expose-Headers': 'WWW-Authenticate',
      },
    },
  );
}

/** Some hosts probe the MCP origin for the authorization-server document; hand them the real one. */
export async function authorizationServerMetadata(env: Env): Promise<Response> {
  const upstream = await fetch(`${apiBase(env)}${AUTHORIZATION_SERVER_PATH}`, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
    headers: { accept: 'application/json', 'user-agent': USER_AGENT },
    cf: { cacheTtl: 300, cacheEverything: true },
  } as RequestInit).catch(() => null);
  if (upstream === null) {
    return Response.json(
      { error: { code: 'upstream_unavailable', message: 'Authorization server metadata is temporarily unavailable. Retry in a few seconds.' } },
      { status: 503, headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } },
    );
  }
  if (upstream.status >= 300 && upstream.status < 400) {
    await upstream.body?.cancel().catch(() => undefined);
    return Response.json(
      { error: { code: 'redirect_refused', message: 'Authorization server metadata redirected unexpectedly.' } },
      { status: 502, headers: { 'cache-control': 'no-store', 'access-control-allow-origin': '*' } },
    );
  }
  const headers: Record<string, string> = {
    'content-type': upstream.ok ? 'application/json' : (upstream.headers.get('content-type') ?? 'application/json'),
    'cache-control': upstream.ok ? 'public, max-age=300' : 'no-store',
    'access-control-allow-origin': '*',
  };
  const retryAfter = upstream.headers.get('retry-after');
  if (retryAfter) {
    headers['retry-after'] = retryAfter;
    headers['access-control-expose-headers'] = 'Retry-After';
  }
  return new Response(upstream.body, {
    status: upstream.status,
    headers,
  });
}

/**
 * Whose credential a request carries, as the check that admitted it answered: the account for an account key, the
 * person and the registered OAuth client for a sign-in. For the host-load log lines only; nothing is decided on it.
 */
export interface Owner {
  account_id: string | null;
  user_id: string | null;
  oauth_client_id: string | null;
}

interface Live {
  until: number;
  owner: Owner;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value.slice(0, 120) : null);

/**
 * Live tokens by value, until the earlier of their own expiry and five minutes, per isolate. A
 * token the backend does not know is not cached, so a fresh one is accepted on its first use.
 */
const live = new Map<string, Live>();

interface SessionRow {
  accessTokenExpiresAt?: string | number;
  userId?: unknown;
  clientId?: unknown;
}

interface InflightCheck {
  count: number;
  rev: number;
}

const inflightTokens = new Map<string, InflightCheck>();
const inflightKeys = new Map<string, InflightCheck>();

function beginCheck(inflight: Map<string, InflightCheck>, key: string): { state: InflightCheck; startRev: number } {
  let state = inflight.get(key);
  if (state === undefined) {
    state = { count: 0, rev: 0 };
    inflight.set(key, state);
  }
  state.count += 1;
  return { state, startRev: state.rev };
}

function endCheck(inflight: Map<string, InflightCheck>, key: string, state: InflightCheck): void {
  state.count -= 1;
  if (state.count === 0) inflight.delete(key);
}

function invalidate(cache: Map<string, Live>, state: InflightCheck, key: string): void {
  cache.delete(key);
  state.rev += 1;
}

/** Clears in-memory credential verification caches (used to isolate simulation trials). */
export function resetCredentialCache(): void {
  live.clear();
  liveKeys.clear();
  inflightTokens.clear();
  inflightKeys.clear();
}

export async function tokenIsLive(token: string, env: Env, now = Date.now()): Promise<boolean> {
  const cached = live.get(token);
  if (cached !== undefined && cached.until > now) return true;
  live.delete(token);
  const { state, startRev } = beginCheck(inflightTokens, token);
  try {
    const response = await fetch(`${apiBase(env)}${SESSION_PATH}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'user-agent': USER_AGENT,
      },
    }).catch(() => {
      throw new AuthUnavailable(503, null);
    });
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      invalidate(live, state, token);
      return false;
    }
    if (!response.ok) {
      const retryAfter = response.headers.get('retry-after');
      await response.body?.cancel().catch(() => undefined);
      throw new AuthUnavailable(response.status === 429 ? 429 : 503, retryAfter);
    }
    const row = (await response.json().catch(() => {
      throw new AuthUnavailable(503, response.headers.get('retry-after'));
    })) as SessionRow | null;
    if (row === null) {
      invalidate(live, state, token);
      return false;
    }
    if (typeof row !== 'object' || Array.isArray(row)) throw new AuthUnavailable(503, response.headers.get('retry-after'));
    const expiry = row.accessTokenExpiresAt === undefined ? Number.NaN : new Date(row.accessTokenExpiresAt).getTime();
    const until = Math.min(now + CACHE_TTL_MS, Number.isFinite(expiry) ? expiry : now + CACHE_TTL_MS);
    if (until <= now) {
      invalidate(live, state, token);
      return false;
    }
    if (state.rev === startRev) {
      cachePut(live, token, { until, owner: { account_id: null, user_id: text(row.userId), oauth_client_id: text(row.clientId) } }, now);
    }
    return true;
  } finally {
    endCheck(inflightTokens, token, state);
  }
}

/**
 * Live account keys by value, for five minutes per isolate. Only a 401 from /v1/me is a verdict
 * against the key: a 402 over quota, a 403 at a plan gate, a 429, a 5xx, or a fetch that never
 * lands all mean a real key the API will not serve right now, and answering those with the 401
 * that starts the OAuth dance teaches a host to re-authenticate in a loop that cannot succeed.
 */
const liveKeys = new Map<string, Live>();

/**
 * Null for a key v1 serves, otherwise why it refused: v1's own `error.reason` when the 401 carries
 * one, `invalid` when it does not. A network failure or a non-401 error is not a verdict on the
 * key and passes it through to the first tool call. `client` names the host to the API as
 * x-arcmira-client, so the API can attribute the check like any call.
 */
export async function keyFailure(key: string, env: Env, client: string | null = null, now = Date.now()): Promise<CredentialFailure | null> {
  const cached = liveKeys.get(key);
  if (cached !== undefined && cached.until > now) return null;
  liveKeys.delete(key);
  const { state, startRev } = beginCheck(inflightKeys, key);
  try {
    const response = await fetch(`${apiBase(env)}${ME_PATH}`, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: {
        authorization: `Bearer ${key}`,
        accept: 'application/json',
        'user-agent': USER_AGENT,
        ...(client ? { [CLIENT_HEADER]: client.slice(0, 120) } : {}),
      },
    }).catch(() => {
      throw new AuthUnavailable(503, null);
    });
    if (response.status === 401) {
      const body = (await response.json().catch(() => null)) as {
        error?: { reason?: string };
      } | null;
      invalidate(liveKeys, state, key);
      return body?.error?.reason === 'revoked' ? 'revoked' : 'invalid';
    }
    if (response.status === 429 || response.status >= 500 || (response.status >= 300 && response.status < 400)) {
      const retryAfter = response.headers.get('retry-after');
      await response.body?.cancel().catch(() => undefined);
      throw new AuthUnavailable(response.status === 429 ? 429 : 503, retryAfter);
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const me = (await response.json().catch(() => {
      throw new AuthUnavailable(503, response.headers.get('retry-after'));
    })) as { account?: { id?: unknown } } | null;
    if (me === null || typeof me !== 'object' || Array.isArray(me)) {
      throw new AuthUnavailable(503, response.headers.get('retry-after'));
    }
    if (state.rev === startRev) {
      cachePut(liveKeys, key, { until: now + CACHE_TTL_MS, owner: { account_id: text(me.account?.id), user_id: null, oauth_client_id: null } }, now);
    }
    return null;
  } finally {
    endCheck(inflightKeys, key, state);
  }
}

/** Validates either an OAuth bearer or an Arcmira account key in one lookup, returning both verdict and cached owner. */
export async function checkCredential(
  key: string,
  env: Env,
  client: string | null = null,
  now = Date.now(),
): Promise<{ failure: CredentialFailure | null; owner: Owner | null }> {
  const oauth = isOAuthBearer(key);
  const map = oauth ? live : liveKeys;
  const cached = map.get(key);
  if (cached !== undefined && cached.until > now) return { failure: null, owner: cached.owner };
  const failure = oauth ? ((await tokenIsLive(key, env, now)) ? null : 'invalid') : await keyFailure(key, env, client, now);
  if (failure !== null) return { failure, owner: null };
  return { failure: null, owner: map.get(key)?.owner ?? null };
}

/** The owner of a credential the last check admitted, while that check is still cached. Null for any other. */
export function ownerOf(key: string, now = Date.now()): Owner | null {
  const cached = (isOAuthBearer(key) ? live : liveKeys).get(key);
  return cached !== undefined && cached.until > now ? cached.owner : null;
}

/** The src every unlock link carries is the same one v1 sees, so the funnel joins. */
export const OAUTH_SRC = SRC;
