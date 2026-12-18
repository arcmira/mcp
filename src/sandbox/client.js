/**
 * The arcmira client a program sees inside the execute sandbox. Plain JavaScript because the
 * dynamic Worker loads it as source text; the parent bundles this file as a Text module.
 * Methods mirror the arcmira CLI commands. Every filter takes verbatim ids; a name where an id
 * belongs throws id_required before any network call. fetch() inside the sandbox reaches only the
 * Arcmira API, through the parent's outbound proxy, which adds the caller's credential and refuses
 * every route outside the tool's allowlist. `access` is "read" (arcmira_execute_read) or "write"
 * (arcmira_execute_write); a write method in a read program throws write_tool_required before any
 * network call, and the outbound would refuse it anyway. The outbound marks every read program's
 * request read-only, and answers the API's refusal of a Premium transcript or translation as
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

function needEntityId(value, param) {
  if (typeof value !== 'string' || !ENTITY_ID.test(value)) {
    throw new ArcmiraError(
      `${param} takes a verbatim entity id like ent_14, got ${JSON.stringify(value)}. Call arcmira.resolve("<name>") first and pass the .id of .best or .suggested; when it answers .ask, pick from ask.options.`,
      'id_required',
    );
  }
  return value;
}

function needChannelId(value, param) {
  if (typeof value !== 'string' || !CHANNEL_ID.test(value)) {
    throw new ArcmiraError(
      `${param} takes a verbatim YouTube channel id (UC plus 22 characters), got ${JSON.stringify(value)}. Call arcmira.resolve("<show name>", { type: "channel" }) first and pass the .youtube_channel_id of .best or .suggested.`,
      'id_required',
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
  throw new ArcmiraError(`${JSON.stringify(input)} is not a YouTube video id or URL. Pass the 11-character id or the watch URL; arcmira.episodes(channelId) lists video_id per episode.`, 'invalid_video');
}

function list(values, check, param, max) {
  if (values === undefined || values === null) return undefined;
  const arr = Array.isArray(values) ? values : [values];
  if (arr.length > max) throw new ArcmiraError(`${param} takes at most ${max} ids; split the call.`, 'too_many');
  return arr.map((v) => check(v, param)).join(',');
}

/** One bound of a half-open window [after, before), sent as written: an ISO date or a datetime with offset, read in UTC. */
function bound(value, param) {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !DATE_BOUND.test(value)) {
    throw new ArcmiraError(`${param} takes an ISO date like 2026-08-01 (or a datetime with offset); use arcmira.today() or arcmira.daysAgo(n).`, 'invalid_date');
  }
  return value;
}

/** The options object of a call, refusing any key the signature does not name: a misspelled after or before would otherwise drop the window silently. */
function needOptions(method, value, signature) {
  if (value === undefined) return {};
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ArcmiraError(`arcmira.${method} takes one options object, got ${JSON.stringify(value)}. Call it as ${signature}.`, 'invalid_request');
  }
  const allowed = new Set([...signature.matchAll(/\{([^}]*)\}/g)].flatMap((m) => m[1].split(',').map((k) => k.trim().replace(/\?$/, ''))));
  const unknown = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknown.length > 0) throw new ArcmiraError(`arcmira.${method} does not take ${unknown.join(', ')}. Call it as ${signature}.`, 'invalid_request');
  return value;
}

/** Premium reads stop waiting this long after the program starts, so the last read still fits inside the 30-second execute limit. */
const MAX_WAIT_SECONDS = 22;
/** With less left than this, a pending Premium read returns instead of sleeping for one more read. */
const MIN_LAST_WAIT_MS = 5_000;
const TERMINAL = new Set(['failed', 'refunded']);
const FAILED_NOTE = 'The Premium transcript was not produced; job.error or last_attempt.error says why. arcmira.transcript(video, { quality: "premium", retry: true }) in arcmira_execute_write starts a new transcription and uses credits again; send it only when the user asks for another attempt.';
const RETIRED_PREMIUM = 'arcmira.prepare and arcmira.wait are gone: arcmira.transcript(video, { quality: "premium" }) returns the lines. When the video is not transcribed yet, that read runs in arcmira_execute_write and uses credits from the account\'s plan, then its on-demand budget.';

