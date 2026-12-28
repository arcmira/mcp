import * as z from 'zod/v4';
import type { ApiClient } from './api.ts';
import { okResult, type ToolResult } from './result.ts';
import { CHANNEL_ID, VIDEO_ID } from './ids.ts';
import { intentParam } from './telemetry.ts';
import { APPS_SURFACE, appsPreviewNote, appsSponsorsNote, datesNote } from './surface.ts';
import { READ_ONLY, date, defined, localError, resolveIds, unreadable } from './read-tools.ts';
import type { ToolSpec } from './tools.ts';

/**
 * Typed tools served on /mcp/apps for directories that require individual, named tools
 * instead of a JavaScript program runner. Every response keeps only known fields, filters
 * upstream notes through APPS_SURFACE, and resolves names to canonical ids before querying.
 */

const READ_ONLY_ACCOUNT = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const CREATE_MONITOR_ANNOTATIONS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;
const UPDATE_MONITOR_ANNOTATIONS = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true } as const;

const joined = (...parts: (string | undefined)[]): string | undefined => {
  const out = parts.filter((part): part is string => Boolean(part && part.trim() !== ''));
  return out.length > 0 ? out.join(' ') : undefined;
};

/** Safe watch link for a video and optional second, keeping only vetted watch URLs. */
function watchUrlFor(url: string | null | undefined, videoId: string | null | undefined, startSeconds?: number | null): string | undefined {
  const safe = APPS_SURFACE.link(url);
  if (safe) return safe;
  if (typeof videoId !== 'string' || !VIDEO_ID.test(videoId)) return undefined;
  const second = typeof startSeconds === 'number' && Number.isFinite(startSeconds) && startSeconds > 0 ? Math.floor(startSeconds) : 0;
  return `https://www.youtube.com/watch?v=${videoId}${second > 0 ? `&t=${second}` : ''}`;
}

function lazy<T>(build: () => T): () => T {
  let cached: T | undefined;
  return () => (cached ??= build());
}

const getEntityRef = lazy(() => z.object({ id: z.string(), name: z.string().nullish(), type: z.string().nullish() }));
const getChannelRef = lazy(() => z.object({ id: z.string().nullish(), youtube_channel_id: z.string(), name: z.string().nullish() }));
const getWindowSchema = lazy(() => z.object({ after: z.string().nullish(), before: z.string().nullish(), days: z.number().optional() }));

// ---------------------------------------------------------------------------
// 1. arcmira_entity_mentions (GET /v1/mentions)
// ---------------------------------------------------------------------------

const getMentionsInput = lazy(() =>
  z.object({
    entity: z.string().trim().min(2).max(120).describe('Person, company, brand or product to look up: its name as written, or an entity id (ent_ and a number).'),
    channel: z.string().trim().min(2).max(120).optional().describe('Optional YouTube channel or show to narrow to: its name, or a channel id (UC plus 22 characters).'),
    mode: z
      .enum(['both', 'mentions', 'appearances'])
      .optional()
      .describe('both (default), mentions (others talking about the entity) or appearances (a person on the episode; people only).'),
    after: date('Only episodes published on or after this ISO date, like 2026-08-01.'),
    before: date('Only episodes published before this ISO date; the day itself is left out.'),
    limit: z.number().int().min(1).max(50).optional().describe('Mention rows to return, 1 to 50. Default 10.'),
    cursor: z.string().max(400).optional().describe('Continuation cursor from a previous result next_cursor.'),
    intent: intentParam,
  }),
);

const APPEARANCE_QUERY: Record<'both' | 'mentions' | 'appearances', string | undefined> = {
  both: undefined,
  mentions: 'false',
  appearances: 'true',
};

const getMentionsBody = lazy(() =>
  z.object({
    entity: getEntityRef().optional(),
    mentions: z.array(
      z.object({
        id: z.string(),
        start_seconds: z.number().nullish(),
        is_appearance: z.boolean().nullish(),
        description: z.string().nullish(),
        sentiment: z.string().nullish(),
        media: z
          .object({
            video_id: z.string(),
            title: z.string().nullish(),
            url: z.string().nullish(),
            published_at: z.string().nullish(),
            channel_id: z.string().nullish(),
            source_channel: z.object({ name: z.string().nullish() }).nullish(),
          })
          .optional(),
      }),
    ),
    window: getWindowSchema().optional(),
    has_more: z.boolean().optional(),
    next_cursor: z.string().nullish(),
    freshness: z.unknown().optional(),
    unlock: z.unknown().optional(),
    note: z.string().nullish(),
  }),
);

export const appsMentionsTool: ToolSpec<ReturnType<typeof getMentionsInput>> = {
  name: 'arcmira_entity_mentions',
  title: 'List YouTube entity mentions',
  description:
    'Lists chronological YouTube and podcast mentions or guest appearances of a person, company, brand or product, newest first, with episode titles, channels, publish dates, timestamps and watch links. Use this to see where and when an entity came up or which episodes a person appeared on. Read the episode title and description to confirm the right sense of an ambiguous name.',
  annotations: READ_ONLY,
  get inputSchema() {
    return getMentionsInput();
  },
  async run(input, { api, call }) {
    const entityNamed: Record<string, unknown>[] = [];
    const channelNamed: Record<string, unknown>[] = [];
    const [entity, channel] = await Promise.all([
      resolveIds(api, APPS_SURFACE, 'entity', [input.entity], entityNamed, call.id),
      resolveIds(api, APPS_SURFACE, 'channel', input.channel ? [input.channel] : undefined, channelNamed, call.id, { channel: true }),
    ]);
    if (!entity.ok) return entity.result;
    if (!channel.ok) return channel.result;
    const named = [...entityNamed, ...channelNamed];
    const resolved = named.length ? named : undefined;
    const answer = await api.get('/v1/mentions', {
      entity_id: entity.ids![0],
      channel_id: channel.ids?.[0],
      is_appearance: APPEARANCE_QUERY[input.mode ?? 'both'],
      after: input.after,
      before: input.before,
      limit: input.limit ?? 10,
      cursor: input.cursor,
    });
    if (!answer.ok) return APPS_SURFACE.refusal(answer.error, defined({ ...answer.body, resolved, call_id: call.id }));
    const parsed = getMentionsBody().safeParse(answer.body);
    if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
    const data = parsed.data;
    const dates = datesNote(data.freshness, data.window, data.mentions.length > 0);
    const preview = !dates && data.unlock ? appsPreviewNote() : undefined;
    const result = defined({
      entity: data.entity ? defined({ id: data.entity.id, name: data.entity.name, type: data.entity.type }) : undefined,
      mentions: data.mentions.map((row) =>
        defined({
          id: row.id,
          video_id: row.media?.video_id,
          video_title: row.media?.title,
          channel_id: row.media?.channel_id,
          channel_name: row.media?.source_channel?.name,
          published_at: row.media?.published_at,
          start_seconds: row.start_seconds,
          watch_url: watchUrlFor(row.media?.url, row.media?.video_id, row.start_seconds),
          is_appearance: row.is_appearance,
          description: row.description,
          sentiment: row.sentiment,
        }),
      ),
      window: APPS_SURFACE.known(data.window, ['after', 'before']),
      has_more: data.has_more,
      next_cursor: data.next_cursor,
      note: joined(dates, preview, APPS_SURFACE.note(data.note)),
      resolved,
    });
    return okResult(data.mentions.length === 0 ? { ...result, call_id: call.id } : result);
  },
};

