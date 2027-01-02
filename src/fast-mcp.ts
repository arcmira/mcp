import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  LOCALHOST_HOSTNAMES,
  LOG_LEVEL_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
  SUPPORTED_PROTOCOL_VERSIONS,
  hostHeaderValidationResponse,
  isJsonContentType,
  originValidationResponse,
} from './mcp-protocol.ts';
import pkg from '../package.json' with { type: 'json' };
import type { ClientInfo } from './api.ts';
import { SKILLS_CACHE, SKILLS_EXTENSION, skillEntries, skillEntryByUri, skillFileByUri } from './mcp-skills-data.ts';
import { WEEKLY_JOB_BY_NAME, WEEKLY_JOB_LIST, weeklyJobResult } from './prompts.ts';
import { referenceText } from './reference.ts';
import { MCP_PATH, executeToolCall, isRetiredTool, listedToolsOf, retiredToolResult, type Caller, type Surface } from './surface-runtime.ts';
import { VERSION_LINE, type AnyToolSpec } from './tools.ts';

/** Matches the default CORS headers emitted by `agents/mcp/server`. */
const CORS_INIT: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'mcp-session-id',
  'Access-Control-Max-Age': '86400',
};

let cachedCorsHeaders: Headers | null = null;
let cachedJsonHeaders: Headers | null = null;
let cachedSseHeaders: Headers | null = null;
const corsHeaders = () => (cachedCorsHeaders ??= new Headers(CORS_INIT));
const jsonHeaders = () => (cachedJsonHeaders ??= new Headers({ ...CORS_INIT, 'Content-Type': 'application/json' }));
const sseHeaders = () => (cachedSseHeaders ??= new Headers({ ...CORS_INIT, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }));

const SERVER_INFO = { name: 'arcmira', version: pkg.version } as const;
const MODERN_VERSION = '2026-07-28';
const LEGACY_VERSIONS = SUPPORTED_PROTOCOL_VERSIONS.filter((v) => v < MODERN_VERSION);
const LEGACY_VERSIONS_SET = new Set<string>(LEGACY_VERSIONS);
const DEFAULT_LEGACY_VERSION = LEGACY_VERSIONS[0] ?? '2025-11-25';
const MODERN_VERSIONS = [MODERN_VERSION] as const;
const MODERN_SERVER_META = { [SERVER_INFO_META_KEY]: SERVER_INFO } as const;
const LOCALHOST_SET = new Set<string>(LOCALHOST_HOSTNAMES);

export function preflightResponse(): Response {
  const headers = new Headers(corsHeaders());
  headers.set('Vary', 'Origin');
  return new Response(null, { status: 200, headers });
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(CORS_INIT)) headers.set(name, value);
  headers.set('Vary', 'Origin');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function jsonRpcErrorResponse(
  status: number,
  code: number,
  message: string,
  id: string | number | null = null,
  data?: Record<string, unknown>,
): Response {
  const error = data === undefined ? { code, message } : { code, message, data };
  return new Response(JSON.stringify({ jsonrpc: '2.0', error, id }), { status, headers: jsonHeaders() });
}

function jsonRpcItemError(id: string | number, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } });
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
  const originRejection = originValidationResponse(request, allowedOriginHostnames);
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
      skills: skillEntries(),
      ...SKILLS_CACHE,
      resultType: 'complete',
      _meta: MODERN_SERVER_META,
    }));
  }
  return (skillsLegacyJson ??= JSON.stringify({ skills: skillEntries(), ...SKILLS_CACHE }));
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

function formatZodIssues(issues: ReadonlyArray<{ path?: ReadonlyArray<PropertyKey>; message: string }>): string {
  return issues
    .map((issue) => {
      const path = issue.path?.length ? `${issue.path.map(String).join('.')}: ` : '';
      return `${path}${issue.message}`;
    })
    .join('; ');
}

