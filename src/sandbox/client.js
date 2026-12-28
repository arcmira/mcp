/**
 * The arcmira client a program sees inside the execute sandbox. Plain JavaScript because the
 * dynamic Worker loads it as source text; the parent bundles this file as a Text module.
 * Methods mirror the arcmira CLI commands. Every filter takes verbatim ids; a name where an id
 * belongs throws id_required before any network call. fetch() inside the sandbox reaches only the
 * Arcmira API, through the parent's outbound proxy, which adds the caller's credential and refuses
 * every route outside the tool's allowlist. `access` is "read" (arcmira_execute_read) or "write"
 * (arcmira_execute_write); a write method in a read program throws write_tool_required before any
 * network call, and the outbound would refuse it anyway. The outbound marks every read program's
 * request read-only, and answers the API's refusal of an on-demand Arcmira transcript or translation as
 * write_tool_required.
 */

export const ENTITY_ID = /^ent_\d+$/;
export const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const DATE_BOUND = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2}))?$/;

export class ArcmiraError extends Error {
  constructor(message, code, extra = {}) {
    super(message);
    this.name = 'ArcmiraError';
    this.code = code;
    Object.assign(this, extra);
  }
}

function safeReceived(value) {
  if (value === undefined) return null;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
  if (typeof value === 'string') return value.length > 120 ? `${value.slice(0, 120)}...` : value;
  try {
    const json = JSON.stringify(value);
    if (json !== undefined && json.length <= 160) return JSON.parse(json);
    if (json !== undefined) return `${json.slice(0, 157)}...`;
  } catch {}
  return String(value).slice(0, 120);
}

function preflightError(message, code, spec = {}) {
  const fields = {
    ...(spec.param === undefined ? {} : { param: spec.param }),
    ...('received' in spec ? { received: safeReceived(spec.received) } : {}),
    ...(spec.allowed === undefined ? {} : { allowed: spec.allowed }),
    ...(spec.example === undefined ? {} : { example: spec.example }),
    retryable: false,
  };
  return new ArcmiraError(message, code, { ...fields, details: { code, ...fields } });
}

function needIntRange(value, param, min, max, example) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw preflightError(`${param} must be an integer from ${min} to ${max}, got ${JSON.stringify(value)}.`, 'invalid_request', {
      param,
      received: value,
      allowed: `${min}..${max}`,
      example,
    });
  }
  return value;
}

function needCursor(value, param, example) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim() === '' || value.length > 400) {
    throw preflightError(`${param} must be a non-empty cursor string from a previous next_cursor, got ${JSON.stringify(value)}.`, 'invalid_request', {
      param,
      received: value,
      allowed: 'non-empty string (next_cursor)',
      example,
    });
  }
  return value;
}

function needEntityId(value, param) {
  if (typeof value !== 'string' || !ENTITY_ID.test(value)) {
    throw preflightError(
      `${param} takes a verbatim entity id like ent_14, got ${JSON.stringify(value)}. Call arcmira.resolve("<name>") first and pass the .id of .best or .suggested; when it answers .ask, pick from ask.options.`,
      'id_required',
      { param, received: value, allowed: 'ent_<digits> (from arcmira.resolve)', example: 'ent_14' },
    );
  }
  return value;
}

function needChannelId(value, param) {
  if (typeof value !== 'string' || !CHANNEL_ID.test(value)) {
    throw preflightError(
      `${param} takes a verbatim YouTube channel id (UC plus 22 characters), got ${JSON.stringify(value)}. Call arcmira.resolve("<show name>", { type: "channel" }) first and pass the .youtube_channel_id of .best or .suggested.`,
      'id_required',
      { param, received: value, allowed: 'UC + 22 characters (from arcmira.resolve(name, { type: "channel" }))', example: 'UC-DRzaGnL_vtBUpCFH5M0tg' },
    );
  }
  return value;
}

export function videoIdOf(input) {
  if (typeof input === 'string' && VIDEO_ID.test(input)) return input;
  try {
    const url = new URL(input);
    const v = url.searchParams.get('v');
    if (v && VIDEO_ID.test(v)) return v;
    const last = url.pathname.split('/').filter(Boolean).pop() ?? '';
    if (VIDEO_ID.test(last)) return last;
  } catch {}
  throw preflightError(
    `${JSON.stringify(input)} is not a YouTube video id or URL. Pass the 11-character id or the watch URL; arcmira.episodes(channelId) lists video_id per episode.`,
    'invalid_video',
    { param: 'video', received: input, allowed: '11-character YouTube video id or youtube.com/youtu.be URL', example: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' },
  );
}

function list(values, check, param, max) {
  if (values === undefined || values === null) return undefined;
  const arr = Array.isArray(values) ? values : [values];
  if (arr.length > max) {
    throw preflightError(`${param} takes at most ${max} ids; split the call.`, 'too_many', {
      param,
      received: arr.length,
      allowed: `1..${max} ids`,
      example: `Split ${param} into calls of at most ${max} ids`,
    });
  }
  return arr.map((v) => check(v, param)).join(',');
}

/** One bound of a half-open window [after, before), sent as written: an ISO date or a datetime with offset, read in UTC. */
function bound(value, param) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !DATE_BOUND.test(value)) {
    throw preflightError(`${param} takes an ISO date like 2026-08-01 (or a datetime with offset); use arcmira.today() or arcmira.daysAgo(n).`, 'invalid_date', {
      param,
      received: value,
      allowed: 'YYYY-MM-DD or ISO-8601 datetime with timezone',
      example: '2026-08-01',
    });
  }
  const parsed = Date.parse(value);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (Number.isNaN(parsed) || (dateOnly && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)) {
    throw preflightError(`${param} is not a valid calendar date: ${JSON.stringify(value)}. Use an ISO date like 2026-08-01 or arcmira.daysAgo(n).`, 'invalid_date', {
      param,
      received: value,
      allowed: 'valid ISO calendar date YYYY-MM-DD',
      example: '2026-08-01',
    });
  }
  return value;
}

function dateWindow(after, before, afterParam = 'after', beforeParam = 'before') {
  const afterBound = bound(after, afterParam);
  const beforeBound = bound(before, beforeParam);
  if (afterBound !== undefined && beforeBound !== undefined) {
    const aMs = Date.parse(afterBound);
    const bMs = Date.parse(beforeBound);
    if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs >= bMs) {
      throw preflightError(`${afterParam} (${afterBound}) must be earlier than ${beforeParam} (${beforeBound}); date windows are half-open [after, before).`, 'invalid_date', {
        param: afterParam,
        received: { [afterParam]: afterBound, [beforeParam]: beforeBound },
        allowed: 'after < before (ISO dates)',
        example: '{ after: "2026-08-01", before: "2026-09-01" }',
      });
    }
  }
  return { after: afterBound, before: beforeBound };
}

const ALLOWED_OPTIONS_CACHE = new Map();