/** recommendations kind to /v1 class; all sends no class. */
const KINDS = { sponsored: 'sponsored', organic: 'organic', all: undefined };
const APPEARANCE_FILTER = new Map([['both', undefined], ['mentions', 'false'], ['appearances', 'true']]);
const FREQUENCIES = new Set(['realtime', 'hourly', 'daily']);
const PERSON_MATCH_MODES = new Set(['mentions', 'appearances', 'both']);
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
    throw new ArcmiraError(`A monitor id is the .id of a row from arcmira.monitors.list(), got ${JSON.stringify(value)}. Never pass a monitor name.`, 'id_required');
  }
  return encodeURIComponent(value);
}

function monitorFields(method, value, allowed) {
  const fields = needOptions(method, value, `arcmira.${method}({ ${allowed.map((k) => `${k}?`).join(', ')} })`);
  if (fields.notify_frequency !== undefined && !FREQUENCIES.has(fields.notify_frequency)) {
    throw new ArcmiraError('notify_frequency is realtime (as it happens), hourly (an hourly digest) or daily (a daily digest).', 'invalid_request');
  }
  if (fields.trackers_needed !== undefined && (!Number.isInteger(fields.trackers_needed) || fields.trackers_needed < 1 || fields.trackers_needed > MAX_ENTITY_IDS)) {
    throw new ArcmiraError(`trackers_needed is a whole number from 1 to ${MAX_ENTITY_IDS}.`, 'invalid_request');
  }
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
}
const SEARCH_KINDS = new Set(['sponsored', 'organic', 'mention']);

/**
 * @param {{ base: string, fetch?: typeof fetch, maxCalls?: number, now?: () => Date, sleep?: (ms: number) => Promise<void>, onCall?: (call: object) => void, access?: 'read' | 'write', idempotencyKey?: () => string }} options
 */
