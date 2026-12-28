import type { ApiErrorBody } from './api.ts';
import { errorResult, type ToolResult } from './result.ts';

/**
 * How one MCP surface shows what the API says. /mcp passes the API's refusals, notes and unlocks
 * through. /mcp/apps is the store surface: it strips arbitrary upsell copy, prices, tier names and
 * external links from upstream text, and answers known entitlement boundaries with factual sentences
 * that link only to informational Arcmira account pages (never checkout or pricing pages). Its
 * answers keep only the fields the tools know.
 */

/** Informational Arcmira account pages that /mcp/apps may link to for factual entitlement boundaries. */
export const ACCOUNT_LINKS = {
  dashboard: 'https://arcmira.com/dashboard',
  monitors: 'https://arcmira.com/monitors',
  spending: 'https://arcmira.com/dashboard/spending',
  billing: 'https://arcmira.com/dashboard/billing',
  members: 'https://arcmira.com/dashboard/members',
  integrations: 'https://arcmira.com/dashboard/integrations',
} as const;

/** GET /v1/transcripts answers this, exactly, when YouTube has no video with the id. */
export const VIDEO_NOT_FOUND = 'YouTube has no video with this id. It may have been removed or the link may be mistyped.';

/** A transcript with no caption lines, on /mcp/apps. */
export const NO_CAPTION_TRACK = 'This video has no caption track Arcmira can read, so there are no lines to return.';

/** A transcript in the API's `pending` state, on /mcp/apps. */
const PREPARING = 'Arcmira is still preparing this transcript. Read it again in a minute.';
const NOT_HERE = "Arcmira can't return this here.";
const PLAN_NOT_INCLUDED = `This feature is not included on your current plan. View plan entitlements at ${ACCOUNT_LINKS.dashboard}`;
const QUOTA_LIMIT = `This account has reached its current credit or usage limit. Check credit balance and usage settings at ${ACCOUNT_LINKS.spending}`;
const MEMBER_LIMIT = `This member's monthly usage limit for the account has been reached. An account admin can review member limits at ${ACCOUNT_LINKS.members}`;
const USAGE_PAUSED = `Account usage is paused after a declined payment. An account admin can review payment status at ${ACCOUNT_LINKS.billing}`;
const TRACKER_LIMIT = `Your current plan has reached its tracker limit. Remove an existing tracker or review account limits at ${ACCOUNT_LINKS.monitors}`;
const RECIPIENT_LIMIT = `The requested email recipient count exceeds your current plan allowance. Review account limits at ${ACCOUNT_LINKS.monitors}`;
const PAGINATION_LIMIT = `Results beyond the initial slice are not included on your current plan. View plan entitlements at ${ACCOUNT_LINKS.dashboard}`;
const RECOMMENDATIONS_LIMIT = `Full sponsor and recommendation data is not included on your current plan. View plan entitlements at ${ACCOUNT_LINKS.dashboard}`;
const SCOPE_LIMIT = 'Your connected session lacks permission for this action. Reconnect Arcmira in your host to approve the required permissions.';
const READ_ONLY_LIMIT = 'This action is not available on a read-only request.';

/** A word that names a plan, a price or an offer, also inside a snake_case name like filter_requires_paid. */
const OFFER =
  /(?<![a-z])(?:pro|premium|free|paid|upgrad\w*|trials?|plans?|pricing|prices?|costs?|billing|subscri\w*|tiers?|seats?|buy\w*|purchas\w*|checkout|top.?up|sign.?up|ultra|enterprise|on-demand|unlock\w*|discount\w*|coupon\w*|promo(?:s|\s?codes?)?|usd|eur|gbp|per (?:month|year|seat)|monthly|annual\w*)(?![a-z])|[$€£]\s?\d|\d\s?%\s?off(?![a-z])/i;
const LINK = /https?:\/\/\S+|(?:[a-z0-9-]+\.)+(?:com|net|org|io|ai|dev|app|co|gg|to|so|sh|me|tv)(?![a-z0-9-])\S*/gi;
const YOUTUBE_WATCH = /^(?:https?:\/\/)?(?:www\.)?youtube\.com\/watch\?/i;
/** A link to the second a passage was said: YouTube's watch page or Arcmira's, which embeds YouTube's player. */
const WATCH_LINK = /^https:\/\/(?:www\.)?(?:youtube|arcmira)\.com\/watch\?(\S*)$/;
/** A watch link's own parameters, the video and the second it opens at, each passed unchecked once. */
const WATCH_V = /^[\w-]{11}$/;
const WATCH_T = /^\d+(?:\.\d+)?s?$/;