// ---------------------------------------------------------------------------
// 2. arcmira_entity_momentum (GET /v1/entities/{id}/momentum)
// ---------------------------------------------------------------------------

const getMomentumInput = lazy(() =>
  z.object({
    entity: z.string().trim().min(2).max(120).describe('Person, company, brand or product to measure: its name as written, or an entity id (ent_ and a number).'),
    days: z.number().int().min(7).max(365).optional().describe('Window length in days, from 7 to 365. Default 30, compared against the prior window of equal length.'),
    intent: intentParam,
  }),
);

const getMomentumBody = lazy(() =>
  z.object({
    entity: getEntityRef().optional(),
    verdict: z.string(),
    as_of: z.string().nullish(),
    coverage: z.string().nullish(),
    window: getWindowSchema().optional(),
    volume: z.record(z.string(), z.unknown()).optional(),
    top_shows: z
      .array(
        z.object({
          channel_id: z.string().nullish(),
          channel_name: z.string().nullish(),
          mentions: z.number(),
        }),
      )
      .optional(),
    freshness: z.unknown().optional(),
    note: z.string().nullish(),
  }),
);

export const appsMomentumTool: ToolSpec<ReturnType<typeof getMomentumInput>> = {
  name: 'arcmira_entity_momentum',
  title: 'Check YouTube mention momentum',
  description:
    'Measures whether YouTube and podcast mentions of a person, company, brand or product are accelerating, flat or fading over a recent window compared to the prior window of the same length, and lists the top shows mentioning them. Counts cover the shows Arcmira indexes.',
  annotations: READ_ONLY,
  get inputSchema() {
    return getMomentumInput();
  },
  async run(input, { api, call }) {
    const named: Record<string, unknown>[] = [];
    const entity = await resolveIds(api, APPS_SURFACE, 'entity', [input.entity], named, call.id);
    if (!entity.ok) return entity.result;
    const resolved = named.length ? named : undefined;
    const answer = await api.get(`/v1/entities/${entity.ids![0]}/momentum`, { days: input.days });
    if (!answer.ok) return APPS_SURFACE.refusal(answer.error, defined({ ...answer.body, resolved, call_id: call.id }));
    const parsed = getMomentumBody().safeParse(answer.body);
    if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
    const data = parsed.data;
    const dates = datesNote(data.freshness, data.window, data.verdict !== 'none');
    const result = defined({
      entity: data.entity ? defined({ id: data.entity.id, name: data.entity.name, type: data.entity.type }) : undefined,
      verdict: data.verdict,
      as_of: data.as_of,
      coverage: APPS_SURFACE.note(data.coverage),
      window: APPS_SURFACE.known(data.window, ['after', 'before', 'days']),
      volume: APPS_SURFACE.known(data.volume, [
        'mentions_window',
        'mentions_prior_window',
        'delta_window_absolute',
        'delta_window_pct',
        'mentions_7d',
        'mentions_30d',
        'mentions_prior_30d',
        'mentions_90d',
        'total',
      ]),
      top_shows: data.top_shows?.map((show) => defined({ channel_id: show.channel_id, channel_name: show.channel_name, mentions: show.mentions })),
      note: joined(dates, APPS_SURFACE.note(data.note)),
      resolved,
    });
    return okResult(data.verdict === 'none' ? { ...result, call_id: call.id } : result);
  },
};

// ---------------------------------------------------------------------------
// 3. arcmira_channel_sponsors (GET /v1/channels/{channel_id}/sponsors)
// ---------------------------------------------------------------------------

const getSponsorsInput = lazy(() =>
  z.object({
    channel: z.string().trim().min(2).max(120).describe('YouTube channel or show: its name as written, like TBPN, or a channel id (UC plus 22 characters).'),
    min_ad_reads: z.number().int().min(1).max(100).optional().describe('Optional minimum ad reads for a sponsor to be listed.'),
    status: z
      .enum(['active', 'lapsed', 'ended', 'uncertain'])
      .optional()
      .describe('Optional advertiser status filter: active, lapsed, ended or uncertain.'),
    limit: z.number().int().min(1).max(100).optional().describe('Optional maximum number of sponsors to return.'),
    intent: intentParam,
  }),
);

const getSponsorsBody = lazy(() =>
  z.object({
    channel: getChannelRef().optional(),
    sponsors: z.array(
      z.object({
        entity: getEntityRef(),
        ad_reads: z.number(),
        videos: z.number(),
        first_seen: z.string().nullish(),
        last_seen: z.string().nullish(),
        sponsor_status: z.object({ status: z.string() }).nullish(),
        receipt: z
          .object({
            video_id: z.string(),
            title: z.string().nullish(),
            published_at: z.string().nullish(),
            start_seconds: z.number().nullish(),
            verbatim_quote: z.string().nullish(),
            watch_url: z.string().nullish(),
          })
          .nullish(),
      }),
    ),
    meta: z
      .object({
        min_ad_reads: z.number().optional(),
        count: z.number(),
        total: z.number(),
        ad_reads: z.number().optional(),
      })
      .optional(),
    access: z.unknown().optional(),
    note: z.string().nullish(),
  }),
);

