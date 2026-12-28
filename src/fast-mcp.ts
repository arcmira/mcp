import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  LOG_LEVEL_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
  SUPPORTED_PROTOCOL_VERSIONS,
  hostHeaderValidationResponse,
  isJsonContentType,
  localhostAllowedHostnames,
  originValidationResponse,
} from '@modelcontextprotocol/server';
import pkg from '../package.json' with { type: 'json' };
import type { ClientInfo } from './api.ts';
import { SKILLS_CACHE, SKILLS_EXTENSION, SKILL_ENTRIES, SKILL_ENTRY_BY_URI, SKILL_FILE_BY_URI } from './mcp-skills.ts';
import { WEEKLY_JOB_BY_NAME, WEEKLY_JOB_LIST, weeklyJobResult } from './prompts.ts';
import { referenceText } from './reference.ts';
import { MCP_PATH, executeToolCall, listedToolsOf, type Caller, type Surface } from './server.ts';
import { VERSION_LINE, type AnyToolSpec } from './tools.ts';

/** Matches the default CORS headers emitted by `agents/mcp/server`. */
const CORS_INIT: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'mcp-session-id',
  'Access-Control-Max-Age': '86400',
};

const CORS_HEADERS = new Headers(CORS_INIT);
const JSON_HEADERS = new Headers({ ...CORS_INIT, 'Content-Type': 'application/json' });
const SSE_HEADERS = new Headers({ ...CORS_INIT, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });

