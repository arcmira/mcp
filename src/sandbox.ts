import { z } from 'zod';
import clientSource from './sandbox/client-source.ts';
import { MAX_CALLS } from './reference.ts';
import { rateLimitOf } from './api.ts';

export const TIME_LIMIT_MS = 30_000;
import { LOG_CAP } from './output.ts';
import outputSource from './sandbox/output-source.ts';
export { RESULT_CAP, LOG_CAP, renderExecution } from './output.ts';
export const CPU_LIMIT_MS = 5_000;
export const SANDBOX_COMPAT_DATE = '2026-08-01';
const meterSchema = z.object({
  calls: z.number().int().nonnegative().nullable(),
  rate_limit: z.object({ limit: z.number(), remaining: z.number(), reset: z.number() }).nullable(),
  api_build: z.string().nullable(),
});
const fields = {
  ...meterSchema.shape,
  lines: z.array(z.string()),
  logs_truncated: z.boolean(),
  outcome_uncertain: z.boolean(),
  truncated: z.boolean().optional(),
  truncated_arrays: z.array(z.object({ path: z.string(), returned: z.number().int(), total: z.number().int() })).optional(),
  calls_started: z.number().int().nonnegative().optional(),
  in_flight: z.number().int().nonnegative().optional(),
  /** What the API said about the program's reads (note, suggested_monitor), whatever the program returned. renderExecution caps it. */
  api_notes: z.array(z.unknown()).optional(),
  /** `METHOD /v1/path` for each API call the program started, in order. Read from the sandbox header, never the body. */
  routes: z.array(z.string()).optional(),
};
const executionSchema = z.discriminatedUnion('ok', [
  z.object({ ...fields, ok: z.literal(true), value: z.unknown() }),
  z.object({
    ...fields,
    ok: z.literal(false),
    error: z.object({ name: z.string(), code: z.string(), message: z.string() }).passthrough(),
  }),
]);
export type Execution = z.infer<typeof executionSchema>;
export type Meter = z.infer<typeof meterSchema>;

const SYNTAX_ERROR_HINT = 'Write statements directly without wrapping in async function (...) { ... }; import and export are not supported.';

/** Find a balanced delimiter while ignoring strings, templates and comments. */
function matchingDelimiter(source: string, start: number, open: string, close: string): number | null {
  let depth = 0;
  let quote = '';
  let escaped = false;
  let lineComment = false;
  let blockComment = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (lineComment) {
      if (ch === '\n' || ch === '\r') lineComment = false;
      continue;
    }
    if (blockComment) {
      if (ch === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') {
      lineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      blockComment = true;
      i += 1;
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close && --depth === 0) return i;
  }
  return null;
}

/** Accept a complete async wrapper from agents while leaving ordinary programs untouched. */
function unwrapAsyncWrapper(code: string): string {
  const source = code.trim();
  const prefix = /^(?:async\s+function(?:\s+[A-Za-z_$][\w$]*)?|async)\s*/.exec(source);
  if (!prefix) return code;
  const isFunction = /^async\s+function/.test(source);
  const openParen = source.indexOf('(', prefix[0].length);
  if (openParen < 0) return code;
  const closeParen = matchingDelimiter(source, openParen, '(', ')');
  if (closeParen === null) return code;
  let bodyStart = closeParen + 1;
  if (!isFunction) {
    const arrow = /^\s*=>\s*/.exec(source.slice(bodyStart));
    if (!arrow) return code;
    bodyStart += arrow[0].length;
  } else {
    bodyStart += /^\s*/.exec(source.slice(bodyStart))?.[0].length ?? 0;
  }
  if (source[bodyStart] !== '{') return code;
  const bodyEnd = matchingDelimiter(source, bodyStart, '{', '}');
  if (bodyEnd === null || !/^\s*;?\s*$/.test(source.slice(bodyEnd + 1))) return code;
  return source.slice(bodyStart + 1, bodyEnd);
}

export function userModule(code: string): string {
  return `export default async (arcmira, ArcmiraError, console) => {\n${unwrapAsyncWrapper(code)}\n};`;
}