export const appsSponsorsTool: ToolSpec<ReturnType<typeof getSponsorsInput>> = {
  name: 'arcmira_channel_sponsors',
  title: 'List YouTube channel sponsors',
  description:
    'Lists recurring sponsors of a YouTube channel or podcast, ranked by ad reads, with episode counts, first and last seen dates, sponsorship status and sample ad-read clips when available. Pass the show name or YouTube channel id.',
  annotations: READ_ONLY,
  get inputSchema() {
    return getSponsorsInput();
  },
  async run(input, { api, call }) {
    const named: Record<string, unknown>[] = [];
    const channel = await resolveIds(api, APPS_SURFACE, 'channel', [input.channel], named, call.id, { channel: true });
    if (!channel.ok) return channel.result;
    const resolved = named.length ? named : undefined;
    const answer = await api.get(`/v1/channels/${channel.ids![0]}/sponsors`, {
      min_ad_reads: input.min_ad_reads,
      status: input.status,
      limit: input.limit,
    });
    if (!answer.ok) return APPS_SURFACE.refusal(answer.error, defined({ ...answer.body, resolved, call_id: call.id }));
    const parsed = getSponsorsBody().safeParse(answer.body);
    if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
    const data = parsed.data;
    const shownReads = data.sponsors.reduce((sum, row) => sum + row.ad_reads, 0);
    const sliceNote = data.meta
      ? appsSponsorsNote(data.meta.count, data.meta.total, shownReads, data.meta.ad_reads)
      : data.access
        ? appsPreviewNote()
        : undefined;
    const result = defined({
      channel: data.channel ? defined({ id: data.channel.id, youtube_channel_id: data.channel.youtube_channel_id, name: data.channel.name }) : undefined,
      sponsors: data.sponsors.map((row) =>
        defined({
          entity: defined({ id: row.entity.id, name: row.entity.name }),
          ad_reads: row.ad_reads,
          videos: row.videos,
          first_seen: row.first_seen,
          last_seen: row.last_seen,
          status: row.sponsor_status?.status,
          receipt: row.receipt
            ? defined({
                video_id: row.receipt.video_id,
                title: row.receipt.title,
                published_at: row.receipt.published_at,
                start_seconds: row.receipt.start_seconds,
                verbatim_quote: row.receipt.verbatim_quote,
                watch_url: watchUrlFor(row.receipt.watch_url, row.receipt.video_id, row.receipt.start_seconds),
              })
            : undefined,
        }),
      ),
      meta: data.meta ? defined({ min_ad_reads: data.meta.min_ad_reads, count: data.meta.count, total: data.meta.total, ad_reads: data.meta.ad_reads }) : undefined,
      note: joined(sliceNote, APPS_SURFACE.note(data.note)),
      resolved,
    });
    return okResult(data.sponsors.length === 0 ? { ...result, call_id: call.id } : result);
  },
};

// ---------------------------------------------------------------------------
// 4. arcmira_recommendations (GET /v1/recommendations)
// ---------------------------------------------------------------------------

const getRecommendationsInput = lazy(() =>
  z.object({
    entity: z.string().trim().min(2).max(120).describe('Brand, product or company to check: its name as written, or an entity id (ent_ and a number).'),
    kind: z
      .enum(['all', 'sponsored', 'organic'])
      .optional()
      .describe('Filter by recommendation class: sponsored (ad reads and sponsor plugs), organic (unsolicited personal endorsements) or all (default).'),
    channel: z.string().trim().min(2).max(120).optional().describe('Optional YouTube channel or show to narrow to: its name, or a channel id (UC plus 22 characters).'),
    after: date('Only episodes published on or after this ISO date, like 2026-08-01.'),
    before: date('Only episodes published before this ISO date; the day itself is left out.'),
    limit: z.number().int().min(1).max(50).optional().describe('Recommendations to return, 1 to 50. Default 10.'),
    cursor: z.string().max(400).optional().describe('Continuation cursor from a previous result next_cursor.'),
    intent: intentParam,
  }),
);

const getRecommendationsBody = lazy(() =>
  z.object({
    entity: getEntityRef().optional(),
    recommendations: z.array(
      z.object({
        id: z.string(),
        class: z.string(),
        verbatim_quote: z.string().nullish(),
        promo_code: z.string().nullish(),
        offer: z.string().nullish(),
        sentiment: z.string().nullish(),
        speaker_role: z.string().nullish(),
        start_seconds: z.number().nullish(),
        media: z
          .object({
            video_id: z.string(),
            title: z.string().nullish(),
            published_at: z.string().nullish(),
            channel_id: z.string().nullish(),
            source_channel: z.object({ name: z.string().nullish() }).nullish(),
          })
          .optional(),
      }),
    ),
    window: getWindowSchema().optional(),
    has_more: z.boolean().optional(),
    next_cursor: z.string().nullish(),
    freshness: z.unknown().optional(),
    access: z.unknown().optional(),
    note: z.string().nullish(),
  }),
);

export const appsRecommendationsTool: ToolSpec<ReturnType<typeof getRecommendationsInput>> = {
  name: 'arcmira_recommendations',
  title: 'Find YouTube recommendations',
  description:
    'Lists creators and shows recommending a brand, product or company on YouTube and podcasts, separating sponsored ad reads from organic endorsements, with verbatim quotes, spoken referral codes when mentioned, episode metadata and timestamped watch links.',
  annotations: READ_ONLY,
  get inputSchema() {
    return getRecommendationsInput();
  },
  async run(input, { api, call }) {
    const entityNamed: Record<string, unknown>[] = [];
    const channelNamed: Record<string, unknown>[] = [];
    const [entity, channel] = await Promise.all([
      resolveIds(api, APPS_SURFACE, 'entity', [input.entity], entityNamed, call.id),
      resolveIds(api, APPS_SURFACE, 'channel', input.channel ? [input.channel] : undefined, channelNamed, call.id, { channel: true }),
    ]);
    if (!entity.ok) return entity.result;
    if (!channel.ok) return channel.result;
    const named = [...entityNamed, ...channelNamed];
    const resolved = named.length ? named : undefined;
    const answer = await api.get('/v1/recommendations', {
      entity_id: entity.ids![0],
      class: input.kind === 'sponsored' || input.kind === 'organic' ? input.kind : undefined,
      channel_id: channel.ids?.[0],
      after: input.after,
      before: input.before,
      limit: input.limit ?? 10,
      cursor: input.cursor,
    });
    if (!answer.ok) return APPS_SURFACE.refusal(answer.error, defined({ ...answer.body, resolved, call_id: call.id }));
    const parsed = getRecommendationsBody().safeParse(answer.body);
    if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
    const data = parsed.data;
    const dates = datesNote(data.freshness, data.window, data.recommendations.length > 0);
    const preview = !dates && data.access ? appsPreviewNote() : undefined;
    const result = defined({
      entity: data.entity ? defined({ id: data.entity.id, name: data.entity.name, type: data.entity.type }) : undefined,
      recommendations: data.recommendations.map((row) =>
        defined({
          id: row.id,
          kind: row.class,
          verbatim_quote: row.verbatim_quote,
          referral_code: row.promo_code,
          offer: row.offer,
          sentiment: row.sentiment,
          speaker_role: row.speaker_role,
          video_id: row.media?.video_id,
          video_title: row.media?.title,
          channel_id: row.media?.channel_id,
          channel_name: row.media?.source_channel?.name,
          published_at: row.media?.published_at,
          start_seconds: row.start_seconds,
          watch_url: watchUrlFor(undefined, row.media?.video_id, row.start_seconds),
        }),
      ),
      window: APPS_SURFACE.known(data.window, ['after', 'before']),
      has_more: data.has_more,
      next_cursor: data.next_cursor,
      note: joined(dates, preview, APPS_SURFACE.note(data.note)),
      resolved,
    });
    return okResult(data.recommendations.length === 0 ? { ...result, call_id: call.id } : result);
  },
};