function invalidRecordArgumentsMessage(received: unknown): string {
  const kind = received === null ? 'null' : Array.isArray(received) ? 'array' : typeof received;
  return `Invalid tools/call request: ${JSON.stringify(
    [{ expected: 'record', code: 'invalid_type', path: ['params', 'arguments'], message: `Invalid input: expected record, received ${kind}` }],
    null,
    2,
  )}`;
}

type PreparedCall =
  | { readonly kind: 'static'; readonly body: string; readonly status?: number }
  | {
      readonly kind: 'tool';
      readonly id: string | number;
      readonly modern: boolean;
      readonly tool: AnyToolSpec;
      readonly args: Record<string, unknown>;
      readonly clientInfo: ClientInfo | undefined;
    };

/**
 * Prepares one JSON-RPC request for execution.
 * When `strictFallback` is true (`tryFastMcp`), error/edge cases return null;
 * when false (`handleMcpHttp`), every error/edge case returns an exact SDK-compatible response.
 */
function prepareRequest(
  id: string | number,
  method: string,
  params: unknown,
  modern: boolean,
  surface: Surface,
  serveSkills: boolean,
  strictFallback: boolean,
): PreparedCall | null {
  if (params !== undefined && (typeof params !== 'object' || params === null || Array.isArray(params))) {
    return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
  }
  const rec = params as Record<string, unknown> | undefined;
  switch (method) {
    case 'tools/list': {
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      const cache = staticCacheFor(surface, serveSkills);
      return { kind: 'static', body: envelopeResult(id, modern ? cache.toolsModern : cache.toolsLegacy) };
    }
    case 'server/discover': {
      if (!modern) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found') };
      }
      const cache = staticCacheFor(surface, serveSkills);
      return { kind: 'static', body: envelopeResult(id, cache.discoverModern) };
    }
    case 'initialize': {
      if (modern) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: 404 };
      }
      if (
        !rec ||
        typeof rec.protocolVersion !== 'string' ||
        !isPlainRecord(rec.capabilities) ||
        !isPlainRecord(rec.clientInfo) ||
        typeof rec.clientInfo.name !== 'string' ||
        typeof rec.clientInfo.version !== 'string'
      ) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid initialize params') };
      }
      const requested = rec.protocolVersion;
      const protocolVersion = LEGACY_VERSIONS_SET.has(requested) ? requested : DEFAULT_LEGACY_VERSION;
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
      if (surface.path !== MCP_PATH) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: modern ? 404 : 200 };
      }
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      return { kind: 'static', body: envelopeResult(id, promptsListJson(modern)) };
    }
    case 'prompts/get': {
      if (surface.path !== MCP_PATH) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: modern ? 404 : 200 };
      }
      if (!rec || typeof rec.name !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      if (rec.arguments !== undefined && (typeof rec.arguments !== 'object' || rec.arguments === null || Array.isArray(rec.arguments))) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      const job = WEEKLY_JOB_BY_NAME.get(rec.name);
      if (!job) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, `Prompt ${rec.name} not found`) };
      }
      const rawArgs = (rec.arguments ?? {}) as Record<string, unknown>;
      const argVal = rawArgs[job.arg.name];
      if (argVal !== undefined && typeof argVal !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, `Invalid arguments for prompt ${rec.name}`) };
      }
      const base = weeklyJobResult(job, argVal === undefined ? {} : { [job.arg.name]: argVal });
      const result = modern ? { ...base, resultType: 'complete', _meta: MODERN_SERVER_META } : base;
      return { kind: 'static', body: envelopeResult(id, JSON.stringify(result)) };
    }
    case 'skills/list': {
      if (surface.path !== MCP_PATH || !serveSkills) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: modern ? 404 : 200 };
      }
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      return { kind: 'static', body: envelopeResult(id, skillsListJson(modern)) };
    }
    case 'skills/get': {
      if (surface.path !== MCP_PATH || !serveSkills) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: modern ? 404 : 200 };
      }
      if (!rec || typeof rec.uri !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      const key = modern ? `m:${rec.uri}` : `l:${rec.uri}`;
      let cached = skillGetJsonCache.get(key);
      if (cached === undefined) {
        const skill = skillEntryByUri().get(rec.uri);
        if (!skill) {
          return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, `Unknown skill ${rec.uri}`) };
        }
        cached = JSON.stringify(
          modern ? { skill, ...SKILLS_CACHE, resultType: 'complete', _meta: MODERN_SERVER_META } : { skill, ...SKILLS_CACHE },
        );
        skillGetJsonCache.set(key, cached);
      }
      return { kind: 'static', body: envelopeResult(id, cached) };
    }
    case 'resources/list': {
      if (surface.path !== MCP_PATH || !serveSkills) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: modern ? 404 : 200 };
      }
      if (rec?.cursor !== undefined && typeof rec.cursor !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      return { kind: 'static', body: envelopeResult(id, modern ? RESOURCES_MODERN_JSON : RESOURCES_LEGACY_JSON) };
    }
    case 'resources/read': {
      if (surface.path !== MCP_PATH || !serveSkills) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: modern ? 404 : 200 };
      }
      if (!rec || typeof rec.uri !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid params') };
      }
      const key = modern ? `m:${rec.uri}` : `l:${rec.uri}`;
      let cached = resourceReadJsonCache.get(key);
      if (cached === undefined) {
        const file = skillFileByUri().get(rec.uri);
        if (!file) {
          return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, `Unknown skill file ${rec.uri}`) };
        }
        const contents = [{ uri: rec.uri, mimeType: 'text/markdown', text: file.text }];
        cached = JSON.stringify(
          modern ? { contents, resultType: 'complete', ...SKILLS_CACHE, _meta: MODERN_SERVER_META } : { contents },
        );
        resourceReadJsonCache.set(key, cached);
      }
      return { kind: 'static', body: envelopeResult(id, cached) };
    }
    case 'ping': {
      if (modern) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: 404 };
      }
      return { kind: 'static', body: envelopeResult(id, PING_LEGACY_JSON) };
    }
    case 'tools/call': {
      if (!rec || typeof rec.name !== 'string') {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, 'Invalid tools/call request') };
      }
      if (rec.arguments !== undefined && (typeof rec.arguments !== 'object' || rec.arguments === null || Array.isArray(rec.arguments))) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, invalidRecordArgumentsMessage(rec.arguments)) };
      }
      // Only /mcp served these names. Validate the envelope and arguments before offering a replacement.
      if (surface.path === MCP_PATH && isRetiredTool(rec.name)) {
        const hint = retiredToolResult(rec.name);
        const result = modern ? { ...hint, resultType: 'complete', _meta: MODERN_SERVER_META } : hint;
        return { kind: 'static', body: envelopeResult(id, JSON.stringify(result)) };
      }
      const tool = surface.toolByName.get(rec.name);
      if (!tool) {
        return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32602, `Tool ${rec.name} not found`) };
      }
      const parsed = tool.inputSchema.safeParse(rec.arguments ?? {});
      if (!parsed.success) {
        if (strictFallback) return null;
        const text = `Input validation error: Invalid arguments for tool ${rec.name}: ${formatZodIssues(parsed.error.issues)}`;
        const resultObj = modern
          ? { content: [{ type: 'text', text }], isError: true, _meta: MODERN_SERVER_META, resultType: 'complete' }
          : { content: [{ type: 'text', text }], isError: true };
        return { kind: 'static', body: envelopeResult(id, JSON.stringify(resultObj)) };
      }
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
      return strictFallback ? null : { kind: 'static', body: jsonRpcItemError(id, -32601, 'Method not found'), status: modern ? 404 : 200 };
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