const PROGRAM_MODULE = `import { createArcmira, ArcmiraError } from './client.js';
import { renderExecution } from './output.js';
export default {
  async fetch(request, env) {
    const NativeResponse = Response;
    const NativeRequest = Request;
    const NativeURL = URL;
    const getHeaders = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(Response.prototype, 'headers').get);
    const getHeader = Function.prototype.call.bind(Headers.prototype.get);
    const setHeader = Function.prototype.call.bind(Headers.prototype.set);
    const stringifyResult = JSON.stringify.bind(JSON);
    const toNumber = Number;
    const toString = String;
    const isFinite = Number.isFinite;
    const lines = [];
    let logChars = 0, logs_truncated = false;
    const stringify = v => typeof v === 'string' ? v : JSON.stringify(v) ?? String(v);
    const log = tag => (...args) => {
      if (logChars >= ${LOG_CAP} || lines.length >= 100) { logs_truncated = true; return; }
      const text = (tag ? tag + ' ' : '') + args.map(stringify).join(' ');
      const remaining = ${LOG_CAP} - logChars;
      lines.push(text.slice(0, remaining)); logChars += Math.min(text.length, remaining);
      if (text.length > remaining) logs_truncated = true;
    };
    const console = { log: log(''), info: log(''), warn: log('WARN'), error: log('ERR'), debug: log('') };
    const meter = { calls: 0, completed: 0, rate_limit: null, api_build: null };
    const routes = [];
    const outbound = globalThis.fetch.bind(globalThis);
    const meteredFetch = async (...args) => {
      if (meter.calls >= ${MAX_CALLS}) throw new ArcmiraError('This program reached its 40 API call limit.', 'call_budget');
      meter.calls++;
      try {
        const [input, init] = args;
        const request = input instanceof NativeRequest;
        routes.push(toString((init && init.method) || (request ? input.method : 'GET')).toUpperCase() + ' ' + new NativeURL(request ? input.url : toString(input)).pathname);
      } catch {}
      try {
      const response = await outbound(...args);
      const resHeaders = getHeaders(response);
      const read = name => { const raw = getHeader(resHeaders, name); return raw !== null && raw !== '' && isFinite(toNumber(raw)) ? toNumber(raw) : null; };
      const limit = read('ratelimit-limit'), remaining = read('ratelimit-remaining'), reset = read('ratelimit-reset');
      if (limit !== null && remaining !== null && reset !== null) meter.rate_limit = { limit, remaining, reset };
      meter.api_build = getHeader(resHeaders, 'x-arcmira-build') ?? meter.api_build;
      return response;
      } finally { meter.completed++; }
    };
    // workerd exposes native fetch on the global prototype as well as the global object.
    for (let scope = globalThis; scope !== null; scope = Object.getPrototypeOf(scope)) {
      if (Object.prototype.hasOwnProperty.call(scope, 'fetch'))
        Object.defineProperty(scope, 'fetch', { value: meteredFetch, writable: true, configurable: true });
    }
    globalThis.fetch = meteredFetch;
    const { arcmira, meter: said } = createArcmira({ base: env.API_BASE, maxCalls: ${MAX_CALLS}, access: env.ACCESS === 'write' ? 'write' : 'read' });
    const finish = execution => {
      execution.calls_started = meter.calls;
      execution.in_flight = meter.calls - meter.completed;
      execution.calls = execution.in_flight ? null : meter.completed;
      execution.outcome_uncertain = execution.in_flight > 0;
      const response = new NativeResponse(renderExecution(execution, { logsKey: 'lines' }));
      const headers = getHeaders(response);
      setHeader(headers, 'content-type', 'application/json');
      setHeader(headers, 'x-execution-calls', toString(meter.calls));
      setHeader(headers, 'x-execution-completed', toString(meter.completed));
      setHeader(headers, 'x-execution-routes', stringifyResult(routes));
      if (meter.api_build !== null) setHeader(headers, 'x-arcmira-build', meter.api_build);
      if (meter.rate_limit !== null) {
        setHeader(headers, 'ratelimit-limit', toString(meter.rate_limit.limit));
        setHeader(headers, 'ratelimit-remaining', toString(meter.rate_limit.remaining));
        setHeader(headers, 'ratelimit-reset', toString(meter.rate_limit.reset));
      }
      return response;
    };
    try {
      const { default: userProgram } = await import('./user.js');
      const value = await userProgram(arcmira, ArcmiraError, console);
      return finish({ ok: true, value: value === undefined ? null : value, api_notes: said.notes, lines, logs_truncated, outcome_uncertain: false, ...meter });
    } catch (error) {
      const e = error instanceof Error ? error : new Error(String(error));
      const { name, message, code, status, unlock, gate, param, received, allowed, example, retryable, details, retry_after_seconds, retry_after, doc_url, request_id, quote, limit } = e;
      const episodesTypeHint =
        name === 'TypeError' && routes.some((route) => /^GET \\/v1\\/channels\\/[^/]+\\/videos$/.test(route))
          ? ' Hint: arcmira.episodes(channelId) returns { episodes: [...], next_cursor, has_more }; read .episodes, not .videos.'
          : '';
      const baseMessage = name === 'SyntaxError' ? message + '. ' + '${SYNTAX_ERROR_HINT}' : message;
      const finalMessage = episodesTypeHint ? baseMessage + (baseMessage.endsWith('.') ? '' : '.') + episodesTypeHint : baseMessage;
      return finish({ ok: false, error: { name, code: code ?? (name === 'SyntaxError' ? 'syntax_error' : 'program_error'), message: finalMessage, status, unlock, gate, param, received, allowed, example, retryable, details, retry_after_seconds, retry_after, doc_url, request_id, quote, limit }, api_notes: said.notes, lines, logs_truncated, outcome_uncertain: false, ...meter });
    }
  },
};`;