// ---------------------------------------------------------------------------
// 5. arcmira_channel_episodes (GET /v1/channels/{channel_id}/videos + optional coverage)
// ---------------------------------------------------------------------------

const getEpisodesInput = lazy(() =>
  z.object({
    channel: z.string().trim().min(2).max(120).describe('YouTube channel or show: its name as written, or a channel id (UC plus 22 characters).'),
    after: date('Only episodes published on or after this ISO date, like 2026-08-01.'),
    before: date('Only episodes published before this ISO date; the day itself is left out.'),
    limit: z.number().int().min(1).max(25).optional().describe('Episodes to return, 1 to 25. Default 10.'),
    cursor: z.string().max(400).optional().describe('Continuation cursor from a previous result next_cursor.'),
    include_coverage: z.boolean().optional().describe('When true, also report how many searchable episodes are indexed and the channel search index date.'),
    intent: intentParam,
  }),
);

const getEpisodesBody = lazy(() =>
  z.object({
    channel: getChannelRef().optional(),
    episodes: z.array(
      z.object({
        video_id: z.string(),
        title: z.string().nullish(),
        published_at: z.string().nullish(),
        duration_seconds: z.number().nullish(),
        view_count: z.number().nullish(),
        watch_url: z.string().nullish(),
      }),
    ),
    window: getWindowSchema().optional(),
    indexed_through: z.string().nullish(),
    index_age_days: z.number().nullish(),
    as_of: z.string().nullish(),
    has_more: z.boolean().optional(),
    next_cursor: z.string().nullish(),
    freshness: z.unknown().optional(),
    note: z.string().nullish(),
  }),
);

const getCoverageBody = lazy(() =>
  z.object({
    channel: z.object({
      youtube_channel_id: z.string().optional(),
      searchable_videos: z.number().nullish(),
      indexed_through: z.string().nullish(),
      search_indexed_through: z.string().nullish(),
    }),
  }),
);

export const appsEpisodesTool: ToolSpec<ReturnType<typeof getEpisodesInput>> = {
  name: 'arcmira_channel_episodes',
  title: 'List indexed YouTube episodes',
  description:
    'Lists the newest indexed episodes of a YouTube channel or podcast in episodes[] (not videos) with video ids, publish dates, durations and watch links, plus index freshness dates. Pass include_coverage: true to also check total searchable videos for the show.',
  annotations: READ_ONLY,
  get inputSchema() {
    return getEpisodesInput();
  },
  async run(input, { api, call }) {
    const named: Record<string, unknown>[] = [];
    const channel = await resolveIds(api, APPS_SURFACE, 'channel', [input.channel], named, call.id, { channel: true });
    if (!channel.ok) return channel.result;
    const channelId = channel.ids![0]!;
    const resolved = named.length ? named : undefined;
    const [videosAnswer, covAnswer] = await Promise.all([
      api.get(`/v1/channels/${channelId}/videos`, {
        after: input.after,
        before: input.before,
        limit: input.limit ?? 10,
        cursor: input.cursor,
      }),
      input.include_coverage ? api.get(`/v1/channels/${channelId}/coverage`) : Promise.resolve(null),
    ]);
    if (!videosAnswer.ok) return APPS_SURFACE.refusal(videosAnswer.error, defined({ ...videosAnswer.body, resolved, call_id: call.id }));
    const parsed = getEpisodesBody().safeParse(videosAnswer.body);
    if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
    let coverage: Record<string, unknown> | undefined;
    if (covAnswer !== null) {
      if (!covAnswer.ok) return APPS_SURFACE.refusal(covAnswer.error, defined({ ...covAnswer.body, resolved, call_id: call.id }));
      const covParsed = getCoverageBody().safeParse(covAnswer.body);
      if (covParsed.success) {
        coverage = defined({
          searchable_videos: covParsed.data.channel.searchable_videos,
          indexed_through: covParsed.data.channel.indexed_through,
          search_indexed_through: covParsed.data.channel.search_indexed_through,
        });
      }
    }
    const data = parsed.data;
    const dates = datesNote(data.freshness, data.window, data.episodes.length > 0);
    const result = defined({
      channel: data.channel ? defined({ id: data.channel.id, youtube_channel_id: data.channel.youtube_channel_id, name: data.channel.name }) : undefined,
      episodes: data.episodes.map((ep) =>
        defined({
          video_id: ep.video_id,
          title: ep.title,
          published_at: ep.published_at,
          duration_seconds: ep.duration_seconds,
          view_count: ep.view_count,
          watch_url: watchUrlFor(ep.watch_url, ep.video_id),
        }),
      ),
      window: APPS_SURFACE.known(data.window, ['after', 'before']),
      indexed_through: data.indexed_through,
      index_age_days: data.index_age_days,
      as_of: data.as_of,
      has_more: data.has_more,
      next_cursor: data.next_cursor,
      coverage,
      note: joined(dates, APPS_SURFACE.note(data.note)),
      resolved,
    });
    return okResult(data.episodes.length === 0 ? { ...result, call_id: call.id } : result);
  },
};

// ---------------------------------------------------------------------------
// 6. arcmira_list_monitors (GET /v1/monitors, optional trackers & Slack workspaces)
// ---------------------------------------------------------------------------