function allowedOptionsFor(signature) {
  let entry = ALLOWED_OPTIONS_CACHE.get(signature);
  if (entry === undefined) {
    const allowed = new Set();
    const allowedList = [];
    for (const m of signature.matchAll(/\{([^}]*)\}/g)) {
      for (const raw of m[1].split(',')) {
        const key = raw.trim().replace(/\?$/, '');
        if (key) {
          allowed.add(key);
          allowedList.push(key);
        }
      }
    }
    entry = { allowed, allowedList };
    ALLOWED_OPTIONS_CACHE.set(signature, entry);
  }
  return entry;
}

/** The options object of a call, refusing any key the signature does not name: a misspelled after or before would otherwise drop the window silently. */
function needOptions(method, value, signature) {
  if (value === undefined) return {};
  const { allowed, allowedList } = allowedOptionsFor(signature);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw preflightError(`arcmira.${method} takes one options object, got ${JSON.stringify(value)}. Call it as ${signature}.`, 'invalid_request', {
      param: 'options',
      received: value,
      allowed: allowedList,
      example: signature,
    });
  }
  let unknown;
  for (const key in value) {
    if (Object.prototype.hasOwnProperty.call(value, key) && !allowed.has(key)) {
      (unknown ??= []).push(key);
    }
  }
  if (unknown !== undefined) {
    throw preflightError(`arcmira.${method} does not take ${unknown.join(', ')}. Call it as ${signature}.`, 'invalid_request', {
      param: unknown[0],
      received: unknown.length === 1 ? unknown[0] : unknown,
      allowed: allowedList,
      example: signature,
    });
  }
  return value;
}

/** Arcmira transcript reads stop waiting this long after the program starts, so the last read still fits inside the 30-second execute limit. */
const MAX_WAIT_SECONDS = 22;
/** With less left than this, a pending Arcmira transcript read returns instead of sleeping for one more read. */
const MIN_LAST_WAIT_MS = 5_000;
const TERMINAL = new Set(['failed', 'refunded']);
const TERMINAL_QUOTA_CODES = new Set(['quota_exceeded', 'spend_limit_exceeded', 'daily_video_cap_exceeded']);
/** Soft budget thresholds for transcript loops so agents receive non-fatal guidance before hitting the 30s limit or rate limits. */
const SOFT_TRANSCRIPT_VIDEO_CAP = 3;
const SOFT_TRANSCRIPT_PARALLEL_CAP = 3;
const SOFT_TRANSCRIPT_ELAPSED_MS = 20_000;
const FAILED_NOTE = 'The Arcmira transcript was not produced; job.error or last_attempt.error says why. arcmira.transcript(video, { quality: "arcmira", retry: true }) in arcmira_execute_write starts a new transcription and uses credits again; send it only when the user asks for another attempt.';
const RETIRED_TRANSCRIPT = 'arcmira.prepare and arcmira.wait are gone: arcmira.transcript(video, { quality: "arcmira" }) returns the lines. When the video is not indexed yet, that read runs in arcmira_execute_write and uses credits from the account\'s plan, then its on-demand budget.';

/** recommendations kind to /v1 class; all sends no class. */
const KINDS = { sponsored: 'sponsored', organic: 'organic', mention: 'mention', all: undefined };
const APPEARANCE_FILTER = new Map([['both', undefined], ['mentions', 'false'], ['appearances', 'true']]);
const FREQUENCIES = new Set(['realtime', 'hourly', 'daily', 'weekly']);
const PERSON_MATCH_MODES = new Set(['mentions', 'appearances', 'both']);
const RESOLVE_TYPES = new Set(['person', 'organization', 'product', 'topic', 'channel']);
const SEARCH_KINDS = new Set(['sponsored', 'organic', 'mention']);
const SEARCH_SOURCES = ['arcmira', 'creator_captions', 'third_party_quick'];
const SEARCH_SOURCE_ALIASES = new Map([
  ['arcmira', 'arcmira'],
  ['arcmira_premium', 'arcmira'],
  ['creator_captions', 'creator_captions'],
  ['third_party_quick', 'third_party_quick'],
]);
const SPONSOR_STATUSES = new Set(['active', 'lapsed', 'ended', 'uncertain']);
const TRANSCRIPT_QUALITIES = ['arcmira', 'youtube'];
const TRANSCRIPT_QUALITY_ALIASES = new Map([
  ['arcmira', 'arcmira'],
  ['youtube', 'youtube'],
  ['premium', 'arcmira'],
  ['captions', 'youtube'],
]);
const TRANSCRIPT_FIELDS = new Set(['full', 'compact']);
/** The monitor fields POST /v1/monitors takes, by their /v1 names; PATCH also takes paused. */
const MONITOR_FIELDS = ['name', 'notify_frequency', 'notify_emails', 'notify_slack', 'slack_integration_id', 'slack_channel_id', 'notify_webhook', 'webhook_url', 'digest_day', 'digest_time'];
const MONITOR_UPDATE_FIELDS = [...MONITOR_FIELDS, 'paused'];
/** POST /v1/monitors alone also takes trackers_needed: the trackers the monitor is made to hold, 1 to 90. */
const MONITOR_CREATE_FIELDS = [...MONITOR_FIELDS, 'trackers_needed'];
/** The distinct API notes one program records; the result keeps a few of them (apiNotes in src/output.ts). */
const MAX_API_NOTES = 40;
/** The entity types a monitor follows by exact name; org is accepted for organization. */
const TRACKER_TYPES = new Set(['person', 'organization', 'org', 'product', 'topic', 'channel']);
/** POST /v1/monitors/{id}/entities takes at most this many ids per call. */
const MAX_ENTITY_IDS = 90;

function needMonitorId(value) {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 100) {
    throw preflightError(`A monitor id is the .id of a row from arcmira.monitors.list(), got ${JSON.stringify(value)}. Never pass a monitor name.`, 'id_required', {
      param: 'monitorId',
      received: value,
      allowed: 'monitor .id from arcmira.monitors.list()',
      example: 'mon_1',
    });
  }
  return encodeURIComponent(value);
}

const MONITOR_SIGNATURES = new Map([
  ['monitors.create', `arcmira.monitors.create({ ${MONITOR_CREATE_FIELDS.map((k) => `${k}?`).join(', ')} })`],
  ['monitors.update', `arcmira.monitors.update({ ${MONITOR_UPDATE_FIELDS.map((k) => `${k}?`).join(', ')} })`],
]);