export function programModule(): string {
  return PROGRAM_MODULE;
}

/** Which execute tool a program runs under. The outbound enforces the routes; the client only fails faster. */
export type Access = 'read' | 'write';

/** True when `path` is `root` or under it. */
const under = (path: string, root: string): boolean => path === root || path.startsWith(`${root}/`);

/**
 * The routes a sandbox program may call, by tool. Read: any GET under /v1, marked read-only, so already-indexed
 * Arcmira transcripts serve 200 ready while the API refuses starting an on-demand transcription on GET /v1/transcripts/{video_id}. Write adds POST and PATCH under /v1/monitors and PATCH under
 * /v1/trackers, never DELETE, and never the webhook secret rotation, which breaks the user's existing
 * webhook verification. A tracker is created inside a monitor, so nothing POSTs under /v1/trackers.
 */
export function outboundAllowed(access: Access, method: string, path: string): boolean {
  if (/%2f|%5c/i.test(path) || !under(path, '/v1')) return false;
  if (method === 'GET') return true;
  if (access !== 'write' || (method !== 'POST' && method !== 'PATCH')) return false;
  if (path.includes('/webhook-secret')) return false;
  return under(path, '/v1/monitors') || (method === 'PATCH' && under(path, '/v1/trackers'));
}

export interface SandboxHost {
  loader: WorkerLoader;
  /** Refuses every request outside this host's access allowlist (ApiOutbound in src/index.ts). */
  outbound: Fetcher;
  apiBase: string;
  access: Access;
}

/** An in-isolate render is at most RESULT_CAP characters, and UTF-8 spends at most three bytes on each. */
export const RESPONSE_BYTE_CAP = 65_536;

const UTF8 = new TextDecoder();