const getListMonitorsInput = lazy(() =>
  z.object({
    monitor_id: z.string().trim().min(1).max(100).optional().describe('Optional monitor id to also list the trackers currently followed in that monitor.'),
    include_slack: z.boolean().optional().describe('When true, also list Slack workspaces connected to this account for Slack alert delivery.'),
    intent: intentParam,
  }),
);

const getMonitorRow = lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    paused: z.boolean().optional(),
    notify_frequency: z.string().nullish(),
    notify_emails: z.array(z.string()).optional(),
    notify_slack: z.boolean().optional(),
    notify_webhook: z.boolean().optional(),
    webhook_url: z.string().nullish(),
    webhook_secret: z.string().nullish(),
    digest_day: z.string().nullish(),
    digest_time: z.string().nullish(),
    tracker_count: z.number().optional(),
    slack_integration: z.object({ team_name: z.string().nullish(), channel_name: z.string().nullish() }).nullish(),
  }),
);

function shapeMonitor(m: z.output<ReturnType<typeof getMonitorRow>>): Record<string, unknown> {
  return defined({
    id: m.id,
    name: m.name,
    paused: m.paused,
    notify_frequency: m.notify_frequency,
    notify_emails: m.notify_emails,
    notify_slack: m.notify_slack,
    notify_webhook: m.notify_webhook,
    webhook_url: m.webhook_url,
    webhook_secret: m.webhook_secret,
    digest_day: m.digest_day,
    digest_time: m.digest_time,
    tracker_count: m.tracker_count,
    slack_integration: m.slack_integration ? defined({ team_name: m.slack_integration.team_name, channel_name: m.slack_integration.channel_name }) : undefined,
  });
}

const getMonitorListBody = lazy(() => z.object({ monitors: z.array(getMonitorRow()) }));
const getTrackersBody = lazy(() =>
  z.object({
    trackers: z.array(
      z.object({
        id: z.string(),
        entity_name: z.string(),
        entity_type: z.string(),
        display_name: z.string().nullish(),
        paused: z.boolean(),
        last_notified_at: z.string().nullish(),
      }),
    ),
  }),
);
const getSlackListBody = lazy(() =>
  z.object({
    integrations: z.array(
      z.object({
        id: z.string(),
        team_name: z.string(),
        default_channel_id: z.string().nullish(),
        channels: z.array(z.object({ id: z.string(), name: z.string().nullish() })).optional(),
      }),
    ),
  }),
);

export const appsListMonitorsTool: ToolSpec<ReturnType<typeof getListMonitorsInput>> = {
  name: 'arcmira_list_monitors',
  title: 'List Arcmira monitors',
  description:
    'Lists the account monitors that watch YouTube and podcasts for new mentions, including delivery cadence, recipients and pause state. Pass monitor_id to inspect the trackers inside one monitor, or include_slack: true to see connected Slack workspaces.',
  annotations: READ_ONLY_ACCOUNT,
  get inputSchema() {
    return getListMonitorsInput();
  },
  async run(input, { api, call }) {
    const [monitorsAnswer, trackersAnswer, slackAnswer] = await Promise.all([
      api.get('/v1/monitors'),
      input.monitor_id ? api.get(`/v1/monitors/${encodeURIComponent(input.monitor_id)}/trackers`) : Promise.resolve(null),
      input.include_slack ? api.get('/v1/integrations/slack') : Promise.resolve(null),
    ]);
    if (!monitorsAnswer.ok) return APPS_SURFACE.refusal(monitorsAnswer.error, defined({ ...monitorsAnswer.body, call_id: call.id }));
    const parsed = getMonitorListBody().safeParse(monitorsAnswer.body);
    if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });

    let trackers: Record<string, unknown>[] | undefined;
    if (trackersAnswer !== null) {
      if (!trackersAnswer.ok) return APPS_SURFACE.refusal(trackersAnswer.error, defined({ ...trackersAnswer.body, call_id: call.id }));
      const parsedTrackers = getTrackersBody().safeParse(trackersAnswer.body);
      if (!parsedTrackers.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
      trackers = parsedTrackers.data.trackers.map((t) =>
        defined({
          id: t.id,
          entity_name: t.entity_name,
          entity_type: t.entity_type,
          display_name: t.display_name,
          paused: t.paused,
          last_notified_at: t.last_notified_at,
        }),
      );
    }

    let slack_workspaces: Record<string, unknown>[] | undefined;
    if (slackAnswer !== null) {
      if (!slackAnswer.ok) return APPS_SURFACE.refusal(slackAnswer.error, defined({ ...slackAnswer.body, call_id: call.id }));
      const parsedSlack = getSlackListBody().safeParse(slackAnswer.body);
      if (!parsedSlack.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
      slack_workspaces = parsedSlack.data.integrations.map((s) =>
        defined({
          id: s.id,
          team_name: s.team_name,
          default_channel_id: s.default_channel_id,
          channels: s.channels?.map((ch) => defined({ id: ch.id, name: ch.name })),
        }),
      );
    }

    return okResult(
      defined({
        monitors: parsed.data.monitors.map(shapeMonitor),
        ...(trackers !== undefined ? { monitor_id: input.monitor_id, trackers } : {}),
        ...(slack_workspaces !== undefined ? { slack_workspaces } : {}),
      }),
    );
  },
};

// ---------------------------------------------------------------------------
// 7. arcmira_list_alerts (GET /v1/alerts or GET /v1/monitors/{id}/alerts)
// ---------------------------------------------------------------------------

const getListAlertsInput = lazy(() =>
  z.object({
    monitor_id: z.string().trim().min(1).max(100).optional().describe('Optional monitor id to read alerts for one monitor; omit for recent alerts across all monitors.'),
    since: date('Optional ISO date or timestamp when monitor_id is omitted; defaults to the last 7 days.'),
    limit: z.number().int().min(1).max(100).optional().describe('Maximum alerts to return, 1 to 100. Default 25.'),
    intent: intentParam,
  }),
);

const getMonitorAlertsBody = lazy(() =>
  z.object({
    alerts: z.array(
      z.object({
        mention_id: z.string().nullish(),
        video_id: z.string().nullish(),
        entity_id: z.string().nullish(),
        tracker_id: z.string().nullish(),
        channel: z.string().nullish(),
        created_at: z.string().nullish(),
        tracker: z.object({ entity_name: z.string().nullish(), display_name: z.string().nullish() }).nullish(),
      }),
    ),
    has_more: z.boolean().optional(),
  }),
);