const SERVER_INFO = { name: 'arcmira', version: pkg.version } as const;
const MODERN_VERSION = '2026-07-28';
const LEGACY_VERSIONS = SUPPORTED_PROTOCOL_VERSIONS.filter((v) => v < MODERN_VERSION);
const LEGACY_VERSIONS_SET = new Set<string>(LEGACY_VERSIONS);
const DEFAULT_LEGACY_VERSION = LEGACY_VERSIONS[0] ?? '2025-11-25';
const MODERN_VERSIONS = [MODERN_VERSION] as const;
const MODERN_SERVER_META = { [SERVER_INFO_META_KEY]: SERVER_INFO } as const;
const LOCALHOST_HOSTNAMES = localhostAllowedHostnames();
const LOCALHOST_SET = new Set<string>(LOCALHOST_HOSTNAMES);

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_INIT)) headers.set(name, value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Runs the same Host and Origin checks as `agents/mcp/server`, before reading any POST body.
 * Returns a 403 Response with CORS headers on rejection, or null when allowed.
 */
export function validateOriginAndHost(request: Request, url: URL, allowedOriginHostnames: readonly string[]): Response | null {
  const host = url.hostname;
  const localEndpoint = LOCALHOST_SET.has(host);
  const workersDevEndpoint = !localEndpoint && host.endsWith('.workers.dev');
  if (!localEndpoint && !workersDevEndpoint && request.headers.get('origin') === null) return null;
  const acceptedHostnames = localEndpoint ? LOCALHOST_HOSTNAMES : workersDevEndpoint ? [host] : undefined;
  const hostRejection = acceptedHostnames ? hostHeaderValidationResponse(request, acceptedHostnames) : undefined;
  if (hostRejection) return withCors(hostRejection);
  const originRejection = originValidationResponse(request, allowedOriginHostnames as string[]);
  if (originRejection) return withCors(originRejection);
  return null;
}

interface StaticCache {
  toolsLegacy: string;
  toolsModern: string;
  discoverModern: string;
  initCaps: Record<string, unknown>;
}

const staticCacheByKey = new Map<string, StaticCache>();

function capabilitiesFor(surface: Surface, serveSkills: boolean): Record<string, unknown> {
  if (surface.path !== MCP_PATH) return { tools: { listChanged: true } };
  return serveSkills
    ? { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { listChanged: true }, extensions: { [SKILLS_EXTENSION]: {} } }
    : { tools: { listChanged: true }, prompts: { listChanged: true } };
}

function staticCacheFor(surface: Surface, serveSkills: boolean): StaticCache {
  const key = `${surface.path}:${serveSkills ? '1' : '0'}`;
  let entry = staticCacheByKey.get(key);
  if (entry === undefined) {
    const tools = listedToolsOf(surface);
    const initCaps = capabilitiesFor(surface, serveSkills);
    entry = {
      toolsLegacy: JSON.stringify({ tools }),
      toolsModern: JSON.stringify({ tools, resultType: 'complete', ttlMs: 0, cacheScope: 'private', _meta: MODERN_SERVER_META }),
      discoverModern: JSON.stringify({
        supportedVersions: MODERN_VERSIONS,
        capabilities: initCaps,
        ...(surface.instructions ? { instructions: surface.instructions } : {}),
        resultType: 'complete',
        ttlMs: 0,
        cacheScope: 'private',
        _meta: MODERN_SERVER_META,
      }),
      initCaps,
    };
    staticCacheByKey.set(key, entry);
  }
  return entry;
}

let promptsLegacyJson: string | null = null;
let promptsModernJson: string | null = null;
let skillsLegacyJson: string | null = null;
let skillsModernJson: string | null = null;
const skillGetJsonCache = new Map<string, string>();
const resourceReadJsonCache = new Map<string, string>();
const RESOURCES_LEGACY_JSON = '{"resources":[]}';
const RESOURCES_MODERN_JSON = JSON.stringify({
  resources: [],
  resultType: 'complete',
  ttlMs: 0,
  cacheScope: 'private',
  _meta: MODERN_SERVER_META,
});
const PING_LEGACY_JSON = '{}';

function promptsListJson(modern: boolean): string {
  if (modern) {
    return (promptsModernJson ??= JSON.stringify({
      prompts: WEEKLY_JOB_LIST,
      resultType: 'complete',
      ttlMs: 0,
      cacheScope: 'private',
      _meta: MODERN_SERVER_META,
    }));
  }
  return (promptsLegacyJson ??= JSON.stringify({ prompts: WEEKLY_JOB_LIST }));
}

function skillsListJson(modern: boolean): string {
  if (modern) {
    return (skillsModernJson ??= JSON.stringify({
      skills: SKILL_ENTRIES,
      ...SKILLS_CACHE,
      resultType: 'complete',
      _meta: MODERN_SERVER_META,
    }));
  }
  return (skillsLegacyJson ??= JSON.stringify({ skills: SKILL_ENTRIES, ...SKILLS_CACHE }));
}

function envelopeResult(id: string | number, resultJson: string): string {
  return `{"result":${resultJson},"jsonrpc":"2.0","id":${JSON.stringify(id)}}`;
}

function clientInfoFromMeta(params: unknown): ClientInfo | undefined {
  if (typeof params !== 'object' || params === null) return undefined;
  const meta = (params as { _meta?: unknown })._meta;
  if (typeof meta !== 'object' || meta === null) return undefined;
  const info = (meta as Record<string, unknown>)[CLIENT_INFO_META_KEY];
  if (typeof info !== 'object' || info === null) return undefined;
  const { name, version } = info as { name?: unknown; version?: unknown };
  if (typeof name !== 'string' || name === '') return undefined;
  return typeof version === 'string' ? { name, version } : { name };
}

type PreparedCall =
  | { readonly kind: 'static'; readonly body: string }
  | {
      readonly kind: 'tool';
      readonly id: string | number;
      readonly modern: boolean;
      readonly tool: AnyToolSpec;
      readonly args: Record<string, unknown>;
      readonly clientInfo: ClientInfo | undefined;
    };

/**
 * Validates and prepares a single JSON-RPC request for fast-path execution without triggering any side effects.
 * Returns null if the message is an error/edge case that should fall back to the SDK handler.
 */
function prepareRequest(
  id: string | number,
  method: string,
  params: unknown,
  modern: boolean,
  surface: Surface,
  serveSkills: boolean,
): PreparedCall | null {
  if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) return null;
  const rec = params as Record<string, unknown> | undefined;
  switch (method) {
    case 'tools/list': {
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') return null;
      const cache = staticCacheFor(surface, serveSkills);
      return { kind: 'static', body: envelopeResult(id, modern ? cache.toolsModern : cache.toolsLegacy) };
    }
    case 'server/discover': {
      if (!modern) return null;
      const cache = staticCacheFor(surface, serveSkills);
      return { kind: 'static', body: envelopeResult(id, cache.discoverModern) };
    }
    case 'initialize': {
      if (modern) return null;
      if (!rec || typeof rec.protocolVersion !== 'string' || typeof rec.capabilities !== 'object' || rec.capabilities === null || typeof rec.clientInfo !== 'object' || rec.clientInfo === null) {
        return null;
      }
      const requested = rec.protocolVersion;
      const protocolVersion = LEGACY_VERSIONS.includes(requested) ? requested : DEFAULT_LEGACY_VERSION;
      const cache = staticCacheFor(surface, serveSkills);
      const result = {
        protocolVersion,
        capabilities: cache.initCaps,
        serverInfo: SERVER_INFO,
        ...(surface.instructions ? { instructions: surface.instructions } : {}),
      };
      return { kind: 'static', body: envelopeResult(id, JSON.stringify(result)) };
    }
    case 'prompts/list': {
      if (surface.path !== MCP_PATH) return null;
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') return null;
      return { kind: 'static', body: envelopeResult(id, promptsListJson(modern)) };
    }
    case 'prompts/get': {
      if (surface.path !== MCP_PATH || !rec || typeof rec.name !== 'string') return null;
      if (rec.arguments !== undefined && (typeof rec.arguments !== 'object' || rec.arguments === null || Array.isArray(rec.arguments))) {
        return null;
      }
      const entry = WEEKLY_JOB_BY_NAME.get(rec.name);
      if (!entry) return null;
      const rawArgs = rec.arguments === undefined ? {} : rec.arguments;
      const parsed = entry.rawSchema.safeParse(rawArgs);
      if (!parsed.success) return null;
      const base = weeklyJobResult(entry.job, parsed.data as Record<string, string | undefined>);
      const result = modern ? { ...base, resultType: 'complete', _meta: MODERN_SERVER_META } : base;
      return { kind: 'static', body: envelopeResult(id, JSON.stringify(result)) };
    }
    case 'skills/list': {
      if (surface.path !== MCP_PATH || !serveSkills) return null;
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') return null;
      return { kind: 'static', body: envelopeResult(id, skillsListJson(modern)) };
    }
    case 'skills/get': {
      if (surface.path !== MCP_PATH || !serveSkills || !rec || typeof rec.uri !== 'string') return null;
      const key = modern ? `m:${rec.uri}` : `l:${rec.uri}`;
      let cached = skillGetJsonCache.get(key);
      if (cached === undefined) {
        const skill = SKILL_ENTRY_BY_URI.get(rec.uri);
        if (!skill) return null;
        cached = JSON.stringify(
          modern ? { skill, ...SKILLS_CACHE, resultType: 'complete', _meta: MODERN_SERVER_META } : { skill, ...SKILLS_CACHE },
        );
        skillGetJsonCache.set(key, cached);
      }
      return { kind: 'static', body: envelopeResult(id, cached) };
    }
    case 'resources/list': {
      if (surface.path !== MCP_PATH || !serveSkills) return null;
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') return null;
      return { kind: 'static', body: envelopeResult(id, modern ? RESOURCES_MODERN_JSON : RESOURCES_LEGACY_JSON) };
    }
    case 'resources/read': {
      if (surface.path !== MCP_PATH || !serveSkills || !rec || typeof rec.uri !== 'string') return null;
      const key = modern ? `m:${rec.uri}` : `l:${rec.uri}`;
      let cached = resourceReadJsonCache.get(key);
      if (cached === undefined) {
        const file = SKILL_FILE_BY_URI.get(rec.uri);
        if (!file) return null;
        const contents = [{ uri: rec.uri, mimeType: 'text/markdown', text: file.text }];
        cached = JSON.stringify(
          modern ? { contents, resultType: 'complete', ...SKILLS_CACHE, _meta: MODERN_SERVER_META } : { contents },
        );
        resourceReadJsonCache.set(key, cached);
      }
      return { kind: 'static', body: envelopeResult(id, cached) };
    }
    case 'ping': {
      if (modern) return null;
      return { kind: 'static', body: envelopeResult(id, PING_LEGACY_JSON) };
    }
    case 'tools/call': {
      if (!rec || typeof rec.name !== 'string') return null;
      if (rec.arguments !== undefined && (typeof rec.arguments !== 'object' || rec.arguments === null || Array.isArray(rec.arguments))) {
        return null;
      }
      const tool = surface.toolByName.get(rec.name);
      if (!tool) return null;
      const parsed = tool.inputSchema.safeParse(rec.arguments ?? {});
      if (!parsed.success) return null;
      return {
        kind: 'tool',
        id,
        modern,
        tool,
        args: parsed.data as Record<string, unknown>,
        clientInfo: modern ? clientInfoFromMeta(rec) : undefined,
      };
    }
    default:
      return null;
  }
}