function monitorFields(method, value, allowed) {
  const signature = MONITOR_SIGNATURES.get(method) ?? `arcmira.${method}({ ${allowed.map((k) => `${k}?`).join(', ')} })`;
  const fields = needOptions(method, value, signature);
  if (fields.name !== undefined && (typeof fields.name !== 'string' || fields.name.trim() === '' || fields.name.trim().length > 100)) {
    throw preflightError(`arcmira.${method} name must be 1 to 100 characters, got ${JSON.stringify(fields.name)}.`, 'invalid_request', {
      param: 'name',
      received: fields.name,
      allowed: 'string (1..100 characters)',
      example: 'Competitors',
    });
  }
  if (fields.notify_frequency !== undefined && !FREQUENCIES.has(fields.notify_frequency)) {
    throw preflightError('notify_frequency is realtime (as it happens), hourly, daily or weekly (digest).', 'invalid_request', {
      param: 'notify_frequency',
      received: fields.notify_frequency,
      allowed: [...FREQUENCIES],
      example: 'daily',
    });
  }
  if (fields.trackers_needed !== undefined) {
    needIntRange(fields.trackers_needed, 'trackers_needed', 1, MAX_ENTITY_IDS, `arcmira.${method}({ name: "Watch", notify_frequency: "daily", trackers_needed: 1 })`);
  }
  if (fields.notify_emails !== undefined && (!Array.isArray(fields.notify_emails) || fields.notify_emails.some((email) => typeof email !== 'string' || email.trim() === ''))) {
    throw preflightError('notify_emails must be an array of email strings.', 'invalid_request', {
      param: 'notify_emails',
      received: fields.notify_emails,
      allowed: 'string[]',
      example: '["alerts@example.com"]',
    });
  }
  for (const flag of ['paused', 'notify_slack', 'notify_webhook']) {
    if (fields[flag] !== undefined && typeof fields[flag] !== 'boolean') {
      throw preflightError(`${flag} must be a boolean, got ${JSON.stringify(fields[flag])}.`, 'invalid_request', {
        param: flag,
        received: fields[flag],
        allowed: [true, false],
        example: `{ ${flag}: true }`,
      });
    }
  }
  const out = {};
  for (const key in fields) {
    if (Object.prototype.hasOwnProperty.call(fields, key) && fields[key] !== undefined) out[key] = fields[key];
  }
  return out;
}

/**
 * @param {{ base: string, fetch?: typeof fetch, maxCalls?: number, now?: () => Date, sleep?: (ms: number) => Promise<void>, onCall?: (call: object) => void, access?: 'read' | 'write', idempotencyKey?: () => string }} options
 */