const getAccountAlertsBody = lazy(() =>
  z.object({
    since: z.string().nullish(),
    alerts: z.array(
      z.object({
        entity_id: z.string().nullish(),
        mention_ids: z.array(z.string()).optional(),
        video_id: z.string().nullish(),
        video_title: z.string().nullish(),
        sent_at: z.string().nullish(),
        monitor: z.object({ id: z.string(), name: z.string().nullish() }).nullish(),
        tracker: z.object({ id: z.string(), entity_name: z.string(), entity_type: z.string(), display_name: z.string().nullish() }).nullish(),
      }),
    ),
    has_more: z.boolean().optional(),
  }),
);

export const appsListAlertsTool: ToolSpec<ReturnType<typeof getListAlertsInput>> = {
  name: 'arcmira_list_alerts',
  title: 'List Arcmira monitor alerts',
  description:
    'Lists recent YouTube and podcast mention alerts delivered by your account monitors, newest first, with matched tracker names, video ids and watch links. Pass monitor_id for one monitor, or omit it for recent alerts across all monitors.',
  annotations: READ_ONLY_ACCOUNT,
  get inputSchema() {
    return getListAlertsInput();
  },
  async run(input, { api, call }) {
    if (input.monitor_id) {
      const answer = await api.get(`/v1/monitors/${encodeURIComponent(input.monitor_id)}/alerts`, { limit: input.limit ?? 25 });
      if (!answer.ok) return APPS_SURFACE.refusal(answer.error, defined({ ...answer.body, call_id: call.id }));
      const parsed = getMonitorAlertsBody().safeParse(answer.body);
      if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
      const alerts = parsed.data.alerts.map((a) =>
        defined({
          mention_id: a.mention_id,
          video_id: a.video_id,
          watch_url: watchUrlFor(undefined, a.video_id),
          entity_id: a.entity_id,
          tracker_id: a.tracker_id,
          tracker_name: a.tracker?.display_name ?? a.tracker?.entity_name,
          delivery_channel: a.channel,
          created_at: a.created_at,
        }),
      );
      return okResult(defined({ monitor_id: input.monitor_id, alerts, has_more: parsed.data.has_more }));
    }

    const answer = await api.get('/v1/alerts', { since: input.since, limit: input.limit ?? 25 });
    if (!answer.ok) return APPS_SURFACE.refusal(answer.error, defined({ ...answer.body, call_id: call.id }));
    const parsed = getAccountAlertsBody().safeParse(answer.body);
    if (!parsed.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
    const alerts = parsed.data.alerts.map((a) =>
      defined({
        monitor_id: a.monitor?.id,
        monitor_name: a.monitor?.name,
        tracker_id: a.tracker?.id,
        tracker_name: a.tracker?.display_name ?? a.tracker?.entity_name,
        entity_type: a.tracker?.entity_type,
        entity_id: a.entity_id,
        video_id: a.video_id,
        video_title: a.video_title,
        watch_url: watchUrlFor(undefined, a.video_id),
        mention_ids: a.mention_ids,
        sent_at: a.sent_at,
      }),
    );
    return okResult(defined({ since: parsed.data.since, alerts, has_more: parsed.data.has_more }));
  },
};

// ---------------------------------------------------------------------------
// Shared monitor helpers for create & update
// ---------------------------------------------------------------------------

const getExactNameItem = lazy(() =>
  z.object({
    name: z.string().trim().min(1).max(120).describe('Exact name to watch, or a YouTube channel id (UC plus 22 characters) when type is channel.'),
    type: z.enum(['person', 'organization', 'product', 'topic', 'channel']).describe('Entity type: person, organization, product, topic or channel.'),
    person_match_mode: z.enum(['mentions', 'appearances', 'both']).optional().describe('For person trackers only: mentions, appearances or both.'),
  }),
);

const getMonitorMutationBody = lazy(() => z.object({ monitor: getMonitorRow() }));
const getAddEntitiesBody = lazy(() =>
  z.object({
    monitor_id: z.string().optional(),
    results: z.array(
      z.object({
        entity_id: z.string().optional(),
        canonical_entity_id: z.string().nullish(),
        name: z.string().optional(),
        type: z.string().optional(),
        tracker_id: z.string().nullish(),
        created: z.boolean().optional(),
        attached: z.boolean(),
        reason: z.string().nullish(),
        current_monitor_id: z.string().nullish(),
      }),
    ),
  }),
);

async function resolveSlackTarget(
  api: ApiClient,
  callId: string,
  notifySlack: boolean | undefined,
  integrationId: string | undefined,
  channelId: string | undefined,
): Promise<{ ok: true; slack_integration_id?: string; slack_channel_id?: string } | { ok: false; result: ToolResult }> {
  if (!notifySlack || integrationId) return { ok: true, slack_integration_id: integrationId, slack_channel_id: channelId };
  const slack = await api.get('/v1/integrations/slack');
  if (!slack.ok) return { ok: false, result: APPS_SURFACE.refusal(slack.error, { ...slack.body, call_id: callId }) };
  const parsed = getSlackListBody().safeParse(slack.body);
  if (!parsed.success) return { ok: false, result: APPS_SURFACE.refusal(unreadable(), { call_id: callId }) };
  const list = parsed.data.integrations;
  if (list.length === 0) {
    return {
      ok: false,
      result: APPS_SURFACE.refusal(localError('invalid_request_error', 'slack_not_connected', 'No Slack workspace is connected to this account.'), {
        call_id: callId,
      }),
    };
  }
  if (list.length > 1) {
    return {
      ok: false,
      result: APPS_SURFACE.refusal(
        localError('invalid_request_error', 'slack_workspace_required', 'Multiple Slack workspaces are connected. Pass slack_integration_id from options.'),
        { call_id: callId, options: list.map(({ id, team_name }) => ({ id, label: team_name })) },
      ),
    };
  }
  const only = list[0]!;
  return { ok: true, slack_integration_id: only.id, slack_channel_id: channelId ?? only.default_channel_id ?? undefined };
}

async function normalizeExactNames(
  api: ApiClient,
  items: z.output<ReturnType<typeof getExactNameItem>>[] | undefined,
  named: Record<string, unknown>[],
  callId: string,
): Promise<{ ok: true; names: Array<Record<string, unknown>> | undefined } | { ok: false; result: ToolResult }> {
  if (!items?.length) return { ok: true, names: undefined };
  const resolvedItems = await Promise.all(
    items.map(async (item) => {
      if (item.type === 'channel' && !CHANNEL_ID.test(item.name)) {
        const localNamed: Record<string, unknown>[] = [];
        const resolved = await resolveIds(api, APPS_SURFACE, 'channel', [item.name], localNamed, callId, { channel: true });
        if (!resolved.ok) return resolved;
        return { ok: true as const, item, targetName: resolved.ids![0]!, localNamed };
      }
      return { ok: true as const, item, targetName: item.name, localNamed: [] as Record<string, unknown>[] };
    }),
  );
  const out: Array<Record<string, unknown>> = [];
  for (const res of resolvedItems) {
    if (!res.ok) return res;
    if (res.localNamed.length) named.push(...res.localNamed);
    out.push(
      defined({
        name: res.targetName,
        type: res.item.type,
        person_match_mode: res.item.type === 'person' ? res.item.person_match_mode : undefined,
      }),
    );
  }
  return { ok: true, names: out };
}

function shapeAttachResults(results: z.output<ReturnType<typeof getAddEntitiesBody>>['results']): Record<string, unknown>[] {
  return results.map((row) =>
    defined({
      entity_id: row.entity_id,
      canonical_entity_id: row.canonical_entity_id,
      name: row.name,
      type: row.type,
      tracker_id: row.tracker_id,
      created: row.created,
      attached: row.attached,
      reason: row.reason,
      current_monitor_id: row.current_monitor_id,
    }),
  );
}

// ---------------------------------------------------------------------------
// 8. arcmira_create_monitor (POST /v1/monitors + optional POST /v1/monitors/{id}/entities)
// ---------------------------------------------------------------------------

const getCreateMonitorInput = lazy(() =>
  z.object({
    name: z.string().trim().min(1).max(100).describe('Display name for the new monitor, 1 to 100 characters.'),
    notify_frequency: z.enum(['realtime', 'hourly', 'daily']).describe('Delivery cadence: realtime (as episodes are analyzed), hourly or daily.'),
    entities: z
      .array(z.string().trim().min(2).max(120))
      .max(20)
      .optional()
      .describe('Up to 20 indexed people, companies, brands or products to follow: names as written, or entity ids (ent_ and a number).'),
    exact_names: z
      .array(getExactNameItem())
      .max(20)
      .optional()
      .describe('Up to 20 exact names not yet in the index (or YouTube channels) to follow in this monitor.'),
    person_match_mode: z
      .enum(['mentions', 'appearances', 'both'])
      .optional()
      .describe('For person trackers added here: mentions (default), appearances or both.'),
    notify_emails: z.array(z.string().email()).max(20).optional().describe('Optional email recipients for alerts. Omit to use the account email when no Slack or webhook target is set.'),
    notify_slack: z.boolean().optional().describe('Enable Slack alert delivery to a connected Slack workspace.'),
    slack_integration_id: z.string().trim().min(1).max(100).optional().describe('Slack workspace integration id when multiple workspaces are connected.'),
    slack_channel_id: z.string().trim().min(1).max(100).optional().describe('Slack channel id to deliver alerts to.'),
    notify_webhook: z.boolean().optional().describe('Enable HMAC-signed webhook delivery for alerts.'),
    webhook_url: z.string().url().optional().describe('HTTPS destination URL when notify_webhook is true.'),
    digest_day: z.string().trim().min(1).max(20).optional().describe('Optional digest day name, like monday.'),
    digest_time: z.string().trim().min(4).max(10).optional().describe('Daily digest send hour as HH:MM in account timezone, like 09:00.'),
    intent: intentParam,
  }),
);

export const appsCreateMonitorTool: ToolSpec<ReturnType<typeof getCreateMonitorInput>> = {
  name: 'arcmira_create_monitor',
  title: 'Create an Arcmira monitor',
  description:
    'Creates a new Arcmira monitor that sends alerts by email, Slack or webhook whenever tracked people, brands, topics or channels are mentioned on YouTube and podcasts. Resolves entity names before creating and attaches all requested trackers. Each call creates a new monitor; confirm the name, tracked subjects and delivery settings with the user first.',
  annotations: CREATE_MONITOR_ANNOTATIONS,
  get inputSchema() {
    return getCreateMonitorInput();
  },
  async run(input, { api, call }) {
    const entityNamed: Record<string, unknown>[] = [];
    const exactNamed: Record<string, unknown>[] = [];
    const [entityIds, exactNames, slack] = await Promise.all([
      resolveIds(api, APPS_SURFACE, 'entities', input.entities, entityNamed, call.id),
      normalizeExactNames(api, input.exact_names, exactNamed, call.id),
      resolveSlackTarget(api, call.id, input.notify_slack, input.slack_integration_id, input.slack_channel_id),
    ]);
    if (!entityIds.ok) return entityIds.result;
    if (!exactNames.ok) return exactNames.result;
    if (!slack.ok) return slack.result;

    const named = [...entityNamed, ...exactNamed];
    const resolved = named.length ? named : undefined;
    const totalTrackers = (entityIds.ids?.length ?? 0) + (exactNames.names?.length ?? 0);
    const createBody = defined({
      name: input.name,
      notify_frequency: input.notify_frequency,
      notify_emails: input.notify_emails,
      notify_slack: input.notify_slack,
      slack_integration_id: slack.slack_integration_id,
      slack_channel_id: slack.slack_channel_id,
      notify_webhook: input.notify_webhook,
      webhook_url: input.webhook_url,
      digest_day: input.digest_day,
      digest_time: input.digest_time,
      trackers_needed: totalTrackers > 0 ? totalTrackers : undefined,
    });
    const created = await api.post('/v1/monitors', createBody, { idempotencyKey: crypto.randomUUID() });
    if (!created.ok) return APPS_SURFACE.refusal(created.error, defined({ ...created.body, resolved, call_id: call.id }));
    const parsedCreate = getMonitorMutationBody().safeParse(created.body);
    if (!parsedCreate.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });

    let attached: Record<string, unknown>[] | undefined;
    if (totalTrackers > 0) {
      const attachBody = defined({
        entity_ids: entityIds.ids?.length ? [...new Set(entityIds.ids)] : undefined,
        names: exactNames.names,
        person_match_mode: input.person_match_mode,
      });
      const attachAnswer = await api.post(`/v1/monitors/${encodeURIComponent(parsedCreate.data.monitor.id)}/entities`, attachBody, {
        idempotencyKey: crypto.randomUUID(),
      });
      if (!attachAnswer.ok) {
        return APPS_SURFACE.refusal(attachAnswer.error, defined({ ...attachAnswer.body, resolved, call_id: call.id }));
      }
      const parsedAttach = getAddEntitiesBody().safeParse(attachAnswer.body);
      if (parsedAttach.success) attached = shapeAttachResults(parsedAttach.data.results);
    }

    return okResult(
      defined({
        monitor: shapeMonitor(parsedCreate.data.monitor),
        attached,
        resolved,
      }),
    );
  },
};

