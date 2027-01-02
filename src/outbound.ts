import { CALL_HEADER, CLIENT_HEADER, DEFAULT_API_BASE, LISTING_HEADER, READ_ONLY_HEADER, SRC, TOOL_HEADER, USER_AGENT, type Env } from './api.ts';
import { readBodyBounded } from './body-limit.ts';
import { outboundAllowed, type Access } from './sandbox.ts';

export interface OutboundProps {
  key: string;
  client: string | null;
  /** The source tag on the address the host connected to, sent upstream beside the host. Absent or null means none. */
  listing?: string | null;
  /** The tool call this program runs for; sent upstream so the API's request events join its span. */
  call?: { id: string; tool: string };
  /** Which allowlist applies. Absent means read. */
  access?: Access;
}

/** The largest request body a sandbox program may send upstream. Monitor bodies are a few hundred bytes. */
const OUTBOUND_BODY_CAP = 16_384;

const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

/** What an arcmira_execute_read program reads, as write_tool_required, when the API refuses its marked request for an on-demand Arcmira transcript or translation. */
export const WRITE_TOOL_REQUIRED =
  'This read would start an Arcmira transcript or translation, and arcmira_execute_read only reads, so nothing was charged. Run it in arcmira_execute_write. It uses credits from your plan, then your on-demand budget.';
/** The API's read_only_request messages for starting an Arcmira transcript or translation (canonical and legacy rollout wording), exactly. Any other message is another refusal. */
const TRANSCRIPT_REFUSALS: ReadonlySet<unknown> = new Set([
  'This request is marked read-only and would have started an Arcmira transcript or translation, so nothing was charged.',
  'This request is marked read-only and would have started a Premium transcript or translation, so nothing was charged.',
]);

function refused(base: URL, access: Access, method: string, path: string, message?: string): Response {
  const writable = access === 'read' && outboundAllowed('write', method, path);
  return Response.json(
    {
      error: {
        type: 'invalid_request_error',
        code: 'outbound_refused',
        message:
          message ??
          (writable
            ? `${method} ${path} changes the account; run it in arcmira_execute_write.`
            : access === 'write'
              ? `The sandbox reaches only GET ${base.origin}/v1/*, POST or PATCH under /v1/monitors, and PATCH under /v1/trackers. Use the arcmira client methods; there is no other network.`
              : `The sandbox reaches only GET ${base.origin}/v1/*. Use the arcmira client methods; there is no other network.`),
        doc_url: 'https://arcmira.com/docs/mcp-server',
        request_id: `mcp_${crypto.randomUUID()}`,
      },
    },
    { status: 403 },
  );
}

/**
 * The API's Arcmira transcript read_only_request refusal as write_tool_required in WRITE_TOOL_REQUIRED's words, for a client method and a
 * raw fetch() alike. Any other answer, another read_only_request included, reaches the program as the API sent it.
 */
async function asWriteToolRequired(response: Response): Promise<Response> {
  if (response.status !== 403) return response;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: Record<string, unknown> } | null;
  if (body?.error?.code !== 'read_only_request' || !TRANSCRIPT_REFUSALS.has(body.error.message)) return response;
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  return Response.json({ error: { ...body.error, code: 'write_tool_required', message: WRITE_TOOL_REQUIRED } }, { status: response.status, headers });
}

const DEFAULT_BASE_URL = new URL(DEFAULT_API_BASE);
let lastCustomBaseStr = '';
let lastCustomBaseUrl: URL | null = null;

function baseUrlOf(env: Env): URL {
  const raw = env.ARCMIRA_API_BASE;
  if (!raw || raw === DEFAULT_API_BASE) return DEFAULT_BASE_URL;
  if (raw === lastCustomBaseStr && lastCustomBaseUrl !== null) return lastCustomBaseUrl;
  const parsed = new URL(raw);
  lastCustomBaseStr = raw;
  lastCustomBaseUrl = parsed;
  return parsed;
}

/**
 * One sandbox request, as ApiOutbound in src/index.ts serves it. A request outside the access allowlist is
 * refused. Any other goes to the Arcmira API through `upstream` with the caller's credential, which the
 * program never sees. Every request outside arcmira_execute_write carries the read-only mark.
 */
export async function forward(request: Request, env: Env, props: OutboundProps, upstream: (url: URL, init: RequestInit) => Promise<Response>): Promise<Response> {
  const base = baseUrlOf(env);
  const url = new URL(request.url);
  const access: Access = props.access === 'write' ? 'write' : 'read';
  const method = request.method.toUpperCase();
  if (url.origin !== base.origin || !outboundAllowed(access, method, url.pathname)) return refused(base, access, method, url.pathname);
  let body: string | undefined;
  if (method !== 'GET') {
    const read = await readBodyBounded(request, OUTBOUND_BODY_CAP);
    if (read.over) return refused(base, access, method, url.pathname, `The request body is over ${OUTBOUND_BODY_CAP} bytes.`);
    body = read.text;
  }
  url.searchParams.set('src', SRC);
  const headers = new Headers({ authorization: `Bearer ${props.key}`, accept: 'application/json', 'user-agent': USER_AGENT });
  if (body !== undefined) headers.set('content-type', 'application/json');
  const idempotencyKey = request.headers.get('idempotency-key');
  if (body !== undefined && idempotencyKey !== null && IDEMPOTENCY_KEY.test(idempotencyKey)) headers.set('idempotency-key', idempotencyKey);
  if (props.client) headers.set(CLIENT_HEADER, props.client);
  if (props.listing) headers.set(LISTING_HEADER, props.listing);
  if (props.call) {
    headers.set(CALL_HEADER, props.call.id);
    headers.set(TOOL_HEADER, props.call.tool);
  }
  if (access !== 'write') headers.set(READ_ONLY_HEADER, '1');
  const response = await upstream(url, {
    method,
    headers,
    body,
    redirect: 'manual',
  });
  if (response.status >= 300 && response.status < 400)
    return Response.json(
      {
        error: {
          code: 'redirect_refused',
          message: 'Authenticated redirect refused; no bearer reached the target.',
        },
      },
      { status: 502 },
    );
  return access === 'write' ? response : asWriteToolRequired(response);
}