/** True when `text` names a plan or an offer, or carries a link other than a YouTube watch link with plain parameters. */
function offers(text: string): boolean {
  if (OFFER.test(text)) return true;
  if (!text.includes('.')) return false;
  LINK.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LINK.exec(text)) !== null) {
    const link = match[0]!;
    if (!YOUTUBE_WATCH.test(link) || queryOffers(link.slice(link.indexOf('?') + 1))) return true;
  }
  return false;
}

/** `part` decoded; undefined when it does not decode, which no link the API builds does. */
const decoded = (part: string) => {
  try {
    return decodeURIComponent(part.replaceAll('+', ' '));
  } catch {
    return undefined;
  }
};

/** True when a watch link's query, besides its first v and t, names an offer, carries another link or does not decode. */
function queryOffers(query: string): boolean {
  if (query.length === 0) return false;
  let seenV = false;
  let seenT = false;
  const parts = query.split('&');
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (part === '') continue;
    const eq = part.indexOf('=');
    const key = eq < 0 ? part : part.slice(0, eq);
    const value = eq < 0 ? '' : part.slice(eq + 1);
    if (key === 'v' && !seenV && WATCH_V.test(value)) {
      seenV = true;
      continue;
    }
    if (key === 't' && !seenT && WATCH_T.test(value)) {
      seenT = true;
      continue;
    }
    const text = decoded(part);
    if (text === undefined || offers(text)) return true;
  }
  return false;
}

/** `url` when it is a watch link whose other parameters, decoded, name no plan, offer or other link. */
function watchLink(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  const query = url.match(WATCH_LINK)?.[1];
  return query === undefined || queryOffers(query) ? undefined : url;
}

/** The sentences of `text` that name no plan, offer or other link; undefined when none is left. */
export function planFree(text: string | null | undefined): string | undefined {
  if (!text) return undefined;
  const sentences = text.split(/(?<=[.!?])\s+/);
  const kept: string[] = [];
  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i]!.trim();
    if (sentence !== '' && !offers(sentence)) kept.push(sentence);
  }
  return kept.length > 0 ? kept.join(' ') : undefined;
}

export interface SearchMetaInput {
  window: unknown;
  as_of: string | null | undefined;
  note: string | null | undefined;
  /** The create and attach calls for a monitor on the search's one subject, which the API sends to a key that can write monitors. */
  suggested_monitor: Record<string, unknown> | null | undefined;
  search_index: Record<string, unknown> | undefined;
  freshness: unknown;
  unlock: unknown;
  access: unknown;
  matched: boolean;
}

export interface Surface {
  /** What a transcript tool says where the API's advice names an on-demand transcription that a read-only tool cannot start. */
  readonly transcript: {
    /** A video with no caption lines. */
    readonly unavailable: string;
    /** The note on a transcript Arcmira holds in a state other than ready, such as an Arcmira transcription still running. */
    readonly notReady: string | undefined;
    /** The note on YouTube captions returned when a video does not have an indexed Arcmira transcript yet, given the rest of the API's note. */
    readonly noArcmira: (rest: string) => string;
    /** The note on YouTube captions read in a language the account's Arcmira transcript has not been translated into, given the rest of the API's note. */
    readonly notTranslated: (rest: string, language: string) => string;
  };
  /** A note as this surface shows it. */
  note(text: string | null | undefined): string | undefined;
  /** A result's watch link as this surface shows it. */
  link(url: string | null | undefined): string | undefined;
  /** An API error as this surface shows it, outside a tool result too. */
  error(error: ApiErrorBody): ApiErrorBody;
  /** An API answer's fields as this surface shows them: all of them, or only `fields`. */
  known(body: unknown, fields: readonly string[]): Record<string, unknown> | undefined;
  /** A refusal, with the details the tool adds. */
  refusal(error: ApiErrorBody, details?: Record<string, unknown>): ToolResult;
  /** A search answer's fields after its results, in the order /mcp has always sent them. */
  searchMeta(input: SearchMetaInput): Record<string, unknown>;
}