let fullDescribeText: string | null = null;
let fullDescribeTextJson: string | null = null;

function describeFullTextJson(): string {
  if (fullDescribeTextJson === null) {
    fullDescribeText = `${VERSION_LINE}\n\n${referenceText()}`;
    fullDescribeTextJson = JSON.stringify(fullDescribeText);
  }
  return fullDescribeTextJson;
}

async function runPrepared(call: PreparedCall, caller: Caller, deploy: string | null): Promise<string> {
  if (call.kind === 'static') return call.body;
  const toolResult = await executeToolCall(call.tool, call.args, caller, deploy, call.clientInfo);
  // Fast-serialize full arcmira_describe without re-escaping 27 KB of static reference markdown.
  if (
    call.tool.name === 'arcmira_describe' &&
    call.args.topic === undefined &&
    !toolResult.isError &&
    toolResult.structuredContent === undefined &&
    toolResult.content.length === 1
  ) {
    const textJson = describeFullTextJson();
    if (toolResult.content[0]!.text === fullDescribeText) {
      const meta = call.modern ? { ...toolResult._meta, [SERVER_INFO_META_KEY]: SERVER_INFO } : toolResult._meta;
      const metaPart = meta !== undefined ? `,"_meta":${JSON.stringify(meta)}` : '';
      const resultJson = call.modern
        ? `{"content":[{"type":"text","text":${textJson}}]${metaPart},"resultType":"complete"}`
        : `{"content":[{"type":"text","text":${textJson}}]${metaPart}}`;
      return envelopeResult(call.id, resultJson);
    }
  }
  if (!call.modern) return envelopeResult(call.id, JSON.stringify(toolResult));
  const modernResult = {
    ...toolResult,
    _meta: { ...toolResult._meta, [SERVER_INFO_META_KEY]: SERVER_INFO },
    resultType: 'complete',
  };
  return envelopeResult(call.id, JSON.stringify(modernResult));
}