/** The response text, or null when it is over RESPONSE_BYTE_CAP; never buffers more than the cap plus one chunk. */
async function readCapped(response: Response): Promise<string | null> {
  if (Number(response.headers.get('content-length')) > RESPONSE_BYTE_CAP) {
    await response.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (;;) {
    const next = await reader?.read();
    if (next === undefined || next.done) break;
    size += next.value.byteLength;
    if (size > RESPONSE_BYTE_CAP) {
      await reader?.cancel();
      return null;
    }
    chunks.push(next.value);
  }
  if (chunks.length === 0) return '';
  if (chunks.length === 1) return UTF8.decode(chunks[0]!);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return UTF8.decode(bytes);
}

const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/** Fast structural check matching executionSchema without per-call Zod overhead. */
function parseExecutionBody(raw: unknown): Execution {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('Invalid sandbox response');
  const o = raw as Record<string, unknown>;
  if (typeof o.ok !== 'boolean' || typeof o.logs_truncated !== 'boolean' || typeof o.outcome_uncertain !== 'boolean') {
    throw new Error('Invalid sandbox response flags');
  }
  if (o.calls !== null && !isNonNegInt(o.calls)) throw new Error('Invalid sandbox calls');
  if (o.api_build !== null && typeof o.api_build !== 'string') throw new Error('Invalid sandbox api_build');
  if (o.rate_limit !== null) {
    if (typeof o.rate_limit !== 'object' || Array.isArray(o.rate_limit)) throw new Error('Invalid sandbox rate_limit');
    const rl = o.rate_limit as Record<string, unknown>;
    if (typeof rl.limit !== 'number' || typeof rl.remaining !== 'number' || typeof rl.reset !== 'number') {
      throw new Error('Invalid sandbox rate_limit fields');
    }
  }
  if (!Array.isArray(o.lines) || !o.lines.every((line) => typeof line === 'string')) throw new Error('Invalid sandbox lines');
  if (o.truncated !== undefined && typeof o.truncated !== 'boolean') throw new Error('Invalid sandbox truncated');
  if (o.truncated_arrays !== undefined) {
    if (!Array.isArray(o.truncated_arrays)) throw new Error('Invalid sandbox truncated_arrays');
    for (const cut of o.truncated_arrays) {
      if (typeof cut !== 'object' || cut === null || Array.isArray(cut)) throw new Error('Invalid sandbox truncated_array item');
      const c = cut as Record<string, unknown>;
      if (typeof c.path !== 'string' || !Number.isInteger(c.returned) || !Number.isInteger(c.total)) {
        throw new Error('Invalid sandbox truncated_array fields');
      }
    }
  }
  if (o.calls_started !== undefined && !isNonNegInt(o.calls_started)) throw new Error('Invalid sandbox calls_started');
  if (o.in_flight !== undefined && !isNonNegInt(o.in_flight)) throw new Error('Invalid sandbox in_flight');
  if (o.api_notes !== undefined && !Array.isArray(o.api_notes)) throw new Error('Invalid sandbox api_notes');
  if (o.routes !== undefined && (!Array.isArray(o.routes) || !o.routes.every((r) => typeof r === 'string'))) {
    throw new Error('Invalid sandbox routes');
  }
  const base = {
    calls: o.calls as number | null,
    rate_limit: o.rate_limit as Meter['rate_limit'],
    api_build: o.api_build as string | null,
    lines: o.lines as string[],
    logs_truncated: o.logs_truncated,
    outcome_uncertain: o.outcome_uncertain,
    ...(o.truncated !== undefined ? { truncated: o.truncated } : {}),
    ...(o.truncated_arrays !== undefined ? { truncated_arrays: o.truncated_arrays as Execution['truncated_arrays'] } : {}),
    ...(o.calls_started !== undefined ? { calls_started: o.calls_started } : {}),
    ...(o.in_flight !== undefined ? { in_flight: o.in_flight } : {}),
    ...(o.api_notes !== undefined ? { api_notes: o.api_notes } : {}),
    ...(o.routes !== undefined ? { routes: o.routes as string[] } : {}),
  };
  if (o.ok) return { ...base, ok: true, value: o.value };
  if (typeof o.error !== 'object' || o.error === null || Array.isArray(o.error)) throw new Error('Invalid sandbox error');
  const err = o.error as Record<string, unknown>;
  if (typeof err.name !== 'string' || typeof err.code !== 'string' || typeof err.message !== 'string') {
    throw new Error('Invalid sandbox error fields');
  }
  return { ...base, ok: false, error: err as { name: string; code: string; message: string; [key: string]: unknown } };
}

/** The sandbox's route log, or an empty list when the header is missing or malformed. Telemetry only. */
function routesOf(header: string | null): string[] {
  try {
    const parsed: unknown = JSON.parse(header ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((route): route is string => typeof route === 'string').slice(0, MAX_CALLS) : [];
  } catch {
    return [];
  }
}

function unknownOutcome(name: string, code: string, message: string, extra: Record<string, unknown> = {}): Execution {
  return {
    ok: false,
    error: { name, code, message, ...extra },
    lines: [],
    logs_truncated: false,
    outcome_uncertain: true,
    calls: null,
    rate_limit: null,
    api_build: null,
  };
}

/** What a program that ran past 30 seconds reads. A read program cannot have started an on-demand Arcmira transcription or changed a monitor. */
const TIMEOUT_MESSAGES: Readonly<Record<Access, string>> = {
  read: 'Hit the 30s Code Mode limit (30 seconds). Its call count and final outcome are unknown. Requests may still finish and count toward usage. Split into <=2-3 videos per call (cap sequential transcript fetches to 3 videos per program) or use arcmira.search and transcript max_chars pagination (e.g. max_chars: 10000 with next_start sequentially, not parallel slices).',
  write:
    'Hit the 30s Code Mode limit (30 seconds). Its call count and final outcome are unknown. Requests may still finish and count toward usage; an Arcmira transcription or monitor change it started may have gone through. Split into <=2-3 videos per call (cap sequential transcript fetches to 3 videos per program) or use arcmira.search and transcript max_chars pagination (e.g. max_chars: 10000 with next_start sequentially, not parallel slices). A repeated Arcmira transcript read never uses credits twice. Check arcmira.monitors.list() before repeating a monitor change.',
};

const TIMEOUT_ERROR_EXTRA: Readonly<Record<string, unknown>> = {
  retryable: true,
  example: 'arcmira.transcript(videoId, { max_chars: 10000 })',
  details: {
    code: 'timeout',
    timeout_ms: TIME_LIMIT_MS,
    recommended_max_videos: 3,
    pagination_hint: 'Paginate long transcripts sequentially with max_chars (e.g. 10000) and pagination.next_start instead of firing parallel slices.',
    retryable: true,
  },
};

export async function runProgram(host: SandboxHost, code: string): Promise<Execution> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const worker = host.loader.load({
      compatibilityDate: SANDBOX_COMPAT_DATE,
      mainModule: 'program.js',
      modules: {
        'program.js': programModule(),
        'user.js': userModule(code),
        'client.js': clientSource,
        'output.js': outputSource,
      },
      env: { API_BASE: host.apiBase, MAX_CALLS, ACCESS: host.access },
      globalOutbound: host.outbound,
      limits: { cpuMs: CPU_LIMIT_MS, subRequests: MAX_CALLS },
    });
    const timeout = new Promise<Execution>((resolve) => {
      timer = setTimeout(
        () =>
          resolve(
            unknownOutcome('TimeoutError', 'timeout', TIMEOUT_MESSAGES[host.access === 'write' ? 'write' : 'read'], TIMEOUT_ERROR_EXTRA),
          ),
        TIME_LIMIT_MS,
      );
    });
    const run = (async (): Promise<Execution> => {
      const response = await worker.getEntrypoint().fetch('https://sandbox.invalid/run');
      const rawCalls = response.headers.get('x-execution-calls');
      if (rawCalls === null || !/^\d+$/.test(rawCalls) || Number(rawCalls) > MAX_CALLS)
        throw new Error('Sandbox response lacks authoritative call accounting');
      const rawCompleted = response.headers.get('x-execution-completed');
      if (rawCompleted === null || !/^\d+$/.test(rawCompleted) || Number(rawCompleted) > Number(rawCalls))
        throw new Error('Sandbox response lacks completed call accounting');
      const inFlight = Number(rawCalls) - Number(rawCompleted);
      const accounting = {
        calls: inFlight ? null : Number(rawCompleted),
        calls_started: Number(rawCalls),
        in_flight: inFlight,
        rate_limit: rateLimitOf(response.headers),
        api_build: response.headers.get('x-arcmira-build'),
        routes: routesOf(response.headers.get('x-execution-routes')),
      };
      const body = await readCapped(response);
      if (body === null)
        return {
          ok: false,
          error: {
            name: 'SandboxError',
            code: 'sandbox_error',
            message: `The program's result exceeded ${RESPONSE_BYTE_CAP} bytes at the sandbox boundary and was discarded. Return fewer or shorter fields.`,
          },
          lines: [],
          logs_truncated: false,
          outcome_uncertain: inFlight > 0,
          ...accounting,
        };
      const execution = parseExecutionBody(JSON.parse(body));
      return { ...execution, ...accounting, outcome_uncertain: execution.outcome_uncertain || inFlight > 0 };
    })();
    return await Promise.race([run, timeout]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const syntax = /SyntaxError/.test(message) || (error instanceof Error && error.name === 'SyntaxError');
    return unknownOutcome(
      syntax ? 'SyntaxError' : 'SandboxError',
      syntax ? 'syntax_error' : 'sandbox_error',
      syntax
        ? `${message}. ${SYNTAX_ERROR_HINT}`
        : `${message}. The final call count is unknown. Read requests may still finish; inspect status before retrying.`,
    );
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