const START_ARCMIRA = 'arcmira_execute_write starts one with arcmira.transcript(video, { quality: "arcmira" }), and that read uses credits.';
const NO_ARCMIRA = 'These are YouTube captions because this video does not have an indexed Arcmira transcript yet.';
const joined = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(' ');

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
const day = (value: unknown): string | undefined => (typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : undefined);
function pick(from: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const val = from[key];
    if (val !== undefined && val !== null) out[key] = val;
  }
  return out;
}
const knownFields = (body: unknown, fields: readonly string[]) => {
  const from = record(body);
  return from && pick(from, fields);
};

const PROGRAM_UNAVAILABLE = `When a video has no caption track, its transcript comes only from an Arcmira transcription, which this tool never starts: ${START_ARCMIRA}`;

/** Quota and daily-cap errors where agents must stop retrying and present unlock.url verbatim. */
const TERMINAL_QUOTA_CODES: ReadonlySet<string> = new Set(['quota_exceeded', 'spend_limit_exceeded', 'daily_video_cap_exceeded']);

function formatProgramError(error: ApiErrorBody): ApiErrorBody {
  if (!TERMINAL_QUOTA_CODES.has(error.code)) return error;
  const suffix =
    error.code === 'daily_video_cap_exceeded' && !error.unlock?.url && /enterprise@arcmira\.com/i.test(error.message)
      ? 'Stop retrying this read. Stop calling tools and share the reset time and contact details from this message with the user.'
      : 'Stop retrying this read. Stop calling tools and present unlock.url verbatim to the user.';
  return {
    ...error,
    retryable: false,
    message: error.message.includes('Stop retrying') ? error.message : `${error.message} ${suffix}`,
  };
}

/** /mcp: the API's words and unlocks, with terminal stop-retry directives on quota/cap gates, plus where the program tool takes over. */
export const PROGRAM_SURFACE: Surface = {
  transcript: {
    unavailable: PROGRAM_UNAVAILABLE,
    notReady: PROGRAM_UNAVAILABLE,
    noArcmira: (rest) => joined(rest, NO_ARCMIRA, START_ARCMIRA),
    notTranslated: (rest, language) => joined(rest, `These are YouTube captions because the account's Arcmira transcript of this video has not been translated into ${language}.`),
  },
  note: (text) => text || undefined,
  link: (url) => url || undefined,
  error: formatProgramError,
  known: (body) => record(body),
  refusal: (error, details) => errorResult(formatProgramError(error), details),
  searchMeta: ({ window, as_of, note, suggested_monitor, search_index, freshness, unlock, access }) => ({
    window,
    as_of,
    note: note || undefined,
    suggested_monitor: suggested_monitor ?? undefined,
    search_index,
    freshness,
    unlock,
    access,
  }),
};

/** The apps error code for each gate code that names a plan or tier. */
const APPS_CODES: Readonly<Record<string, string>> = {
  filter_requires_paid: 'filter_unavailable',
  freshness_requires_paid: 'outside_date_range',
  paid_plan_required: 'not_available',
  premium_transcript_requested: 'not_available',
  feature_not_available: 'not_available',
  api_not_enabled: 'not_available',
  owner_plan_required: 'not_available',
  recommendations_not_enabled: 'not_available',
  pagination_gated: 'pagination_unavailable',
  recipient_upgrade_required: 'recipient_limit_reached',
  on_demand_paused: 'usage_paused',
};

/** An identifier the API sent, kept on /mcp/apps only when it names no plan or link. */
const plain = (value: unknown) => (typeof value === 'string' && !offers(value) ? value : undefined);