export function createArcmira({ base, fetch: doFetch = globalThis.fetch, maxCalls = 40, now = () => new Date(), sleep = (ms) => new Promise((done) => setTimeout(done, ms)), onCall, access = 'read', idempotencyKey = () => crypto.randomUUID() }) {
  const root = base.replace(/\/$/, '');
  const waitUntil = now().getTime() + MAX_WAIT_SECONDS * 1000;
  const meter = { calls: 0, rate_limit: null, api_build: null, notes: [] };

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
    const limit = Number(res.headers.get('ratelimit-limit'));
    const remaining = Number(res.headers.get('ratelimit-remaining'));
    const reset = Number(res.headers.get('ratelimit-reset'));
    if (Number.isFinite(limit) && Number.isFinite(remaining) && Number.isFinite(reset) && res.headers.get('ratelimit-limit') !== null) {
      meter.rate_limit = { limit, remaining, reset };
    }
    meter.api_build = res.headers.get('x-arcmira-build') ?? meter.api_build;
    onCall?.({ method: send ? (send.method ?? 'POST') : 'GET', path, query, body: send?.body, status: res.status, ms: Date.now() - started });
    remember(path, body);
    if (res.ok && body) return { body, headers: res.headers };
    const err = body?.error ?? {};
    throw new ArcmiraError(err.message ?? `HTTP ${res.status}`, err.code ?? 'http_error', {
      status: res.status,
      unlock: err.unlock,
      gate: err.gate,
      param: err.param,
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
      if (!Number.isFinite(n) || n < 0) throw new ArcmiraError('daysAgo takes a non-negative number of days', 'invalid_date');
      return new Date(now().getTime() - n * 86_400_000).toISOString().slice(0, 10);
    },
    async resolve(name, options) {
      // Agents often write resolve({ name, context }) by analogy with search; take that shape too.
      const named = typeof name === 'object' && name !== null && !Array.isArray(name);
      const { name: q = name, type, context, limit = 8 } = named
        ? needOptions('resolve', name, 'arcmira.resolve({ name, type?, context?, limit? })')
        : needOptions('resolve', options, 'arcmira.resolve(name, { type?, context?, limit? })');
      if (typeof q !== 'string' || q.trim().length < 2) throw new ArcmiraError('resolve takes a name of 2 or more characters: arcmira.resolve("Ramp", { context })', 'invalid_name');
      if (context !== undefined && typeof context !== 'string') throw new ArcmiraError('context takes the user\'s own words about the name, as one string', 'invalid_request');
      const body = await get('/v1/entities/resolve', { q, type, context, limit });
      // "Ramp fintech company" finds nothing where "Ramp" with that context finds the company.
      const describedInName = body.confidence === 'none' && context === undefined && /\s/.test(q.trim());
      const note = describedInName
        ? `No match for "${q}". If some of those words describe the name rather than spell it, resolve again with only the name and the description as context, like arcmira.resolve("Ramp", { context: "fintech company" }), before asking the user.`
        : body.note;
      return { query: body.query, context: body.context, confidence: body.confidence, best: body.best, suggested: body.suggested, ask: body.ask, candidates: body.candidates, note };
    },
    async search(options) {
      const { query, channelIds, about, entityIds, speakerIds, kind, after, before, source, limit = 5 } = needOptions('search', options, 'arcmira.search({ query?, channelIds?, about?, entityIds?, speakerIds?, kind?, after?, before?, source?, limit? })');
      if (query !== undefined && typeof query !== 'string') {
        throw new ArcmiraError('search query must be a string of 2 or more characters, or omit it with a channelIds, about, entityIds or speakerIds filter', 'invalid_query');
      }
      const q = typeof query === 'string' ? query.trim() : '';
      const channel_ids = list(channelIds, needChannelId, 'channelIds', 8);
      const aboutIds = list(about, needEntityId, 'about', 8);
      const entity_ids = list(entityIds, needEntityId, 'entityIds', 8);
      const by = list(speakerIds, needEntityId, 'speakerIds', 8);
      const hasScope = Boolean(channel_ids || aboutIds || entity_ids || by);
      if (q.length === 1 || (q.length === 0 && !hasScope)) {
        throw new ArcmiraError('search needs query (2 or more characters), or omit query with at least one channelIds, about, entityIds or speakerIds filter', 'invalid_query');
      }
      const kinds = kind === undefined ? undefined : Array.isArray(kind) ? kind : [kind];
      if (kinds?.some((k) => !SEARCH_KINDS.has(k))) throw new ArcmiraError('kind is sponsored, organic or mention, or an array of them', 'invalid_kind');
      return get('/v1/search', {
        q: q || undefined,
        channel_ids,
        about: aboutIds,
        entity_ids,
        by,
        kind: kinds?.join(','),
        after: bound(after, 'after'),
        before: bound(before, 'before'),
        source,
        limit,
      });
    },
    async mentions(options) {
      const { entityId, channelId, mode = 'both', after, before, limit = 10, cursor } = needOptions('mentions', options, 'arcmira.mentions({ entityId, channelId?, mode?, after?, before?, limit?, cursor? })');
      if (!APPEARANCE_FILTER.has(mode)) throw new ArcmiraError('mode is both (default), mentions or appearances.', 'invalid_request');
      return get('/v1/mentions', {
        entity_id: needEntityId(entityId, 'entityId'),
        channel_id: channelId === undefined ? undefined : needChannelId(channelId, 'channelId'),
        is_appearance: APPEARANCE_FILTER.get(mode),
        after: bound(after, 'after'),
        before: bound(before, 'before'),
        limit,
        cursor,
      });
    },
    async momentum(entityId, options) {
      const { days } = needOptions('momentum', options, 'arcmira.momentum(entityId, { days? })');
      if (days !== undefined && (!Number.isInteger(days) || days < 7 || days > 365)) throw new ArcmiraError('days is a whole number of days from 7 to 365.', 'invalid_request');
      return get(`/v1/entities/${needEntityId(entityId, 'entityId')}/momentum`, { days });
    },
    async sponsors(channelId, options) {
      const { minAdReads, status, limit } = needOptions('sponsors', options, 'arcmira.sponsors(channelId, { minAdReads?, status?, limit? })');
      return get(`/v1/channels/${needChannelId(channelId, 'channelId')}/sponsors`, { min_ad_reads: minAdReads, status, limit });
    },
    async recommendations(entityId, options) {
      const { kind = 'all', channelId, after, before, limit = 10, cursor } = needOptions('recommendations', options, 'arcmira.recommendations(entityId, { kind?, channelId?, after?, before?, limit?, cursor? })');
      if (!(kind in KINDS)) throw new ArcmiraError('kind is sponsored, organic or all', 'invalid_kind');
      return get('/v1/recommendations', {
        entity_id: needEntityId(entityId, 'entityId'),
        class: KINDS[kind],
        channel_id: channelId === undefined ? undefined : needChannelId(channelId, 'channelId'),
        after: bound(after, 'after'),
        before: bound(before, 'before'),
        limit,
        cursor,
      });
    },
    async episodes(channelId, options) {
      const { limit = 10, after, before } = needOptions('episodes', options, 'arcmira.episodes(channelId, { limit?, after?, before? })');
      return get(`/v1/channels/${needChannelId(channelId, 'channelId')}/videos`, {
        limit,
        after: bound(after, 'after'),
        before: bound(before, 'before'),
      });
    },
    /**
     * One video's transcript. In arcmira_execute_write, a Premium read of a video not yet transcribed starts a
     * transcription (credits from the plan, then on-demand within the account's budget) and answers 202 with the job; the read
     * repeats at Retry-After until MAX_WAIT_SECONDS into the program. Repeated reads never use credits twice.
     * A failed transcription is terminal (state failed or refunded, or that job.state on a 202) until a read sends retry.
     */
    async transcript(video, options) {
      const { quality, language, timestamps, start, end, retry } = needOptions('transcript', options, 'arcmira.transcript(video, { quality?, language?, timestamps?, start?, end?, retry? })');
      const id = videoIdOf(video);
      const query = { quality, language, timestamps: timestamps === false ? 'false' : undefined, start, end };
      // retry transcribes again after a failure; only the first read sends it, so a job that fails mid-wait is not charged twice.
      let retrying = retry === true;
      let charge;
      for (;;) {
        const { body, headers } = await call(`/v1/transcripts/${id}`, retrying ? { ...query, retry: 'true' } : query);
        retrying = false;
        if (quality !== 'premium') return body;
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
    },
    async occurrences(options) {
      const { channelIds, entityIds, videoIds, types, mode, after, before, limit = 20 } = needOptions('occurrences', options, 'arcmira.occurrences({ channelIds?, entityIds?, videoIds?, types?, mode?, after?, before?, limit? })');
      const channel_ids = list(channelIds, needChannelId, 'channelIds', 8);
      const entity_ids = list(entityIds, needEntityId, 'entityIds', 20);
      const video_ids = list(videoIds, (v) => videoIdOf(v), 'videoIds', 20);
      if (!channel_ids && !entity_ids && !video_ids) throw new ArcmiraError('occurrences needs channelIds, entityIds or videoIds', 'invalid_request');
      return get('/v1/mentions/counts', {
        channel_ids,
        entity_ids,
        video_ids,
        entity_types: Array.isArray(types) ? types.join(',') : types,
        mode,
        after: bound(after, 'after'),
        before: bound(before, 'before'),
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
      throw new ArcmiraError(RETIRED_PREMIUM, 'method_retired');
    },
    async wait() {
      throw new ArcmiraError(RETIRED_PREMIUM, 'method_retired');
    },
    async status(options) {
      const { channelId } = needOptions('status', options, 'arcmira.status({ channelId? })');
      if (channelId) return get(`/v1/channels/${needChannelId(channelId, 'channelId')}/coverage`);
      return get('/v1/me');
    },
    async alerts(options) {
      const { since, limit } = needOptions('alerts', options, 'arcmira.alerts({ since?, limit? })');
      if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) throw new ArcmiraError('limit is a whole number from 1 to 100.', 'invalid_request');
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
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100)) throw new ArcmiraError('limit is a whole number from 1 to 100.', 'invalid_request');
        return get(`/v1/monitors/${needMonitorId(monitorId)}/alerts`, { limit });
      },
      async create(options) {
        const fields = monitorFields('monitors.create', options, MONITOR_CREATE_FIELDS);
        if (typeof fields.name !== 'string' || fields.name.trim() === '') throw new ArcmiraError('arcmira.monitors.create needs name, 1 to 100 characters.', 'invalid_request');
        if (fields.notify_frequency === undefined) throw new ArcmiraError('arcmira.monitors.create needs notify_frequency: realtime, hourly or daily.', 'invalid_request');
        return write('monitors.create', '/v1/monitors', fields);
      },
      async update(monitorId, patch) {
        const path = `/v1/monitors/${needMonitorId(monitorId)}`;
        const fields = monitorFields('monitors.update', patch, MONITOR_UPDATE_FIELDS);
        if (Object.keys(fields).length === 0) throw new ArcmiraError('arcmira.monitors.update needs at least one field to change, like { paused: true }.', 'invalid_request');
        return write('monitors.update', path, fields, 'PATCH');
      },
      async attachTrackers(monitorId, trackerIds) {
        const path = `/v1/monitors/${needMonitorId(monitorId)}/trackers`;
        const ids = Array.isArray(trackerIds) ? trackerIds : [trackerIds];
        if (ids.length === 0 || ids.length > MAX_ENTITY_IDS) throw new ArcmiraError(`arcmira.monitors.attachTrackers takes 1 to ${MAX_ENTITY_IDS} tracker ids; split the call.`, 'too_many');
        for (const id of ids) if (typeof id !== 'string' || !/^trk_/.test(id)) throw new ArcmiraError(`attachTrackers takes tracker ids like trk_..., the tracker_id of an addEntities result, got ${JSON.stringify(id)}.`, 'id_required');
        return write('monitors.attachTrackers', path, { tracker_ids: [...new Set(ids)] });
      },
      async addEntities(monitorId, entityIds, options) {
        const path = `/v1/monitors/${needMonitorId(monitorId)}/entities`;
        const ids = Array.isArray(entityIds) ? entityIds : [entityIds];
        if (ids.length === 0 || ids.length > MAX_ENTITY_IDS) throw new ArcmiraError(`arcmira.monitors.addEntities takes 1 to ${MAX_ENTITY_IDS} entity ids; split the call.`, 'too_many');
        const { personMatchMode } = needOptions('monitors.addEntities', options, 'arcmira.monitors.addEntities(monitorId, entityIds, { personMatchMode? })');
        if (personMatchMode !== undefined && !PERSON_MATCH_MODES.has(personMatchMode)) throw new ArcmiraError('personMatchMode is mentions, appearances or both.', 'invalid_request');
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
        if (list.length === 0 || list.length > MAX_ENTITY_IDS) throw new ArcmiraError(`arcmira.monitors.addName takes 1 to ${MAX_ENTITY_IDS} names; split the call.`, 'too_many');
        const body = list.map((item) => {
          const { name, type, personMatchMode } = needOptions('monitors.addName', item, 'arcmira.monitors.addName(monitorId, { name, type, personMatchMode? }) or an array of them');
          if (typeof name !== 'string' || name.trim() === '') throw new ArcmiraError('arcmira.monitors.addName needs name, the exact name to follow.', 'invalid_request');
          if (!TRACKER_TYPES.has(type)) throw new ArcmiraError('type is person, organization (or org), product, topic or channel.', 'invalid_request');
          if (type === 'channel') needChannelId(name, 'name');
          if (personMatchMode !== undefined && (type !== 'person' || !PERSON_MATCH_MODES.has(personMatchMode))) throw new ArcmiraError('personMatchMode is mentions, appearances or both, for a person only.', 'invalid_request');
          return { name: name.trim(), type: type === 'org' ? 'organization' : type, ...(personMatchMode ? { person_match_mode: personMatchMode } : {}) };
        });
        return write('monitors.addName', path, { names: body });
      },
    },
  };
  return { arcmira, meter };
}