async function runPrepared(call: PreparedCall, caller: Caller, deploy: string | null): Promise<{ status: number; body: string }> {
  if (call.kind === 'static') return { status: call.status ?? 200, body: call.body };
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
      return { status: 200, body: envelopeResult(call.id, resultJson) };
    }
  }
  if (!call.modern) return { status: 200, body: envelopeResult(call.id, JSON.stringify(toolResult)) };
  const modernResult = {
    ...toolResult,
    _meta: { ...toolResult._meta, [SERVER_INFO_META_KEY]: SERVER_INFO },
    resultType: 'complete',
  };
  return { status: 200, body: envelopeResult(call.id, JSON.stringify(modernResult)) };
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
 * Validates the 2026-07-28 `_meta` envelope shape. Returns null when valid, or the exact SDK error descriptor.
 */
function validateModernEnvelopeMeta(meta: Record<string, unknown>): { key: string; problem: string } | null {
  if (meta[PROTOCOL_VERSION_META_KEY] !== MODERN_VERSION) {
    return { key: PROTOCOL_VERSION_META_KEY, problem: 'invalid' };
  }
  const caps = meta[CLIENT_CAPABILITIES_META_KEY];
  if (caps === undefined) return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'missing' };
  if (!isPlainRecord(caps)) return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'invalid' };
  if (caps.experimental !== undefined && !isEmptyRecord(caps.experimental)) return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'invalid' };
  if (caps.sampling !== undefined && !isEmptyRecord(caps.sampling)) return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'invalid' };
  if (caps.elicitation !== undefined && !isEmptyRecord(caps.elicitation)) return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'invalid' };
  if (caps.extensions !== undefined && !isEmptyRecord(caps.extensions)) return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'invalid' };
  if (caps.roots !== undefined) {
    if (!isPlainRecord(caps.roots)) return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'invalid' };
    for (const key in caps.roots) {
      if (key !== 'listChanged' || typeof caps.roots.listChanged !== 'boolean') {
        return { key: CLIENT_CAPABILITIES_META_KEY, problem: 'invalid' };
      }
    }
  }
  if (meta[LOG_LEVEL_META_KEY] !== undefined) return { key: LOG_LEVEL_META_KEY, problem: 'invalid' };
  const progressToken = meta.progressToken;
  if (progressToken !== undefined && typeof progressToken !== 'string' && typeof progressToken !== 'number') {
    return { key: 'progressToken', problem: 'invalid' };
  }
  const info = meta[CLIENT_INFO_META_KEY];
  if (info !== undefined) {
    if (!isPlainRecord(info) || typeof info.name !== 'string' || typeof info.version !== 'string') {
      return { key: CLIENT_INFO_META_KEY, problem: 'invalid' };
    }
    for (const key in info) {
      if (key !== 'name' && key !== 'version' && key !== 'title' && key !== 'description') {
        return { key: CLIENT_INFO_META_KEY, problem: 'invalid' };
      }
      if (typeof info[key] !== 'string') return { key: CLIENT_INFO_META_KEY, problem: 'invalid' };
    }
  }
  return null;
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

