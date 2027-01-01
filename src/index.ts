import { WorkerEntrypoint } from 'cloudflare:workers';
import pkg from '../package.json' with { type: 'json' };
import { CLIENT_HEADER, DEFAULT_API_BASE, apiKeyOf, createApiClient, listingOf, type Env as ApiEnv } from './api.ts';
import {
  AuthUnavailable,
  AUTHORIZATION_SERVER_PATH,
  PROTECTED_RESOURCE_PATH,
  authorizationServerMetadata,
  challenge,
  checkCredential,
  protectedResourceMetadata,
} from './auth.ts';
import { declaresTooLarge, readBodyBounded, tooLarge } from './body-limit.ts';
import { ICON_PATH, SERVER_CARD_PATHS, serverCardResponse } from './card.ts';
import { handleMcpHttp, preflightResponse, validateOriginAndHost } from './fast-mcp.ts';
import { hostLoadLines } from './host-load.ts';
import { servesSkillRequest } from './mcp-skills-data.ts';
import { OPENAI_APPS_CHALLENGE, OPENAI_APPS_CHALLENGE_PATH } from './openai-challenge.ts';
import { APPS_PATH, FILE_SKILLS_HEADER, MCP_PATH, SURFACES, type CallTag, type Caller } from './surface-runtime.ts';
import { forward, type OutboundProps } from './outbound.ts';
import type { Access, SandboxHost } from './sandbox.ts';
import { agentToken, toolCallRecorder } from './telemetry.ts';
import { TOOL_NAMES } from './tools.ts';

// Every named export of the entry module is an entrypoint to workerd: keep it to the default handler and ApiOutbound.

export interface Env extends ApiEnv {
  /** The Worker Loader the execute sandbox runs in. Absent when the binding is not configured. */
  LOADER?: WorkerLoader;
}

const BROWSER_ORIGINS = ['claude.ai', 'chatgpt.com', 'localhost', '127.0.0.1'];

const DISCOVERY_PREFLIGHT_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'Content-Type, Accept, MCP-Protocol-Version',
  'access-control-max-age': '86400',
} as const;

function discoveryPreflight(): Response {
  return new Response(null, { status: 204, headers: DISCOVERY_PREFLIGHT_HEADERS });
}

/**
 * The only network a sandbox program has. Every fetch() inside the isolate lands here; anything
 * not under the Arcmira API is refused, and an API call goes upstream with this caller's
 * credential, which the program never sees.
 */
export class ApiOutbound extends WorkerEntrypoint<Env, OutboundProps> {
  async fetch(request: Request): Promise<Response> {
    return forward(request, this.env, this.ctx.props, (url, init) => fetch(url, init));
  }
}

function landing(): Response {
  return Response.json({
    name: 'Arcmira MCP',
    version: pkg.version,
    mcp: `https://mcp.arcmira.com${MCP_PATH}`,
    transport: 'streamable-http',
    tools: TOOL_NAMES,
    auth: 'OAuth through the host (sign in at arcmira.com), or Authorization: Bearer <arc_sk_ account key>',
    oauth: `https://mcp.arcmira.com${PROTECTED_RESOURCE_PATH}`,
    sign_up:
      'POST https://api.arcmira.com/v1/signups?src=mcp-tool with {"email"}, then /v1/signups/verify with the code',
    server_card: `https://mcp.arcmira.com${[...SERVER_CARD_PATHS][0]}`,
    icon: `https://mcp.arcmira.com${ICON_PATH}`,
    docs: 'https://arcmira.com/docs/mcp-server',
    plugin: 'https://github.com/arcmira/mcp/tree/master/plugins/arcmira',
    source: 'https://github.com/arcmira/mcp',
  });
}