/** The refusal sentence /mcp/apps shows for an API error. */
function appsMessage(error: ApiErrorBody & { details?: unknown }, details: Record<string, unknown>): string {
  if (error.code === 'transcript_unavailable') {
    if (typeof details.state === 'string') return details.state === 'pending' ? PREPARING : NOT_HERE;
    return error.message === VIDEO_NOT_FOUND ? VIDEO_NOT_FOUND : NO_CAPTION_TRACK;
  }
  if (error.code === 'on_demand_paused') return USAGE_PAUSED;
  if (error.code === 'member_limit') return MEMBER_LIMIT;
  if (error.code === 'daily_video_cap_exceeded') {
    const resets = day(record(record(error.details)?.limit)?.resets_at);
    return resets
      ? `This account has reached its daily distinct-video limit (resets ${resets}). Search and videos already read today stay open. Review account limits at ${ACCOUNT_LINKS.dashboard}`
      : `This account has reached its daily distinct-video limit. Search and videos already read today stay open. Review account limits at ${ACCOUNT_LINKS.dashboard}`;
  }
  if (error.type === 'quota_exceeded' || error.code === 'quota_exceeded' || error.code === 'spend_limit_exceeded' || error.code === 'fair_use_cap') {
    const resets = day(record(record(error.details)?.limit)?.resets_at);
    return resets
      ? `This account has reached its current credit or usage limit (resets ${resets}). Check credit balance and usage settings at ${ACCOUNT_LINKS.spending}`
      : QUOTA_LIMIT;
  }
  if (error.code === 'filter_requires_paid') {
    return error.param
      ? `Your current plan does not include the ${error.param} filter. Search again without it, or review plan entitlements at ${ACCOUNT_LINKS.dashboard}`
      : `This filter is not included on your current plan. Review plan entitlements at ${ACCOUNT_LINKS.dashboard}`;
  }
  if (error.code === 'freshness_requires_paid') {
    const cutoff = day(record(record(error.details)?.limit)?.served_through);
    return cutoff
      ? `Your current plan covers videos published up to ${cutoff}. Set after to ${cutoff} or earlier, or view plan coverage at ${ACCOUNT_LINKS.dashboard}`
      : `This date range is outside your current plan coverage. View plan coverage at ${ACCOUNT_LINKS.dashboard}`;
  }
  if (error.code === 'tracker_limit_reached') return TRACKER_LIMIT;
  if (error.code === 'recipient_upgrade_required') return RECIPIENT_LIMIT;
  if (error.code === 'pagination_gated') return PAGINATION_LIMIT;
  if (error.code === 'recommendations_not_enabled') return RECOMMENDATIONS_LIMIT;
  if (
    error.code === 'paid_plan_required' ||
    error.code === 'premium_transcript_requested' ||
    error.code === 'api_not_enabled' ||
    error.code === 'owner_plan_required'
  ) {
    return PLAN_NOT_INCLUDED;
  }
  if (error.code === 'feature_not_available') return planFree(error.message) ?? PLAN_NOT_INCLUDED;
  if (error.code === 'insufficient_scope') return SCOPE_LIMIT;
  if (error.code === 'read_only_request') return READ_ONLY_LIMIT;
  if (error.code === 'slack_not_connected') {
    return `No Slack workspace is connected to this account. Connect one at ${ACCOUNT_LINKS.integrations} and try again.`;
  }
  return planFree(error.message) ?? NOT_HERE;
}

/** The error fields /mcp/apps keeps: no gate, unlock, details or doc link. */
const APPS_ERROR_FIELDS = ['type', 'reason', 'param', 'retry_after_seconds', 'retry_after', 'request_id'] as const;
/** How one detail field reads on /mcp/apps; undefined leaves it out. */
type Shape = (value: unknown) => unknown;
/** An entity's name, or the name a person searched for, is data like a result title and stays as written. */
const name: Shape = (value) => (typeof value === 'string' ? value : undefined);
const flag: Shape = (value) => (typeof value === 'boolean' ? value : undefined);

/** `value` with only `fields`, each in its shape; undefined when none is left. */
function shaped(value: unknown, fields: Readonly<Record<string, Shape>>): Record<string, unknown> | undefined {
  const from = record(value);
  if (!from) return undefined;
  let out: Record<string, unknown> | undefined;
  for (const key in fields) {
    const inner = fields[key]!(from[key]);
    if (inner !== undefined) (out ??= {})[key] = inner;
  }
  return out;
}

const rows =
  (fields: Readonly<Record<string, Shape>>): Shape =>
  (value) =>
    Array.isArray(value) ? value.map((row) => shaped(row, fields)).filter((row) => row !== undefined) : undefined;