export function createArcmira({ base, fetch: doFetch = globalThis.fetch, maxCalls = 40, now = () => new Date(), sleep = (ms) => new Promise((done) => setTimeout(done, ms)), onCall, access = 'read', idempotencyKey = () => crypto.randomUUID() }) {
  const root = base.replace(/\/$/, '');
  const startedAt = now().getTime();
  const waitUntil = startedAt + MAX_WAIT_SECONDS * 1000;
  const meter = { calls: 0, rate_limit: null, api_build: null, notes: [] };
  const transcriptVideos = new Set();
  let transcriptInFlight = 0;
  let transcriptPeakInFlight = 0;

  /**
   * Records what the API said about a read, whatever the program returns: the note of a 2xx or error body and any
   * suggested_monitor beside it. A repeated note is recorded once; a suggested_monitor that comes with it joins it.
   */
  function remember(path, body) {
    const note = [body?.note, body?.error?.note].find((text) => typeof text === 'string' && text.trim() !== '');
    const suggested = body?.suggested_monitor;
    const suggestion = suggested !== null && typeof suggested === 'object' && !Array.isArray(suggested) ? suggested : undefined;
    if (note === undefined && suggestion === undefined) return;
    const same = note === undefined ? undefined : meter.notes.find((kept) => kept.note === note);
    if (same) {
      if (suggestion && !same.suggested_monitor) same.suggested_monitor = suggestion;
      return;
    }
    if (meter.notes.length >= MAX_API_NOTES) return;
    meter.notes.push({ path, ...(note === undefined ? {} : { note }), ...(suggestion ? { suggested_monitor: suggestion } : {}) });
  }

  /**
   * The parsed body and headers of one v1 request; a non-2xx answer throws ArcmiraError. A body
   * makes it a POST (or `method`), sent as JSON with a fresh Idempotency-Key.
   */
  async function call(path, query = {}, send) {
    if (meter.calls >= maxCalls) {
      throw new ArcmiraError(`This program made ${maxCalls} API calls, the cap for one execute. Narrow the query (fewer names, a tighter window) or split the work across programs.`, 'call_budget');
    }
    meter.calls += 1;
    const url = new URL(root + path);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === '') continue;
      url.searchParams.set(k, String(v));
    }
    const started = Date.now();
    const res = await doFetch(
      url.toString(),
      send
        ? { method: send.method ?? 'POST', redirect: 'manual', headers: { accept: 'application/json', 'content-type': 'application/json', 'idempotency-key': idempotencyKey() }, body: JSON.stringify(send.body) }
        : { redirect: 'manual', headers: { accept: 'application/json' } },
    );
    const body = await res.json().catch(() => null);
    const limitRaw = res.headers.get('ratelimit-limit');
    if (limitRaw !== null) {
      const limit = Number(limitRaw);
      const remaining = Number(res.headers.get('ratelimit-remaining'));
      const reset = Number(res.headers.get('ratelimit-reset'));
      if (Number.isFinite(limit) && Number.isFinite(remaining) && Number.isFinite(reset)) {
        meter.rate_limit = { limit, remaining, reset };
      }
    }
    meter.api_build = res.headers.get('x-arcmira-build') ?? meter.api_build;
    onCall?.({ method: send ? (send.method ?? 'POST') : 'GET', path, query, body: send?.body, status: res.status, ms: Date.now() - started });
    remember(path, body);
    if (res.ok && body) return { body, headers: res.headers };
    const err = body?.error ?? {};
    const code = err.code ?? 'http_error';
    const rawMessage = err.message ?? `HTTP ${res.status}`;
    const isTerminalQuota = TERMINAL_QUOTA_CODES.has(code);
    let message = rawMessage;
    if (isTerminalQuota && !rawMessage.includes('Stop retrying')) {
      const stopDirective =
        code === 'daily_video_cap_exceeded' && !err.unlock?.url && /enterprise@arcmira\.com/i.test(rawMessage)
          ? 'Stop retrying this read. Stop calling tools and share the reset time and contact details from this message with the user.'
          : 'Stop retrying this read. Stop calling tools and present unlock.url verbatim to the user.';
      message = `${rawMessage} ${stopDirective}`;
    } else if (code === 'rate_limited' && path.startsWith('/v1/transcripts/') && !rawMessage.includes('next_start')) {
      message = `${rawMessage} Cap transcript fetches to <=2-3 videos per call; for long transcripts paginate sequentially with max_chars (e.g. 10000) and next_start instead of firing parallel slices.`;
    }
    throw new ArcmiraError(message, code, {
      status: res.status,
      unlock: err.unlock,
      gate: err.gate,
      param: err.param,
      ...(isTerminalQuota ? { retryable: false } : typeof err.retryable === 'boolean' ? { retryable: err.retryable } : {}),
      retry_after_seconds: err.retry_after_seconds,
      retry_after: res.headers.get('retry-after'),
      doc_url: err.doc_url,
      request_id: err.request_id,
      quote: err.details?.quote,
      limit: err.details?.limit,
    });
  }

  async function get(path, query = {}) {
    return (await call(path, query)).body;
  }

  async function write(method, path, body, verb = 'POST') {
    if (access !== 'write') {
      throw new ArcmiraError(`arcmira.${method} changes the account. Run it in arcmira_execute_write; arcmira_execute_read only reads.`, 'write_tool_required');
    }
    return (await call(path, {}, { method: verb, body })).body;
  }

  const arcmira = {
    today() {
      return now().toISOString().slice(0, 10);
    },
    daysAgo(n) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) {
        throw preflightError('daysAgo takes a non-negative number of days', 'invalid_date', {
          param: 'days',
          received: n,
          allowed: 'number >= 0',
          example: 'arcmira.daysAgo(30)',
        });
      }
      return new Date(now().getTime() - n * 86_400_000).toISOString().slice(0, 10);
    },
    async resolve(name, options) {
      // Agents often write resolve({ name, context }) by analogy with search; take that shape too.
      const named = typeof name === 'object' && name !== null && !Array.isArray(name);
      const { name: q = name, type, context, limit = 8 } = named
        ? needOptions('resolve', name, 'arcmira.resolve({ name, type?, context?, limit? })')
        : needOptions('resolve', options, 'arcmira.resolve(name, { type?, context?, limit? })');
      if (typeof q !== 'string' || q.trim().length < 2) {
        throw preflightError('resolve takes a name of 2 or more characters: arcmira.resolve("Ramp", { context })', 'invalid_name', {
          param: 'name',
          received: q,
          allowed: 'string with 2 or more characters',
          example: 'arcmira.resolve("Ramp", { context: "fintech company" })',
        });
      }
      if (type !== undefined && !RESOLVE_TYPES.has(type)) {
        throw preflightError(`type must be person, organization, product, topic or channel, got ${JSON.stringify(type)}.`, 'invalid_request', {
          param: 'type',
          received: type,
          allowed: [...RESOLVE_TYPES],
          example: 'arcmira.resolve("TBPN", { type: "channel" })',
        });
      }
      if (context !== undefined && typeof context !== 'string') {
        throw preflightError('context takes the user\'s own words about the name, as one string', 'invalid_request', {
          param: 'context',
          received: context,
          allowed: 'string',
          example: 'arcmira.resolve("Sam", { context: "the podcast host" })',
        });
      }
      needIntRange(limit, 'limit', 1, 15, 'arcmira.resolve("Ramp", { limit: 8 })');
      const body = await get('/v1/entities/resolve', { q, type, context, limit });
      // "Ramp fintech company" finds nothing where "Ramp" with that context finds the company.
      const describedInName = body.confidence === 'none' && context === undefined && /\s/.test(q.trim());
      const note = describedInName
        ? `No match for "${q}". If some of those words describe the name rather than spell it, resolve again with only the name and the description as context, like arcmira.resolve("Ramp", { context: "fintech company" }), before asking the user.`
        : body.note;
      return { query: body.query, context: body.context, confidence: body.confidence, best: body.best, suggested: body.suggested, ask: body.ask, candidates: body.candidates, note };
    },
    async search(options) {
      const searchSignature = 'arcmira.search({ query?, channelIds?, channel?, about?, entityIds?, speakerIds?, kind?, after?, before?, published_after?, published_before?, source?, limit? })';
      if (options !== null && typeof options === 'object' && !Array.isArray(options)) {
        const keys = Object.keys(options);
        const videoKey = keys.find((key) => ['video', 'videoId', 'videoUrl'].includes(key));
        if (videoKey) {
          throw preflightError(
            'arcmira.search does not read one video. For a single-video transcript, call arcmira.transcript(videoIdOrUrl, { max_chars }); for catalog mentions, call arcmira.occurrences({ videoIds }).',
            'invalid_request',
            {
              param: videoKey,
              received: options[videoKey],
              allowed: ['query', 'channelIds', 'channel', 'about', 'entityIds', 'speakerIds', 'kind', 'after', 'before', 'published_after', 'published_before', 'source', 'limit'],
              example: 'arcmira.transcript("dQw4w9WgXcQ", { max_chars: 10000 })',
            },
          );
        }
        const rangeKey = keys.find((key) => ['start', 'end'].includes(key));
        if (rangeKey) {
          throw preflightError(
            'arcmira.search does not take start or end. Use after and before ISO dates, for example arcmira.daysAgo(n).',
            'invalid_request',
            {
              param: rangeKey,
              received: options[rangeKey],
              allowed: ['after', 'before', 'published_after', 'published_before'],
              example: 'arcmira.search({ query: "AI agents", after: arcmira.daysAgo(30) })',
            },
          );
        }
      }
      const { query, channelIds, channel, about, entityIds, speakerIds, kind, after, before, published_after, published_before, source, limit = 5 } = needOptions('search', options, searchSignature);
      if (query !== undefined && typeof query !== 'string') {
        throw preflightError('search query must be a string of 2 or more characters, or omit it with a channelIds, about, entityIds or speakerIds filter', 'invalid_query', {
          param: 'query',
          received: query,
          allowed: 'string (2+ chars) or omitted with channelIds/about/entityIds/speakerIds',
          example: 'arcmira.search({ query: "AI agents", limit: 5 })',
        });
      }
      const q = typeof query === 'string' ? query.trim() : '';
      const channelValues = channelIds === undefined ? channel : channel === undefined ? channelIds : [...new Set([...(Array.isArray(channelIds) ? channelIds : [channelIds]), ...(Array.isArray(channel) ? channel : [channel])])];
      const channel_ids = list(channelValues, needChannelId, 'channelIds', 8);
      const aboutIds = list(about, needEntityId, 'about', 8);
      const entity_ids = list(entityIds, needEntityId, 'entityIds', 8);
      const by = list(speakerIds, needEntityId, 'speakerIds', 8);
      const hasScope = Boolean(channel_ids || aboutIds || entity_ids || by);
      if (q.length === 1 || (q.length === 0 && !hasScope)) {
        throw preflightError('search needs query (2 or more characters), or omit query with at least one channelIds, about, entityIds or speakerIds filter', 'invalid_query', {
          param: 'query',
          received: query,
          allowed: 'string (2+ chars) or omitted with channelIds/about/entityIds/speakerIds',
          example: 'arcmira.search({ query: "AI agents", channelIds: ["UC-DRzaGnL_vtBUpCFH5M0tg"], limit: 5 })',
        });
      }
      const kinds = kind === undefined ? undefined : Array.isArray(kind) ? kind : [kind];
      if (kinds?.some((k) => !SEARCH_KINDS.has(k))) {
        throw preflightError('kind is sponsored, organic or mention, or an array of them', 'invalid_kind', {
          param: 'kind',
          received: kind,
          allowed: [...SEARCH_KINDS],
          example: 'arcmira.search({ query: "Ramp", kind: ["sponsored", "organic"] })',
        });
      }
      const normalizedSource = source === undefined ? undefined : SEARCH_SOURCE_ALIASES.get(source);
      if (source !== undefined && normalizedSource === undefined) {
        throw preflightError(`source must be arcmira, creator_captions or third_party_quick, got ${JSON.stringify(source)}.`, 'invalid_request', {
          param: 'source',
          received: source,
          allowed: SEARCH_SOURCES,
          example: 'arcmira.search({ query: "AI agents", source: "arcmira" })',
        });
      }
      if (typeof limit === 'number' && Number.isInteger(limit) && limit > 20) {
        throw preflightError(
          `limit must be an integer from 1 to 20, got ${limit}. Rerun with limit: 20 (the maximum per search call), or narrow with after/before or filters.`,
          'invalid_request',
          {
            param: 'limit',
            received: limit,
            allowed: '1..20',
            example: 'arcmira.search({ query: "AI agents", limit: 20 })',
          },
        );
      }
      needIntRange(limit, 'limit', 1, 20, 'arcmira.search({ query: "AI agents", limit: 10 })');
      const hasAfter = after !== undefined && after !== null && after !== '';
      const hasPublishedAfter = published_after !== undefined && published_after !== null && published_after !== '';
      if (hasAfter && hasPublishedAfter && after !== published_after) {
        throw preflightError('after and published_after must match when both are provided.', 'invalid_request', {
          param: 'after',
          received: { after, published_after },
          allowed: 'pass after or published_after (YYYY-MM-DD)',
          example: 'arcmira.search({ query: "AI agents", after: "2026-08-01" })',
        });
      }
      const hasBefore = before !== undefined && before !== null && before !== '';
      const hasPublishedBefore = published_before !== undefined && published_before !== null && published_before !== '';
      if (hasBefore && hasPublishedBefore && before !== published_before) {
        throw preflightError('before and published_before must match when both are provided.', 'invalid_request', {
          param: 'before',
          received: { before, published_before },
          allowed: 'pass before or published_before (YYYY-MM-DD)',
          example: 'arcmira.search({ query: "AI agents", before: "2026-09-01" })',
        });
      }
      const effectiveAfter = hasAfter ? after : published_after;
      const effectiveBefore = hasBefore ? before : published_before;
      const window = dateWindow(
        effectiveAfter,
        effectiveBefore,
        hasAfter ? 'after' : 'published_after',
        hasBefore ? 'before' : 'published_before',
      );
      return get('/v1/search', {
        q: q || undefined,
        channel_ids,
        about: aboutIds,
        entity_ids,
        by,
        kind: kinds?.join(','),
        after: window.after,
        before: window.before,
        source: normalizedSource,
        limit,
      });
    },
    async mentions(options) {
      const { entityId, channelId, mode = 'both', after, before, limit = 10, cursor } = needOptions('mentions', options, 'arcmira.mentions({ entityId, channelId?, mode?, after?, before?, limit?, cursor? })');
      if (!APPEARANCE_FILTER.has(mode)) {
        throw preflightError('mode is both (default), mentions or appearances.', 'invalid_request', {
          param: 'mode',
          received: mode,
          allowed: [...APPEARANCE_FILTER.keys()],
          example: 'arcmira.mentions({ entityId: "ent_14", mode: "appearances" })',
        });
      }
      needIntRange(limit, 'limit', 1, 100, 'arcmira.mentions({ entityId: "ent_14", limit: 10 })');
      const window = dateWindow(after, before);
      return get('/v1/mentions', {
        entity_id: needEntityId(entityId, 'entityId'),
        channel_id: channelId === undefined ? undefined : needChannelId(channelId, 'channelId'),
        is_appearance: APPEARANCE_FILTER.get(mode),
        after: window.after,
        before: window.before,
        limit,
        cursor: needCursor(cursor, 'cursor', 'arcmira.mentions({ entityId: "ent_14", cursor: page.next_cursor })'),
      });
    },
    async momentum(entityId, options) {
      const { days } = needOptions('momentum', options, 'arcmira.momentum(entityId, { days? })');
      if (days !== undefined) needIntRange(days, 'days', 7, 365, 'arcmira.momentum("ent_14", { days: 30 })');
      return get(`/v1/entities/${needEntityId(entityId, 'entityId')}/momentum`, { days });
    },
    async sponsors(channelId, options) {
      const { minAdReads, status, limit } = needOptions('sponsors', options, 'arcmira.sponsors(channelId, { minAdReads?, status?, limit? })');
      if (minAdReads !== undefined) needIntRange(minAdReads, 'minAdReads', 1, 100, 'arcmira.sponsors("UC-DRzaGnL_vtBUpCFH5M0tg", { minAdReads: 3 })');
      if (status !== undefined && !SPONSOR_STATUSES.has(status)) {
        throw preflightError(`status must be active, lapsed, ended or uncertain, got ${JSON.stringify(status)}.`, 'invalid_request', {
          param: 'status',
          received: status,
          allowed: [...SPONSOR_STATUSES],
          example: 'arcmira.sponsors("UC-DRzaGnL_vtBUpCFH5M0tg", { status: "active" })',
        });
      }
      if (limit !== undefined) needIntRange(limit, 'limit', 1, 200, 'arcmira.sponsors("UC-DRzaGnL_vtBUpCFH5M0tg", { limit: 20 })');
      return get(`/v1/channels/${needChannelId(channelId, 'channelId')}/sponsors`, { min_ad_reads: minAdReads, status, limit });
    },
    async recommendations(entityId, options) {
      const named = typeof entityId === 'object' && entityId !== null && !Array.isArray(entityId);
      const signature = named
        ? 'arcmira.recommendations({ entityId, kind?, class?, channelId?, after?, before?, limit?, cursor? })'
        : 'arcmira.recommendations(entityId, { kind?, class?, channelId?, after?, before?, limit?, cursor? })';
      const fields = named ? needOptions('recommendations', entityId, signature) : needOptions('recommendations', options, signature);
      const { entityId: id = entityId, kind, class: classValue, channelId, after, before, limit = 10, cursor } = fields;
      if (kind !== undefined && classValue !== undefined && kind !== classValue) {
        throw preflightError('kind and class must match when both are provided.', 'invalid_request', {
          param: 'kind',
          received: { kind, class: classValue },
          allowed: Object.keys(KINDS),
          example: 'arcmira.recommendations("ent_14", { kind: "organic" })',
        });
      }
      const selectedKind = kind ?? classValue ?? 'all';
      if (!Object.hasOwn(KINDS, selectedKind)) {
        throw preflightError('kind (or class) is sponsored, organic, mention or all', 'invalid_kind', {
          param: kind !== undefined ? 'kind' : 'class',
          received: selectedKind,
          allowed: Object.keys(KINDS),
          example: 'arcmira.recommendations("ent_14", { kind: "sponsored" })',
        });
      }
      needIntRange(limit, 'limit', 1, 100, 'arcmira.recommendations("ent_14", { limit: 10 })');
      const window = dateWindow(after, before);
      return get('/v1/recommendations', {
        entity_id: needEntityId(id, 'entityId'),
        class: KINDS[selectedKind],
        channel_id: channelId === undefined ? undefined : needChannelId(channelId, 'channelId'),
        after: window.after,
        before: window.before,
        limit,
        cursor: needCursor(cursor, 'cursor', 'arcmira.recommendations("ent_14", { cursor: page.next_cursor })'),
      });
    },
    async episodes(channelId, options) {
      const { limit = 10, after, before, cursor } = needOptions('episodes', options, 'arcmira.episodes(channelId, { limit?, after?, before?, cursor? })');
      needIntRange(limit, 'limit', 1, 25, 'arcmira.episodes("UC-DRzaGnL_vtBUpCFH5M0tg", { limit: 10 })');
      const window = dateWindow(after, before);
      return get(`/v1/channels/${needChannelId(channelId, 'channelId')}/videos`, {
        limit,
        after: window.after,
        before: window.before,
        cursor: needCursor(cursor, 'cursor', 'arcmira.episodes("UC-DRzaGnL_vtBUpCFH5M0tg", { cursor: page.next_cursor })'),
      });
    },
    /**
     * One video's transcript. Omitting quality serves an indexed Arcmira transcript directly and falls back to YouTube
     * captions on unindexed videos without starting an async job. In arcmira_execute_write, quality: "arcmira" on an
     * unindexed video starts an on-demand transcription (credits from the plan, then on-demand within the account's
     * budget) and answers 202 with the job; the read repeats at Retry-After until MAX_WAIT_SECONDS into the program.
     * Repeated reads never use credits twice. A failed transcription is terminal (state failed or refunded, or that
     * job.state on a 202) until a read sends retry.
     */
    async transcript(video, options) {
      const named = typeof video === 'object' && video !== null && !Array.isArray(video);
      const signature = named
        ? 'arcmira.transcript({ video?, videoId?, quality?, language?, timestamps?, start?, end?, retry?, max_chars?, maxChars?, fields? })'
        : 'arcmira.transcript(video, { quality?, language?, timestamps?, start?, end?, retry?, max_chars?, maxChars?, fields? })';
      const opts = named ? needOptions('transcript', video, signature) : needOptions('transcript', options, signature);
      const { video: videoOpt, videoId, quality, language, timestamps, start, end, retry, max_chars: maxCharsSnake, maxChars, fields } = opts;
      if (named && videoOpt !== undefined && videoId !== undefined && videoOpt !== videoId) {
        throw preflightError('video and videoId must match when both are provided.', 'invalid_request', {
          param: 'video',
          received: { video: videoOpt, videoId },
          allowed: 'pass either video or videoId (11-char id or YouTube URL)',
          example: 'arcmira.transcript("dQw4w9WgXcQ", { max_chars: 10000 })',
        });
      }
      const normalizedQuality = quality === undefined ? undefined : TRANSCRIPT_QUALITY_ALIASES.get(quality);
      if (quality !== undefined && normalizedQuality === undefined) {
        throw preflightError(`quality must be arcmira or youtube, got ${JSON.stringify(quality)}.`, 'invalid_request', {
          param: 'quality',
          received: quality,
          allowed: TRANSCRIPT_QUALITIES,
          example: 'arcmira.transcript("dQw4w9WgXcQ", { quality: "arcmira" })',
        });
      }
      if (language !== undefined && (typeof language !== 'string' || language.trim().length < 2 || language.length > 60)) {
        throw preflightError(`language must be a language code like "en" or "es,en", got ${JSON.stringify(language)}.`, 'invalid_request', {
          param: 'language',
          received: language,
          allowed: 'string (2..60 characters, e.g. "en", "de,en", "asr")',
          example: 'arcmira.transcript("dQw4w9WgXcQ", { language: "en" })',
        });
      }
      if (timestamps !== undefined && typeof timestamps !== 'boolean') {
        throw preflightError(`timestamps must be a boolean, got ${JSON.stringify(timestamps)}.`, 'invalid_request', {
          param: 'timestamps',
          received: timestamps,
          allowed: [true, false],
          example: 'arcmira.transcript("dQw4w9WgXcQ", { timestamps: false })',
        });
      }
      if (retry !== undefined && typeof retry !== 'boolean') {
        throw preflightError(`retry must be a boolean, got ${JSON.stringify(retry)}.`, 'invalid_request', {
          param: 'retry',
          received: retry,
          allowed: [true, false],
          example: 'arcmira.transcript("dQw4w9WgXcQ", { quality: "arcmira", retry: true })',
        });
      }
      if (start !== undefined && (typeof start !== 'number' || !Number.isFinite(start) || start < 0)) {
        throw preflightError(`start must be a non-negative number of seconds, got ${JSON.stringify(start)}.`, 'invalid_request', {
          param: 'start',
          received: start,
          allowed: 'number >= 0 (seconds)',
          example: 'arcmira.transcript("dQw4w9WgXcQ", { start: 0, end: 120 })',
        });
      }
      if (end !== undefined && (typeof end !== 'number' || !Number.isFinite(end) || end <= 0)) {
        throw preflightError(`end must be a positive number of seconds, got ${JSON.stringify(end)}.`, 'invalid_request', {
          param: 'end',
          received: end,
          allowed: 'number > 0 and > start (seconds)',
          example: 'arcmira.transcript("dQw4w9WgXcQ", { start: 0, end: 120 })',
        });
      }
      if (start !== undefined && end !== undefined && end <= start) {
        throw preflightError(`end (${end}) must be greater than start (${start}).`, 'invalid_request', {
          param: 'end',
          received: { start, end },
          allowed: 'end > start (seconds)',
          example: 'arcmira.transcript("dQw4w9WgXcQ", { start: 60, end: 180 })',
        });
      }
      if (maxCharsSnake !== undefined && maxChars !== undefined && maxCharsSnake !== maxChars) {
        throw preflightError('max_chars and maxChars must match when both are provided.', 'invalid_request', {
          param: 'max_chars',
          received: { max_chars: maxCharsSnake, maxChars },
          allowed: '1000..100000',
          example: 'arcmira.transcript("dQw4w9WgXcQ", { max_chars: 10000 })',
        });
      }
      const max_chars = maxCharsSnake ?? maxChars;
      if (max_chars !== undefined) {
        needIntRange(max_chars, maxCharsSnake !== undefined ? 'max_chars' : 'maxChars', 1_000, 100_000, 'arcmira.transcript("dQw4w9WgXcQ", { max_chars: 10000 })');
      }
      if (fields !== undefined && !TRANSCRIPT_FIELDS.has(fields)) {
        throw preflightError('fields is full or compact.', 'invalid_request', {
          param: 'fields',
          received: fields,
          allowed: [...TRANSCRIPT_FIELDS],
          example: 'arcmira.transcript("dQw4w9WgXcQ", { fields: "compact" })',
        });
      }
      const id = videoIdOf(named ? (videoOpt ?? videoId) : video);
      const query = { quality: normalizedQuality, language, timestamps: timestamps === false ? 'false' : undefined, start, end, max_chars, fields };
      transcriptVideos.add(id);
      transcriptInFlight += 1;
      if (transcriptInFlight > transcriptPeakInFlight) transcriptPeakInFlight = transcriptInFlight;
      // retry transcribes again after a failure; only the first read sends it, so a job that fails mid-wait is not charged twice.
      let retrying = retry === true;
      let charge;
      try {
        for (;;) {
          const { body, headers } = await call(`/v1/transcripts/${id}`, retrying ? { ...query, retry: 'true' } : query);
          retrying = false;
          if (transcriptVideos.size > SOFT_TRANSCRIPT_VIDEO_CAP) {
            remember('/v1/transcripts', {
              note: 'Soft budget warning: this program fetched transcripts for more than 3 videos. Cap transcript fetches to <=2-3 videos per call to stay under the 30s Code Mode limit.',
            });
          }
          if (transcriptPeakInFlight > SOFT_TRANSCRIPT_PARALLEL_CAP) {
            remember('/v1/transcripts', {
              note: 'Soft budget warning: multiple parallel transcript slices ran at once. For long transcripts, paginate sequentially with max_chars (e.g. 10000) and pagination.next_start instead of firing parallel slices.',
            });
          }
          if (transcriptVideos.size >= 2 && now().getTime() - startedAt >= SOFT_TRANSCRIPT_ELAPSED_MS) {
            remember('/v1/transcripts', {
              note: 'Soft budget warning: approaching the 30s Code Mode limit across multiple transcript fetches. Return partial progress now and split remaining videos into <=2-3 videos per call.',
            });
          }
          if (normalizedQuality !== 'arcmira') return body;
          const failed = TERMINAL.has(body.state) ? body.state : TERMINAL.has(body.job?.state) ? body.job.state : null;
          if (failed) return { ...body, state: failed, note: FAILED_NOTE };
          charge = body.job?.charge ?? charge;
          if (body.state !== 'pending') return charge && !body.charge ? { ...body, charge } : body;
          const remaining = waitUntil - now().getTime();
          if (remaining < MIN_LAST_WAIT_MS) {
            const eta = Number.isFinite(body.job?.eta_seconds) ? body.job.eta_seconds : undefined;
            const left = eta === undefined ? '' : `, about ${Math.max(1, Math.round(eta / 60))} min left`;
            return { ...body, eta_seconds: eta, note: `Still transcribing${left}. The same read returns the lines once ready and never uses credits twice.` };
          }
          const poll = Number(headers.get('retry-after') ?? body.job?.next_poll_seconds);
          await sleep(Math.min((Number.isFinite(poll) ? Math.max(1, poll) : 10) * 1000, remaining));
        }
      } finally {
        transcriptInFlight -= 1;
      }
    },
    async occurrences(options) {
      const { channelIds, entityIds, videoIds, types, mode, after, before, limit = 20 } = needOptions('occurrences', options, 'arcmira.occurrences({ channelIds?, entityIds?, videoIds?, types?, mode?, after?, before?, limit? })');
      const channel_ids = list(channelIds, needChannelId, 'channelIds', 8);
      const entity_ids = list(entityIds, needEntityId, 'entityIds', 20);
      const video_ids = list(videoIds, (v) => videoIdOf(v), 'videoIds', 20);
      if (!channel_ids && !entity_ids && !video_ids) {
        throw preflightError('occurrences needs channelIds, entityIds or videoIds', 'invalid_request', {
          param: 'channelIds',
          received: null,
          allowed: 'at least one of channelIds, entityIds, or videoIds',
          example: 'arcmira.occurrences({ channelIds: ["UC-DRzaGnL_vtBUpCFH5M0tg"], limit: 20 })',
        });
      }
      const typeList = types === undefined ? undefined : Array.isArray(types) ? types : [types];
      if (typeList?.some((t) => !RESOLVE_TYPES.has(t))) {
        throw preflightError(`types must be person, organization, product, topic or channel, got ${JSON.stringify(types)}.`, 'invalid_request', {
          param: 'types',
          received: types,
          allowed: [...RESOLVE_TYPES],
          example: 'arcmira.occurrences({ channelIds: ["UC-DRzaGnL_vtBUpCFH5M0tg"], types: ["organization", "product"] })',
        });
      }
      if (mode !== undefined && !APPEARANCE_FILTER.has(mode)) {
        throw preflightError('mode is mentions (default), appearances or both.', 'invalid_request', {
          param: 'mode',
          received: mode,
          allowed: ['mentions', 'appearances', 'both'],
          example: 'arcmira.occurrences({ entityIds: ["ent_14"], mode: "appearances" })',
        });
      }
      needIntRange(limit, 'limit', 1, 40, 'arcmira.occurrences({ entityIds: ["ent_14"], limit: 20 })');
      const window = dateWindow(after, before);
      return get('/v1/mentions/counts', {
        channel_ids,
        entity_ids,
        video_ids,
        entity_types: typeList?.join(','),
        mode,
        after: window.after,
        before: window.before,
        limit,
      });
    },
    async price(video) {
      return get(`/v1/transcripts/${videoIdOf(video)}/quote`);
    },
    /** The old name of price, until the next release. */
    async quote(video) {
      return arcmira.price(video);
    },
    async prepare() {
      throw new ArcmiraError(RETIRED_TRANSCRIPT, 'method_retired');
    },
    async wait() {
      throw new ArcmiraError(RETIRED_TRANSCRIPT, 'method_retired');
    },
    async status(options) {
      const { channelId } = needOptions('status', options, 'arcmira.status({ channelId? })');
      if (channelId) return get(`/v1/channels/${needChannelId(channelId, 'channelId')}/coverage`);
      return get('/v1/me');
    },
    async alerts(options) {
      const { since, limit } = needOptions('alerts', options, 'arcmira.alerts({ since?, limit? })');
      if (limit !== undefined) needIntRange(limit, 'limit', 1, 100, 'arcmira.alerts({ limit: 25 })');
      return get('/v1/alerts', { since: bound(since, 'since'), limit });
    },
    integrations: {
      async slack() {
        return get('/v1/integrations/slack');
      },
    },
    monitors: {
      async list() {
        return get('/v1/monitors');
      },
      async trackers(monitorId) {
        return get(`/v1/monitors/${needMonitorId(monitorId)}/trackers`);
      },
      async alerts(monitorId, options) {
        const { limit } = needOptions('monitors.alerts', options, 'arcmira.monitors.alerts(monitorId, { limit? })');
        if (limit !== undefined) needIntRange(limit, 'limit', 1, 100, 'arcmira.monitors.alerts("mon_1", { limit: 25 })');
        return get(`/v1/monitors/${needMonitorId(monitorId)}/alerts`, { limit });
      },
      async create(options) {
        const fields = monitorFields('monitors.create', options, MONITOR_CREATE_FIELDS);
        if (typeof fields.name !== 'string' || fields.name.trim() === '') {
          throw preflightError('arcmira.monitors.create needs name, 1 to 100 characters.', 'invalid_request', {
            param: 'name',
            received: fields.name,
            allowed: 'string (1..100 characters)',
            example: 'arcmira.monitors.create({ name: "Competitors", notify_frequency: "daily" })',
          });
        }
        if (fields.notify_frequency === undefined) {
          throw preflightError('arcmira.monitors.create needs notify_frequency: realtime, hourly, daily or weekly.', 'invalid_request', {
            param: 'notify_frequency',
            received: fields.notify_frequency,
            allowed: [...FREQUENCIES],
            example: 'arcmira.monitors.create({ name: "Competitors", notify_frequency: "daily" })',
          });
        }
        return write('monitors.create', '/v1/monitors', fields);
      },
      async update(monitorId, patch) {
        const path = `/v1/monitors/${needMonitorId(monitorId)}`;
        const fields = monitorFields('monitors.update', patch, MONITOR_UPDATE_FIELDS);
        if (Object.keys(fields).length === 0) {
          throw preflightError('arcmira.monitors.update needs at least one field to change, like { paused: true }.', 'invalid_request', {
            param: 'patch',
            received: {},
            allowed: MONITOR_UPDATE_FIELDS,
            example: 'arcmira.monitors.update("mon_1", { paused: true })',
          });
        }
        return write('monitors.update', path, fields, 'PATCH');
      },
      async attachTrackers(monitorId, trackerIds) {
        const path = `/v1/monitors/${needMonitorId(monitorId)}/trackers`;
        const ids = Array.isArray(trackerIds) ? trackerIds : [trackerIds];
        if (ids.length === 0 || ids.length > MAX_ENTITY_IDS) {
          throw preflightError(`arcmira.monitors.attachTrackers takes 1 to ${MAX_ENTITY_IDS} tracker ids; split the call.`, 'too_many', {
            param: 'trackerIds',
            received: ids.length,
            allowed: `1..${MAX_ENTITY_IDS} trk_ ids`,
            example: 'arcmira.monitors.attachTrackers("mon_1", ["trk_1"])',
          });
        }
        for (const id of ids) {
          if (typeof id !== 'string' || !/^trk_/.test(id)) {
            throw preflightError(`attachTrackers takes tracker ids like trk_..., the tracker_id of an addEntities result, got ${JSON.stringify(id)}.`, 'id_required', {
              param: 'trackerIds',
              received: id,
              allowed: 'trk_<id> from addEntities results',
              example: 'trk_1',
            });
          }
        }
        return write('monitors.attachTrackers', path, { tracker_ids: [...new Set(ids)] });
      },
      async addEntities(monitorId, entityIds, options) {
        const path = `/v1/monitors/${needMonitorId(monitorId)}/entities`;
        const ids = Array.isArray(entityIds) ? entityIds : [entityIds];
        if (ids.length === 0 || ids.length > MAX_ENTITY_IDS) {
          throw preflightError(`arcmira.monitors.addEntities takes 1 to ${MAX_ENTITY_IDS} entity ids; split the call.`, 'too_many', {
            param: 'entityIds',
            received: ids.length,
            allowed: `1..${MAX_ENTITY_IDS} ent_ ids`,
            example: 'arcmira.monitors.addEntities("mon_1", ["ent_14"])',
          });
        }
        const { personMatchMode } = needOptions('monitors.addEntities', options, 'arcmira.monitors.addEntities(monitorId, entityIds, { personMatchMode? })');
        if (personMatchMode !== undefined && !PERSON_MATCH_MODES.has(personMatchMode)) {
          throw preflightError('personMatchMode is mentions, appearances or both.', 'invalid_request', {
            param: 'personMatchMode',
            received: personMatchMode,
            allowed: [...PERSON_MATCH_MODES],
            example: 'arcmira.monitors.addEntities("mon_1", ["ent_14"], { personMatchMode: "both" })',
          });
        }
        const body = { entity_ids: [...new Set(ids.map((id) => needEntityId(id, 'entityIds')))], ...(personMatchMode ? { person_match_mode: personMatchMode } : {}) };
        return write('monitors.addEntities', path, body);
      },
      /**
       * Follows exact names, which may not be indexed yet, in one POST /v1/monitors/{id}/entities: the API
       * creates or reuses each tracker under the monitor's account and attaches it, one result per name.
       */
      async addName(monitorId, names) {
        const path = `/v1/monitors/${needMonitorId(monitorId)}/entities`;
        const list = Array.isArray(names) ? names : [names];
        if (list.length === 0 || list.length > MAX_ENTITY_IDS) {
          throw preflightError(`arcmira.monitors.addName takes 1 to ${MAX_ENTITY_IDS} names; split the call.`, 'too_many', {
            param: 'names',
            received: list.length,
            allowed: `1..${MAX_ENTITY_IDS} { name, type } objects`,
            example: 'arcmira.monitors.addName("mon_1", [{ name: "Acme Robotics", type: "organization" }])',
          });
        }
        const body = list.map((item) => {
          const { name, type, personMatchMode } = needOptions('monitors.addName', item, 'arcmira.monitors.addName(monitorId, { name, type, personMatchMode? }) or an array of them');
          if (typeof name !== 'string' || name.trim() === '') {
            throw preflightError('arcmira.monitors.addName needs name, the exact name to follow.', 'invalid_request', {
              param: 'name',
              received: name,
              allowed: 'non-empty string (or UC channel id when type is channel)',
              example: '{ name: "Acme Robotics", type: "organization" }',
            });
          }
          if (!TRACKER_TYPES.has(type)) {
            throw preflightError('type is person, organization (or org), product, topic or channel.', 'invalid_request', {
              param: 'type',
              received: type,
              allowed: [...TRACKER_TYPES],
              example: '{ name: "Acme Robotics", type: "organization" }',
            });
          }
          if (type === 'channel') needChannelId(name, 'name');
          if (personMatchMode !== undefined && (type !== 'person' || !PERSON_MATCH_MODES.has(personMatchMode))) {
            throw preflightError('personMatchMode is mentions, appearances or both, for a person only.', 'invalid_request', {
              param: 'personMatchMode',
              received: personMatchMode,
              allowed: [...PERSON_MATCH_MODES],
              example: '{ name: "Jensen Huang", type: "person", personMatchMode: "both" }',
            });
          }
          return { name: name.trim(), type: type === 'org' ? 'organization' : type, ...(personMatchMode ? { person_match_mode: personMatchMode } : {}) };
        });
        return write('monitors.addName', path, { names: body });
      },
    },
  };
  return { arcmira, meter };
}
