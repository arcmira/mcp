import pkg from '../package.json' with { type: 'json' };

/** The one src this server mints. Every unlock link v1 returns to us carries it. */
export const SRC = 'mcp-tool';
export const DEFAULT_API_BASE = 'https://api.arcmira.com';
export const USER_AGENT = `arcmira-mcp/${pkg.version} (+https://github.com/arcmira/mcp)`;

export interface Env {
  ARCMIRA_API_BASE?: string;
  /** The running Worker version (wrangler version_metadata). Absent under local dev. */
  CF_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
}

/** The host on the other end of the MCP connection, as its initialize handshake named it. */
export interface ClientInfo {
  name: string;
  version?: string;
}

/** The header v1 reads the host from. Attribution only. */
export const CLIENT_HEADER = 'x-arcmira-client';
/** Sent on every upstream v1 request a tool call makes, so the API's request events join the call's span. */
export const CALL_HEADER = 'x-arcmira-mcp-call';
export const TOOL_HEADER = 'x-arcmira-mcp-tool';
/**
 * Sent as `1` on every upstream request a call of a tool annotated read-only makes, its record included. The API then
 * refuses, with read_only_request, anything that would use credits beyond the read itself or record a new job.
 */
export const READ_ONLY_HEADER = 'x-arcmira-read-only';
/** The header v1 reads a listing's source tag from, beside the host. Attribution only. */
export const LISTING_HEADER = 'x-arcmira-listing';
/** The query parameter a listing's copy of the server address carries: https://mcp.arcmira.com/mcp?listing=<tag>. */
export const LISTING_PARAM = 'listing';
const LISTING_TAG = /^[a-z0-9][a-z0-9-]{0,39}$/;

/**
 * The source tag on the address a host connected to, or null when the address has none, has several, or the value is
 * not shaped like a tag. The API decides which tags it knows; this only keeps free text out of a header and a URL.
 */
export function listingOf(url: URL): string | null {
  if (!url.search || !url.search.includes('listing=')) return null;
  const values = url.searchParams.getAll(LISTING_PARAM);
  return values.length === 1 && LISTING_TAG.test(values[0]!) ? values[0]! : null;
}

/** The header v1 answers with: the deploy id of the API build that served the call. */
export const BUILD_HEADER = 'x-arcmira-build';

/** The v1 error envelope body. Forwarded untouched; the facade never edits a gate. */
/** Why a 401 happened, the same three values v1 puts on `error.reason`. */
export type CredentialFailure = 'no_credential' | 'invalid' | 'revoked';

export interface ApiErrorBody {
  type: string;
  code: string;
  reason?: CredentialFailure;
  message: string;
  param?: string;
  gate?: string;
  unlock?: {
    tier: string;
    url: string;
    offer: null;
    action?: { kind: string; method: string; url: string };
  };
  retry_after_seconds?: number;
  retry_after?: string;
  retryable?: boolean;
  doc_url: string;
  request_id: string;
}

export type ApiResult<T = Record<string, unknown>> =
  | { ok: true; status: number; body: T }
  | {
      ok: false;
      status: number;
      error: ApiErrorBody;
      body?: Record<string, unknown>;
    };

export type Query = Record<string, string | number | string[] | undefined | null>;

/** The per-key throttle as v1 reports it on every response: RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset. */
export interface RateLimit {
  limit: number;
  remaining: number;
  /** Unix seconds when the fixed window rolls over. */
  reset: number;
}

/**
 * The one tool call a client sends for. Every request carries x-arcmira-mcp-call, x-arcmira-mcp-tool and the host as
 * x-arcmira-client, and the read-only mark when the tool is annotated read-only. A client made with a listing sends it
 * as x-arcmira-listing too.
 */
export interface ApiCall {
  id: string;
  tool: string;
  client: string | null;
  readOnly: boolean;
}

