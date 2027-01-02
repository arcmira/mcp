import pkg from '../package.json' with { type: 'json' };
import server from '../server.json' with { type: 'json' };
import { DEFAULT_API_BASE, SRC } from './api.ts';
import { PROTECTED_RESOURCE_PATH } from './auth.ts';
import { SUPPORTED_PROTOCOL_VERSIONS } from './mcp-protocol.ts';
import { inputJsonSchema } from './schema-cache.ts';
import { TOOLS } from './tools.ts';
import { SHORT_GUIDE } from './reference.ts';

/**
 * The static server card, for directory scanners that cannot enumerate tools behind the 401
 * (Smithery, mcp.so) and for hosts that discover servers through .well-known. The first path
 * is the one those scanners read today; the second is the path the MCP server-card extension
 * (SEP-2127) names. Both serve one document, built from the same tool table tools/list serves.
 */
export const SERVER_CARD_PATHS: ReadonlySet<string> = new Set(['/.well-known/mcp/server-card.json', '/.well-known/mcp-server-card']);

/** Served by the Workers assets binding from public/; the square icon every directory asks for. */
export const ICON_PATH = '/icon.png';

const CARD_REMOTES = server.remotes.map((remote) => ({ ...remote, supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS }));
const CARD_SERVER_INFO = { name: 'arcmira', version: pkg.version } as const;
const CARD_BEARER = { header: 'Authorization', description: server.remotes[0].headers[0].description } as const;
const CARD_SIGN_UP = {
  method: 'POST',
  url: `${DEFAULT_API_BASE}/v1/signups?src=${SRC}`,
  description: 'Mails a six digit code to an email address. POST that code to /v1/signups/verify for a free account key.',
} as const;
let cachedCardHeaders: Headers | null = null;
const cardHeaders = () =>
  (cachedCardHeaders ??= new Headers({
    'content-type': 'application/json',
    'cache-control': 'public, max-age=3600',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, OPTIONS',
  }));

let cachedCardTools: ReadonlyArray<Record<string, unknown>> | null = null;
function cardTools(): ReadonlyArray<Record<string, unknown>> {
  return (cachedCardTools ??= TOOLS.map((tool) => ({
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: inputJsonSchema(tool.inputSchema),
    annotations: { ...tool.annotations, title: tool.title },
    ...(tool._meta ? { _meta: tool._meta } : {}),
  })));
}

const MAX_CACHED_ORIGINS = 16;
const cardJsonByOrigin = new Map<string, string>();

export function serverCard(origin: string): Record<string, unknown> {
  return {
    $schema: server.$schema,
    name: server.name,
    title: server.title,
    description: server.description,
    version: server.version,
    websiteUrl: server.websiteUrl,
    repository: server.repository,
    icons: [{ src: `${origin}${ICON_PATH}`, mimeType: 'image/png', sizes: ['512x512'] }],
    remotes: CARD_REMOTES,
    serverInfo: CARD_SERVER_INFO,
    authentication: {
      required: true,
      schemes: ['oauth2', 'bearer'],
      oauth2: { protectedResourceMetadata: `${origin}${PROTECTED_RESOURCE_PATH}` },
      bearer: CARD_BEARER,
      signUp: CARD_SIGN_UP,
    },
    instructions: SHORT_GUIDE,
    tools: cardTools(),
  };
}

export function serverCardResponse(origin: string): Response {
  let body = cardJsonByOrigin.get(origin);
  if (body === undefined) {
    body = JSON.stringify(serverCard(origin));
    if (cardJsonByOrigin.size >= MAX_CACHED_ORIGINS) {
      const oldest = cardJsonByOrigin.keys().next().value;
      if (oldest !== undefined) cardJsonByOrigin.delete(oldest);
    }
    cardJsonByOrigin.set(origin, body);
  }
  return new Response(body, { headers: cardHeaders() });
}