function acceptsLegacyStreamable(accept: string | null): boolean {
  if (!accept) return false;
  const lower = accept.toLowerCase();
  return lower.includes('application/json') && lower.includes('text/event-stream');
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEmptyRecord(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  for (const _ in value) return false;
  return true;
}

/**
 * Fast-validates the common clean 2026-07-28 `_meta` envelope shape.
 * Any missing required key, unknown optional envelope shape, or malformed field returns false
 * so the SDK handler runs full Zod envelope validation and emits the exact ladder error.
 */
function isCleanModernEnvelopeMeta(meta: Record<string, unknown>): boolean {
  if (meta[PROTOCOL_VERSION_META_KEY] !== MODERN_VERSION) return false;
  if (meta[LOG_LEVEL_META_KEY] !== undefined) return false;
  const progressToken = meta.progressToken;
  if (progressToken !== undefined && typeof progressToken !== 'string' && typeof progressToken !== 'number') return false;

  const caps = meta[CLIENT_CAPABILITIES_META_KEY];
  if (!isPlainRecord(caps)) return false;
  if (caps.experimental !== undefined && !isEmptyRecord(caps.experimental)) return false;
  if (caps.sampling !== undefined && !isEmptyRecord(caps.sampling)) return false;
  if (caps.elicitation !== undefined && !isEmptyRecord(caps.elicitation)) return false;
  if (caps.extensions !== undefined && !isEmptyRecord(caps.extensions)) return false;
  if (caps.roots !== undefined) {
    if (!isPlainRecord(caps.roots)) return false;
    for (const key in caps.roots) {
      if (key !== 'listChanged' || typeof caps.roots.listChanged !== 'boolean') return false;
    }
  }

  const info = meta[CLIENT_INFO_META_KEY];
  if (info !== undefined) {
    if (!isPlainRecord(info) || typeof info.name !== 'string' || typeof info.version !== 'string') return false;
    for (const key in info) {
      if (key !== 'name' && key !== 'version' && key !== 'title' && key !== 'description') return false;
      if (typeof info[key] !== 'string') return false;
    }
  }
  return true;
}

function envelopeMeta(params: unknown): Record<string, unknown> | undefined {
  if (!isPlainRecord(params)) return undefined;
  const meta = params._meta;
  return isPlainRecord(meta) ? meta : undefined;
}

function hasEnvelopeClaim(params: unknown): boolean {
  const meta = envelopeMeta(params);
  return meta !== undefined && PROTOCOL_VERSION_META_KEY in meta;
}

/**
 * Stateless fast-path dispatcher for clean MCP POST requests (both 2026-07-28 modern and 2025-era legacy).
 * Avoids per-request McpServer registration, JSON Schema conversion, classifyInboundRequest overhead, and SSE streams.
 * Returns null for any edge case, error path, or non-POST request so the SDK handler answers identically.
 */
export async function tryFastMcp(
  request: Request,
  parsedBody: unknown,
  surface: Surface,
  serveSkills: boolean,
  deploy: string | null,
  caller: Caller,
): Promise<Response | null> {
  if (request.method !== 'POST' || parsedBody === undefined) return null;
  if (!isJsonContentType(request.headers.get('content-type'))) return null;

  const protocolVersionHeader = request.headers.get('mcp-protocol-version') ?? undefined;
  const mcpMethodHeader = request.headers.get('mcp-method') ?? undefined;
  const mcpNameHeader = request.headers.get('mcp-name') ?? undefined;

  // Modern 2026-07-28 single JSON-RPC message path: identified by the per-request _meta protocolVersion claim.
  if (isPlainRecord(parsedBody)) {
    const msg = parsedBody as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    const meta = envelopeMeta(msg.params);
    if (meta !== undefined && PROTOCOL_VERSION_META_KEY in meta) {
      if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return null;
      if (protocolVersionHeader !== undefined && protocolVersionHeader !== MODERN_VERSION) return null;
      if (msg.id === undefined) {
        if (meta[PROTOCOL_VERSION_META_KEY] !== MODERN_VERSION) return null;
        if (mcpMethodHeader !== undefined && mcpMethodHeader !== msg.method) return null;
        if (!msg.method.startsWith('notifications/')) return null;
        return new Response(null, { status: 202, headers: CORS_HEADERS });
      }
      if (typeof msg.id !== 'string' && typeof msg.id !== 'number') return null;
      if (!isCleanModernEnvelopeMeta(meta)) return null;
      if (mcpMethodHeader !== msg.method) return null;
      const paramsRec = msg.params as Record<string, unknown>;
      if (msg.method === 'tools/call' || msg.method === 'prompts/get') {
        const name = paramsRec.name;
        if (typeof name === 'string' && mcpNameHeader !== name) return null;
      } else if (msg.method === 'resources/read') {
        const uri = paramsRec.uri;
        if (typeof uri === 'string' && mcpNameHeader !== uri) return null;
      }
      const prepared = prepareRequest(msg.id, msg.method, msg.params, true, surface, serveSkills);
      if (prepared === null) return null;
      const body = await runPrepared(prepared, caller, deploy);
      return new Response(body, { status: 200, headers: JSON_HEADERS });
    }
  }

  // Legacy 2025-era path: must have no modern headers and no _meta protocolVersion claim.
  if (mcpMethodHeader !== undefined || mcpNameHeader !== undefined) return null;
  if (protocolVersionHeader !== undefined && !LEGACY_VERSIONS_SET.has(protocolVersionHeader)) return null;
  if (!acceptsLegacyStreamable(request.headers.get('accept'))) return null;

  const isBatch = Array.isArray(parsedBody);
  const items = isBatch ? parsedBody : [parsedBody];
  if (items.length === 0) return null;

  const preparedCalls: PreparedCall[] = [];
  let hasInit = false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isPlainRecord(item)) return null;
    const msg = item as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return null;
    if (hasEnvelopeClaim(msg.params)) return null;
    if (msg.method === 'initialize') hasInit = true;
    if (msg.id === undefined) {
      if (!msg.method.startsWith('notifications/')) return null;
      continue;
    }
    if (typeof msg.id !== 'string' && typeof msg.id !== 'number') return null;
    const prepared = prepareRequest(msg.id, msg.method, msg.params, false, surface, serveSkills);
    if (prepared === null) return null;
    preparedCalls.push(prepared);
  }
  if (hasInit && items.length > 1) return null;
  if (preparedCalls.length === 0) return new Response(null, { status: 202, headers: CORS_HEADERS });

  if (!isBatch) {
    const body = await runPrepared(preparedCalls[0]!, caller, deploy);
    return new Response(body, { status: 200, headers: JSON_HEADERS });
  }

  const bodies = await Promise.all(preparedCalls.map((call) => runPrepared(call, caller, deploy)));
  let sse = '';
  for (let i = 0; i < bodies.length; i++) sse += `event: message\ndata: ${bodies[i]}\n\n`;
  return new Response(sse, { status: 200, headers: SSE_HEADERS });
}