export interface ApiClient {
  /** One JSON POST the server itself makes, with an Idempotency-Key when given. */
  post<T = Record<string, unknown>>(path: string, body: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<ApiResult<T>>;
  /** One JSON PATCH the server itself makes, with an Idempotency-Key when given. */
  patch<T = Record<string, unknown>>(path: string, body: Record<string, unknown>, options?: { idempotencyKey?: string }): Promise<ApiResult<T>>;
  get<T = Record<string, unknown>>(path: string, query?: Query): Promise<ApiResult<T>>;
  /** `METHOD /v1/path` for each upstream request this client made, in order. */
  routes(): string[];
  /** The deploy id of the API build behind the latest answer, or null before any answer. */
  upstreamBuild(): string | null;
  /** The throttle headers on the latest upstream answer, or null before any call or when the answer carried none. */
  rateLimit(): RateLimit | null;
}

function readNumericHeader(headers: Headers, name: string): number | null {
  const value = headers.get(name);
  if (value === null || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Reads the three RateLimit headers, or null unless all three are numbers. */
export function rateLimitOf(headers: Headers): RateLimit | null {
  const limit = readNumericHeader(headers, 'ratelimit-limit');
  if (limit === null) return null;
  const remaining = readNumericHeader(headers, 'ratelimit-remaining');
  if (remaining === null) return null;
  const reset = readNumericHeader(headers, 'ratelimit-reset');
  return reset === null ? null : { limit, remaining, reset };
}

const CREDENTIAL_MESSAGES: Record<CredentialFailure, string> = {
  no_credential:
    'No credential was sent. Sign in through the host, or send Authorization: Bearer with an account key. If you don\'t have an Arcmira account yet, POST unlock.action.url with an email to create one.',
  invalid:
    'The key sent is not a live account key. Send a valid key with Authorization: Bearer, or POST unlock.action.url with an email to create an account.',
  revoked:
    'The key sent has been revoked. Create a new key at https://arcmira.com/dashboard/api and send it with Authorization: Bearer.',
};

/**
 * The only body this server authors. Without a live credential there is no v1 call to forward,
 * and the fix is a call the agent can make itself, so the body carries it. `reason` says whether
 * nothing was sent or a key was refused, the split v1 makes, so a host with a stale key mints a
 * new one instead of re-reading its config.
 */
export function noKeyError(reason: CredentialFailure = 'no_credential'): ApiErrorBody {
  return {
    type: 'authentication_error',
    code: 'invalid_api_key',
    reason,
    message: CREDENTIAL_MESSAGES[reason],
    gate: 'key',
    unlock: {
      tier: 'free',
      url: `https://arcmira.com/docs/authentication?src=${SRC}#sign-up-from-the-api`,
      offer: null,
      action: {
        kind: 'send_signup_code',
        method: 'POST',
        url: `${DEFAULT_API_BASE}/v1/signups?src=${SRC}`,
      },
    },
    doc_url: 'https://arcmira.com/docs/errors#invalid_api_key',
    request_id: `mcp_${crypto.randomUUID()}`,
  };
}

/** The bearer a client sent, from either header form v1 accepts. Null when there is none. */
export function apiKeyOf(request: Request): string | null {
  const bearer = request.headers.get('authorization');
  if (bearer && /^bearer\s+\S+$/i.test(bearer)) return bearer.replace(/^bearer\s+/i, '').trim();
  const header = request.headers.get('x-api-key');
  return header && header.trim() ? header.trim() : null;
}

function isErrorBody(value: unknown): value is { error: ApiErrorBody } {
  if (typeof value !== 'object' || value === null) return false;
  const error = (value as { error?: unknown }).error;
  return typeof error === 'object' && error !== null && typeof (error as ApiErrorBody).code === 'string';
}

/** A few older v1 routes still answer { error: "message" }. The message is kept; the envelope is ours. */
function legacyErrorMessage(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const error = (value as { error?: unknown }).error;
  return typeof error === 'string' && error.length > 0 ? error : null;
}

/**
 * Every credential goes upstream as Authorization: Bearer. v1 reads an arc_sk_ account key from
 * either header, but an OAuth access token only from Authorization, so the bearer form is the one
 * that admits both. Each tool call gets its own client, so another call in the same HTTP request cannot change
 * what this one sends.
 */
export function createApiClient(env: Env, apiKey: string, call: ApiCall | null = null, listing: string | null = null): ApiClient {
  const rawBase = env.ARCMIRA_API_BASE ?? DEFAULT_API_BASE;
  const base = rawBase.endsWith('/') ? rawBase.slice(0, -1) : rawBase;
  let latest: RateLimit | null = null;
  let build: string | null = null;
  const routes: string[] = [];
  const baseHeaders: Record<string, string> = {
    authorization: `Bearer ${apiKey}`,
    accept: 'application/json',
    'user-agent': USER_AGENT,
    ...(call?.client ? { [CLIENT_HEADER]: call.client.slice(0, 120) } : {}),
    ...(call ? { [CALL_HEADER]: call.id, [TOOL_HEADER]: call.tool } : {}),
    ...(call?.readOnly ? { [READ_ONLY_HEADER]: '1' } : {}),
    ...(listing ? { [LISTING_HEADER]: listing } : {}),
  };
  return {
    rateLimit: () => latest,
    upstreamBuild: () => build,
    routes: () => [...routes],
    get: (path, query = {}) => request(path, query),
    post: (path, body, options = {}) => request(path, {}, { method: 'POST', body, idempotency_key: options.idempotencyKey }),
    patch: (path, body, options = {}) => request(path, {}, { method: 'PATCH', body, idempotency_key: options.idempotencyKey }),
  };
  async function request<T = Record<string, unknown>>(
    path: string,
    query: Query = {},
    send?: { method: 'POST' | 'PATCH'; body: Record<string, unknown>; idempotency_key?: string },
  ): Promise<ApiResult<T>> {
    const url = new URL(base + path);
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) {
        if (value.length > 0) url.searchParams.set(key, value.join(','));
        continue;
      }
      url.searchParams.set(key, String(value));
    }
    url.searchParams.set('src', SRC);
    routes.push(`${send ? send.method : 'GET'} ${url.pathname}`);
    const response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
      method: send ? send.method : 'GET',
      ...(send ? { body: JSON.stringify(send.body) } : {}),
      headers: send
        ? {
            ...baseHeaders,
            'content-type': 'application/json',
            ...(send.idempotency_key ? { 'idempotency-key': send.idempotency_key } : {}),
          }
        : baseHeaders,
    }).catch(() =>
      Response.json(
        {
          error: {
            type: 'server_error',
            code: 'upstream_unavailable',
            message: 'The API request did not complete. Keep the current credential and retry.',
            doc_url: 'https://arcmira.com/docs/errors',
            request_id: `mcp_${crypto.randomUUID()}`,
          },
        },
        { status: 503 },
      ),
    );
    if (response.status >= 300 && response.status < 400)
      return {
        ok: false,
        status: 502,
        error: {
          type: 'server_error',
          code: 'redirect_refused',
          message: 'The authenticated API request redirected. No credentials were sent to the redirect target.',
          doc_url: 'https://arcmira.com/docs/errors',
          request_id: `mcp_${crypto.randomUUID()}`,
        },
      };
    latest = rateLimitOf(response.headers) ?? latest;
    build = response.headers.get(BUILD_HEADER) ?? build;
    const body: unknown = await response.json().catch(() => null);
    if (response.ok && body !== null && typeof body === 'object') {
      return { ok: true, status: response.status, body: body as never };
    }
    const retryAfter = response.headers.get('retry-after');
    if (isErrorBody(body))
      return {
        ok: false,
        status: response.status,
        error: { ...body.error, ...(retryAfter !== null ? { retry_after: retryAfter } : {}) },
        body: { ...body },
      };
    const legacy = legacyErrorMessage(body);
    if (legacy !== null) {
      return {
        ok: false,
        status: response.status,
        error: {
          type:
            response.status === 404 ? 'not_found' : response.status < 500 ? 'invalid_request_error' : 'server_error',
          code: response.status === 404 ? 'not_found' : 'upstream_error',
          message: legacy,
          doc_url: 'https://arcmira.com/docs/errors#not_found',
          request_id: response.headers.get('x-request-id') ?? `mcp_${crypto.randomUUID()}`,
        },
      };
    }
    return {
      ok: false,
      status: response.status,
      error: {
        type: 'server_error',
        code: 'upstream_unreadable',
        message: `The Arcmira API answered ${response.status} without an error body. Retry in a few seconds.`,
        doc_url: 'https://arcmira.com/docs/errors#server_error',
        request_id: response.headers.get('x-request-id') ?? `mcp_${crypto.randomUUID()}`,
      },
    };
  }
}