// ---------------------------------------------------------------------------
// 9. arcmira_update_monitor (PATCH /v1/monitors/{id} and/or POST /v1/monitors/{id}/entities)
// ---------------------------------------------------------------------------

const getUpdateMonitorInput = lazy(() =>
  z.object({
    monitor_id: z.string().trim().min(1).max(100).describe('Monitor id from your account monitors list.'),
    name: z.string().trim().min(1).max(100).optional().describe('New display name for the monitor.'),
    paused: z.boolean().optional().describe('Set true to pause alert delivery without deleting the monitor, or false to resume.'),
    notify_frequency: z.enum(['realtime', 'hourly', 'daily']).optional().describe('Updated delivery cadence: realtime, hourly or daily.'),
    notify_emails: z.array(z.string().email()).max(20).optional().describe('Updated list of email alert recipients.'),
    notify_slack: z.boolean().optional().describe('Enable or disable Slack alert delivery.'),
    slack_integration_id: z.string().trim().min(1).max(100).optional().describe('Slack workspace integration id.'),
    slack_channel_id: z.string().trim().min(1).max(100).optional().describe('Slack channel id for alerts.'),
    notify_webhook: z.boolean().optional().describe('Enable or disable webhook alert delivery.'),
    webhook_url: z.string().url().optional().describe('Updated HTTPS webhook URL.'),
    digest_day: z.string().trim().min(1).max(20).optional().describe('Updated digest day name.'),
    digest_time: z.string().trim().min(4).max(10).optional().describe('Updated daily digest send hour as HH:MM.'),
    add_entities: z
      .array(z.string().trim().min(2).max(120))
      .max(20)
      .optional()
      .describe('Up to 20 indexed people, companies, brands or products to add to this monitor: names as written, or entity ids.'),
    add_exact_names: z
      .array(getExactNameItem())
      .max(20)
      .optional()
      .describe('Up to 20 exact names or YouTube channels to add to this monitor.'),
    person_match_mode: z
      .enum(['mentions', 'appearances', 'both'])
      .optional()
      .describe('For person trackers added here: mentions (default), appearances or both.'),
    intent: intentParam,
  }),
);