function mismatchResponse(header: string | undefined, detail: string, id: string | number | null): Response {
  return jsonRpcErrorResponse(400, -32020, `Bad Request: the request headers and body disagree: ${detail}`, id, {
    mismatch: { header: header ?? '', body: detail },
  });
}

async function dispatchMcp(
  request: Request,
  parsedBody: unknown,
  surface: Surface,
  serveSkills: boolean,
  deploy: string | null,
  caller: Caller,
  strictFallback: boolean,
): Promise<Response | null> {
  if (request.method === 'OPTIONS') return preflightResponse();
  if (request.method !== 'POST') {
    return strictFallback ? null : jsonRpcErrorResponse(405, -32000, 'Method not allowed.');
  }
  if (!isJsonContentType(request.headers.get('content-type'))) {
    return strictFallback
      ? null
      : jsonRpcErrorResponse(415, -32000, 'Unsupported Media Type: Content-Type must be application/json');
  }
  if (parsedBody === undefined) {
    return strictFallback ? null : jsonRpcErrorResponse(400, -32700, 'Parse error: Invalid JSON');
  }

  const protocolVersionHeader = request.headers.get('mcp-protocol-version') ?? undefined;
  const mcpMethodHeader = request.headers.get('mcp-method') ?? undefined;
  const mcpNameHeader = request.headers.get('mcp-name') ?? undefined;

  // Modern 2026-07-28 single JSON-RPC message path: identified by per-request _meta claim or modern protocol header.
  if (isPlainRecord(parsedBody)) {
    const msg = parsedBody as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    const meta = envelopeMeta(msg.params);
    const hasModernClaim = meta !== undefined && PROTOCOL_VERSION_META_KEY in meta;
    if (!hasModernClaim && protocolVersionHeader === MODERN_VERSION) {
      if (strictFallback) return null;
      const reqId = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;
      const missing = meta === undefined ? ['_meta'] : [PROTOCOL_VERSION_META_KEY];
      return jsonRpcErrorResponse(
        400,
        -32602,
        `Invalid params: the MCP-Protocol-Version header names protocol revision ${MODERN_VERSION}, but the request is missing the required per-request envelope key(s): ${missing.join(', ')}`,
        reqId,
        { envelope: { missing } },
      );
    }
    if (hasModernClaim) {
      if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
        return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
      }
      const reqId = typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null;
      if (protocolVersionHeader !== undefined && protocolVersionHeader !== MODERN_VERSION) {
        return strictFallback
          ? null
          : mismatchResponse(
              protocolVersionHeader,
              `the body names protocol revision ${MODERN_VERSION} but the MCP-Protocol-Version header names ${protocolVersionHeader}`,
              reqId,
            );
      }
      if (msg.id === undefined) {
        if (meta[PROTOCOL_VERSION_META_KEY] !== MODERN_VERSION) {
          return strictFallback ? null : jsonRpcErrorResponse(400, -32602, `Invalid _meta envelope for protocol revision ${MODERN_VERSION}`, null);
        }
        if (mcpMethodHeader !== undefined && mcpMethodHeader !== msg.method) {
          return strictFallback
            ? null
            : mismatchResponse(
                mcpMethodHeader,
                `the notification body names method ${msg.method} but the Mcp-Method header names ${mcpMethodHeader}`,
                null,
              );
        }
        if (!msg.method.startsWith('notifications/')) {
          return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
        }
        return new Response(null, { status: 202, headers: corsHeaders() });
      }
      if (typeof msg.id !== 'string' && typeof msg.id !== 'number') {
        return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
      }
      const metaIssue = validateModernEnvelopeMeta(meta);
      if (metaIssue !== null) {
        return strictFallback
          ? null
          : jsonRpcErrorResponse(
              400,
              -32602,
              `Invalid _meta envelope for protocol revision ${MODERN_VERSION}: ${metaIssue.key}: ${metaIssue.problem}`,
              msg.id,
              { envelope: metaIssue },
            );
      }
      if (mcpMethodHeader !== msg.method) {
        return strictFallback
          ? null
          : mismatchResponse(
              mcpMethodHeader,
              `the body names method ${msg.method} but the Mcp-Method header names ${mcpMethodHeader ?? ''}`,
              msg.id,
            );
      }
      const paramsRec = msg.params as Record<string, unknown>;
      if (msg.method === 'tools/call' || msg.method === 'prompts/get') {
        const name = paramsRec.name;
        if (typeof name === 'string' && mcpNameHeader !== name) {
          return strictFallback
            ? null
            : mismatchResponse(
                mcpNameHeader,
                `the body carries params.name=${JSON.stringify(name)} but the Mcp-Name header names ${JSON.stringify(mcpNameHeader ?? '')}`,
                msg.id,
              );
        }
      } else if (msg.method === 'resources/read') {
        const uri = paramsRec.uri;
        if (typeof uri === 'string' && mcpNameHeader !== uri) {
          return strictFallback
            ? null
            : mismatchResponse(
                mcpNameHeader,
                `the body carries params.uri=${JSON.stringify(uri)} but the Mcp-Name header names ${JSON.stringify(mcpNameHeader ?? '')}`,
                msg.id,
              );
        }
      }
      const prepared = prepareRequest(msg.id, msg.method, msg.params, true, surface, serveSkills, strictFallback);
      if (prepared === null) return null;
      const out = await runPrepared(prepared, caller, deploy);
      return new Response(out.body, { status: out.status, headers: jsonHeaders() });
    }
  }

  if (Array.isArray(parsedBody) && protocolVersionHeader === MODERN_VERSION) {
    return strictFallback
      ? null
      : jsonRpcErrorResponse(
          400,
          -32600,
          `Bad Request: JSON-RPC batches may not contain requests for protocol revision ${MODERN_VERSION} or later`,
        );
  }

  // Legacy 2025-era path: must have no modern headers and no _meta protocolVersion claim.
  if (mcpMethodHeader !== undefined || mcpNameHeader !== undefined) {
    return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
  }
  if (protocolVersionHeader !== undefined && !LEGACY_VERSIONS_SET.has(protocolVersionHeader)) {
    return strictFallback ? null : jsonRpcErrorResponse(400, -32000, `Unsupported protocol version: ${protocolVersionHeader}`);
  }
  if (!acceptsLegacyStreamable(request.headers.get('accept'))) {
    return strictFallback
      ? null
      : jsonRpcErrorResponse(406, -32000, 'Not Acceptable: Client must accept both application/json and text/event-stream');
  }

  const isBatch = Array.isArray(parsedBody);
  const items = isBatch ? parsedBody : [parsedBody];
  if (items.length === 0) {
    return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Bad Request: empty JSON-RPC batch');
  }

  const preparedCalls: PreparedCall[] = [];
  let hasInit = false;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!isPlainRecord(item)) {
      return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
    }
    const msg = item as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
    if (msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
    }
    if (hasEnvelopeClaim(msg.params)) {
      return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
    }
    if (msg.method === 'initialize') hasInit = true;
    if (msg.id === undefined) {
      if (!msg.method.startsWith('notifications/')) {
        return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
      }
      continue;
    }
    if (typeof msg.id !== 'string' && typeof msg.id !== 'number') {
      return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request');
    }
    const prepared = prepareRequest(msg.id, msg.method, msg.params, false, surface, serveSkills, strictFallback);
    if (prepared === null) return null;
    preparedCalls.push(prepared);
  }
  if (hasInit && items.length > 1) {
    return strictFallback ? null : jsonRpcErrorResponse(400, -32600, 'Invalid Request: Only one initialization request is allowed');
  }
  if (preparedCalls.length === 0) return new Response(null, { status: 202, headers: corsHeaders() });

  if (!isBatch) {
    const out = await runPrepared(preparedCalls[0]!, caller, deploy);
    return new Response(out.body, { status: out.status, headers: jsonHeaders() });
  }

  const outputs = await Promise.all(preparedCalls.map((call) => runPrepared(call, caller, deploy)));
  let sse = '';
  for (let i = 0; i < outputs.length; i++) sse += `event: message\ndata: ${outputs[i]!.body}\n\n`;
  return new Response(sse, { status: 200, headers: sseHeaders() });
}

/**
 * Stateless fast-path dispatcher for clean MCP POST requests (returns null on error/edge cases).
 */
export async function tryFastMcp(
  request: Request,
  parsedBody: unknown,
  surface: Surface,
  serveSkills: boolean,
  deploy: string | null,
  caller: Caller,
): Promise<Response | null> {
  return dispatchMcp(request, parsedBody, surface, serveSkills, deploy, caller, true);
}

/**
 * Complete stateless HTTP MCP handler for both 2026-07-28 modern and 2025-era legacy exchanges,
 * matching `@modelcontextprotocol/server` and `agents/mcp/server` without bundling the SDK into the Worker.
 */
export async function handleMcpHttp(
  request: Request,
  parsedBody: unknown,
  surface: Surface,
  serveSkills: boolean,
  deploy: string | null,
  caller: Caller,
): Promise<Response> {
  return (await dispatchMcp(request, parsedBody, surface, serveSkills, deploy, caller, false))!;
}