/** One sandbox per tool call, so the outbound tags each upstream request with that call. */
function sandboxFor(env: Env, ctx: ExecutionContext, key: string, inboundClient: string | null, listing: string | null): ((call: CallTag, access: Access) => SandboxHost) | null {
  const loader = env.LOADER;
  if (!loader) return null;
  const { exports } = ctx as unknown as {
    exports: { ApiOutbound: (options: { props: OutboundProps }) => Fetcher };
  };
  return (call, access) => ({
    loader,
    outbound: exports.ApiOutbound({ props: { key, client: call.client ?? inboundClient, listing, call: { id: call.id, tool: call.tool }, access } }),
    apiBase: env.ARCMIRA_API_BASE ?? DEFAULT_API_BASE,
    access,
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const surface = SURFACES.get(url.pathname);
    if (surface !== undefined) {
      // Browsers ask permission to send Authorization before they send the credential.
      if (request.method === 'OPTIONS' && request.headers.get('origin') && request.headers.get('access-control-request-method')) {
        return validateOriginAndHost(request, url, BROWSER_ORIGINS) ?? preflightResponse();
      }
      const key = apiKeyOf(request);
      // The source tag on a listing's copy of the address. It rides to the API on every call and back to the host in the sign-in challenge.
      const listing = listingOf(url);
      if (key === null) return challenge(url.origin, 'no_credential', surface.path, listing);
      // The host as the API hears it: the x-arcmira-client header, else the first token of its user agent. A
      // tool call names it from the handshake's clientInfo when this request carried the handshake.
      const client = request.headers.get(CLIENT_HEADER) ?? agentToken(request.headers.get('user-agent'));
      let auth;
      try {
        auth = await checkCredential(key, env, client);
      } catch (error) {
        if (!(error instanceof AuthUnavailable)) throw error;
        return Response.json(
          {
            jsonrpc: '2.0',
            id: null,
            error: {
              code: -32000,
              message: error.message,
              data: {
                code: error.status === 429 ? 'rate_limited' : 'auth_upstream_unavailable',
              },
            },
          },
          {
            status: error.status,
            headers: {
              'access-control-allow-origin': '*',
              ...(error.retryAfter ? { 'retry-after': error.retryAfter, 'access-control-expose-headers': 'Retry-After' } : {}),
            },
          },
        );
      }
      if (auth.failure !== null) return challenge(url.origin, auth.failure, surface.path, listing);
      // A POST that states a length over the limit is refused before any of its body is read.
      if (request.method === 'POST' && declaresTooLarge(request)) return tooLarge();
      // Host and Origin checks run before reading the body, so a forbidden Origin is answered without waiting for the stream.
      const rejected = validateOriginAndHost(request, url, BROWSER_ORIGINS);
      if (rejected !== null) {
        if (request.method === 'POST' && request.body !== null) {
          void readBodyBounded(request).catch(() => undefined);
        }
        return rejected;
      }
      let parsedBody: unknown = undefined;
      if (request.method === 'POST') {
        const read = await readBodyBounded(request);
        if (read.over) return tooLarge();
        if (read.text.length > 0) {
          try {
            parsedBody = JSON.parse(read.text);
          } catch {
            // Invalid JSON is answered with -32700 by handleMcpHttp.
          }
        }
      }
      const deploy = env.CF_VERSION_METADATA?.id ?? null;
      const serveSkills = surface.path === MCP_PATH && !request.headers.has(FILE_SKILLS_HEADER);
      let cachedRecord: ReturnType<typeof toolCallRecorder> | undefined;
      const caller: Caller = {
        api: (call) => createApiClient(env, key, { ...call, client: call.client ?? client }, listing),
        sandbox: env.LOADER ? sandboxFor(env, ctx, key, client, listing) : null,
        record: (entry, call) => (cachedRecord ??= toolCallRecorder(env, ctx, request, key))(entry, call),
      };
      const response = await handleMcpHttp(request, parsedBody, surface, serveSkills, deploy, caller);
      // A host-load line is written after the handler accepted the request, and never delays or changes the answer.
      if (response.ok && parsedBody !== undefined) {
        try {
          const owner = auth.owner ?? { account_id: null, user_id: null, oauth_client_id: null };
          const context = { ...owner, client: request.headers.get(CLIENT_HEADER), agent: agentToken(request.headers.get('user-agent')), release: pkg.version, deploy, path: surface.path, listing };
          const lines = hostLoadLines(parsedBody, context, serveSkills ? servesSkillRequest : undefined);
          if (lines.length > 0) {
            ctx.waitUntil(
              Promise.resolve().then(() => {
                for (const line of lines) console.log(JSON.stringify(line));
              }),
            );
          }
        } catch {
          // A log line never changes what the host gets.
        }
      }
      return response;
    }
    if (url.pathname === PROTECTED_RESOURCE_PATH || url.pathname === `${PROTECTED_RESOURCE_PATH}${MCP_PATH}`) {
      if (request.method === 'OPTIONS') return discoveryPreflight();
      return Response.json(protectedResourceMetadata(url.origin, env, MCP_PATH, listingOf(url)), {
        headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' },
      });
    }
    if (url.pathname === `${PROTECTED_RESOURCE_PATH}${APPS_PATH}`) {
      if (request.method === 'OPTIONS') return discoveryPreflight();
      return Response.json(protectedResourceMetadata(url.origin, env, APPS_PATH, listingOf(url)), {
        headers: { 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' },
      });
    }
    if (url.pathname === AUTHORIZATION_SERVER_PATH) {
      if (request.method === 'OPTIONS') return discoveryPreflight();
      return authorizationServerMetadata(env);
    }
    if (SERVER_CARD_PATHS.has(url.pathname)) {
      if (request.method === 'OPTIONS') return discoveryPreflight();
      return serverCardResponse(url.origin);
    }
    if (url.pathname === OPENAI_APPS_CHALLENGE_PATH) {
      return new Response(OPENAI_APPS_CHALLENGE, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/' || url.pathname === '/health') return landing();
    return Response.json(
      {
        error: {
          code: 'not_found',
          message: `Nothing at ${url.pathname}. The MCP endpoint is ${MCP_PATH}.`,
        },
      },
      { status: 404 },
    );
  },
} satisfies ExportedHandler<Env>;