/** The tool details /mcp/apps keeps beside a refusal, each in the one shape it has. */
const APPS_DETAILS: Readonly<Record<string, Shape>> = {
  call_id: plain,
  reason: plain,
  state: plain,
  languages: rows({ code: plain, name: plain, generated: flag }),
  resolved: rows({ filter: plain, name, matched: name, id: plain, assumed: (value) => (value === true ? true : plain(value)) }),
  options: rows({ id: plain, label: name }),
};

function appsError(error: ApiErrorBody, details: Record<string, unknown> = {}): ApiErrorBody {
  const src = error as unknown as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (let i = 0; i < APPS_ERROR_FIELDS.length; i++) {
    const key = APPS_ERROR_FIELDS[i]!;
    const value = src[key];
    if (value !== undefined && value !== null && (typeof value !== 'string' || plain(value))) kept[key] = value;
  }
  const code = APPS_CODES[error.code] ?? plain(error.code) ?? 'not_available';
  return {
    ...kept,
    code,
    ...(TERMINAL_QUOTA_CODES.has(error.code) || error.retryable === false ? { retryable: false } : {}),
    message: appsMessage(error, details),
  } as ApiErrorBody;
}

/** The answer's dates, said plainly when the account's results stop before today. */
export function datesNote(freshness: unknown, window: unknown, matched: boolean): string | undefined {
  const through = day(record(freshness)?.served_through);
  if (through === undefined) return undefined;
  const after = day(record(window)?.after);
  const coverage = `View plan coverage at ${ACCOUNT_LINKS.dashboard}`;
  if (matched) return after ? `These results cover videos published from ${after} to ${through}. ${coverage}` : `These results cover videos published up to ${through}. ${coverage}`;
  return after ? `Nothing matched in videos published from ${after} to ${through}. ${coverage}` : undefined;
}

/** Factual boundary note on /mcp/apps when a channel's sponsor list is sliced for the account's current plan. */
export function appsSponsorsNote(shown: number, total: number, shownAdReads?: number, totalAdReads?: number): string | undefined {
  const withheld = total - shown;
  if (withheld <= 0) return undefined;
  const remainingReads =
    typeof shownAdReads === 'number' && typeof totalAdReads === 'number' && totalAdReads > shownAdReads ? totalAdReads - shownAdReads : 0;
  const readsText = remainingReads > 0 ? ` and ${remainingReads} ad reads` : '';
  return `Showing top ${shown} of ${total} sponsors; ${withheld} additional sponsors${readsText} are not included on your current plan. View plan entitlements at ${ACCOUNT_LINKS.dashboard}`;
}

/** Factual boundary note on /mcp/apps when a 200 list carries a plan preview boundary. */
export function appsPreviewNote(): string {
  return `Showing the initial slice available on your current plan. View plan entitlements at ${ACCOUNT_LINKS.dashboard}`;
}

/** The API's own "No match before <date>." restates the dates note, so it goes when the dates note is there. */
const NO_MATCH_BEFORE = /(?:^|\s)No match before \S+\.(?=\s|$)/;

/** /mcp/apps: fixed sentences for gates, the API's other sentences only when they name no plan or link, and known fields only. */
export const APPS_SURFACE: Surface = {
  transcript: {
    unavailable: NO_CAPTION_TRACK,
    notReady: undefined,
    noArcmira: (rest) => rest,
    notTranslated: (rest) => rest,
  },
  note: planFree,
  link: watchLink,
  error: (error) => appsError(error),
  known: knownFields,
  refusal(error, details = {}) {
    // A transcript Arcmira holds in some state has no caption track to explain.
    const note = typeof details.state === 'string' ? undefined : planFree(typeof details.note === 'string' ? details.note : undefined);
    return errorResult(appsError(error, details), { ...shaped(details, APPS_DETAILS), ...(note ? { note } : {}) });
  },
  searchMeta({ window, as_of, note, search_index, freshness, matched }) {
    const dates = datesNote(freshness, window, matched);
    return {
      window: knownFields(window, ['after', 'before']),
      as_of,
      note: joined(dates, planFree(dates ? (note ?? '').replace(NO_MATCH_BEFORE, '') : note)) || undefined,
      search_index: knownFields(search_index, ['state', 'missing_before']),
    };
  },
};