export const appsUpdateMonitorTool: ToolSpec<ReturnType<typeof getUpdateMonitorInput>> = {
  name: 'arcmira_update_monitor',
  title: 'Update an Arcmira monitor',
  description:
    'Updates an existing Arcmira monitor: pauses or resumes alert delivery, changes cadence or email, Slack and webhook targets, or adds people, brands, topics or channels to follow. Nothing is deleted. Confirm changes with the user before updating an existing monitor.',
  annotations: UPDATE_MONITOR_ANNOTATIONS,
  get inputSchema() {
    return getUpdateMonitorInput();
  },
  async run(input, { api, call }) {
    const entityNamed: Record<string, unknown>[] = [];
    const exactNamed: Record<string, unknown>[] = [];
    const [entityIds, exactNames, slack] = await Promise.all([
      resolveIds(api, APPS_SURFACE, 'add_entities', input.add_entities, entityNamed, call.id),
      normalizeExactNames(api, input.add_exact_names, exactNamed, call.id),
      resolveSlackTarget(api, call.id, input.notify_slack, input.slack_integration_id, input.slack_channel_id),
    ]);
    if (!entityIds.ok) return entityIds.result;
    if (!exactNames.ok) return exactNames.result;
    if (!slack.ok) return slack.result;

    const named = [...entityNamed, ...exactNamed];

    const patchBody = defined({
      name: input.name,
      paused: input.paused,
      notify_frequency: input.notify_frequency,
      notify_emails: input.notify_emails,
      notify_slack: input.notify_slack,
      slack_integration_id: slack.slack_integration_id,
      slack_channel_id: slack.slack_channel_id,
      notify_webhook: input.notify_webhook,
      webhook_url: input.webhook_url,
      digest_day: input.digest_day,
      digest_time: input.digest_time,
    });
    const hasPatch = Object.keys(patchBody).length > 0;
    const hasAdditions = (entityIds.ids?.length ?? 0) + (exactNames.names?.length ?? 0) > 0;
    if (!hasPatch && !hasAdditions) {
      return APPS_SURFACE.refusal(
        localError('invalid_request_error', 'invalid_request', 'Specify at least one field to update, or entities to add to the monitor.'),
        { call_id: call.id },
      );
    }

    const resolved = named.length ? named : undefined;
    const encodedId = encodeURIComponent(input.monitor_id);
    let monitor: Record<string, unknown> | undefined;
    if (hasPatch) {
      const updated = await api.patch(`/v1/monitors/${encodedId}`, patchBody, { idempotencyKey: crypto.randomUUID() });
      if (!updated.ok) return APPS_SURFACE.refusal(updated.error, defined({ ...updated.body, resolved, call_id: call.id }));
      const parsedUpdate = getMonitorMutationBody().safeParse(updated.body);
      if (!parsedUpdate.success) return APPS_SURFACE.refusal(unreadable(), { call_id: call.id });
      monitor = shapeMonitor(parsedUpdate.data.monitor);
    }

    let attached: Record<string, unknown>[] | undefined;
    if (hasAdditions) {
      const attachBody = defined({
        entity_ids: entityIds.ids?.length ? [...new Set(entityIds.ids)] : undefined,
        names: exactNames.names,
        person_match_mode: input.person_match_mode,
      });
      const attachAnswer = await api.post(`/v1/monitors/${encodedId}/entities`, attachBody, { idempotencyKey: crypto.randomUUID() });
      if (!attachAnswer.ok) return APPS_SURFACE.refusal(attachAnswer.error, defined({ ...attachAnswer.body, resolved, call_id: call.id }));
      const parsedAttach = getAddEntitiesBody().safeParse(attachAnswer.body);
      if (parsedAttach.success) attached = shapeAttachResults(parsedAttach.data.results);
    }

    return okResult(
      defined({
        monitor_id: input.monitor_id,
        monitor,
        attached,
        resolved,
      }),
    );
  },
};
