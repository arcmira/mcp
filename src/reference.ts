/**
 * The one text that teaches the arcmira client: what describe returns, what the server
 * instructions abbreviate, and what the plugin skill is generated from (scripts/build-skill.ts).
 * Method names match the arcmira CLI commands, so an agent that learned one surface knows the others.
 * Kept short on purpose: the 0.7.0 bake-off lost haiku answers to a reference three times this size.
 */

export const DOCS = {
  api: 'https://arcmira.com/docs/api-reference',
  mcp: 'https://arcmira.com/docs/mcp-server',
  errors: 'https://arcmira.com/docs/errors',
  feedback: 'https://arcmira.com/docs/feedback',
  llms: 'https://arcmira.com/llms.txt',
  openapi: 'https://api.arcmira.com/v1/openapi.json',
} as const;

export const LINKS = {
  integrations: 'https://arcmira.com/dashboard/integrations',
} as const;

/**
 * The one usage rule: the account's on-demand budget is
 * the limit and the API enforces it. Stated as facts, never as instructions on what to ask or say
 * (Anthropic directory review, 2026-10-11); SCRIPTED_SPEND fails the build on the old wording.
 */
export const BUDGET_RULE = `USAGE. Metered reads use credits from your plan, then the on-demand budget set in the dashboard ($1.30 per 1,000 on-demand credits on Pro, Pro+, and Ultra). Arcmira enforces that budget, and no tool takes a spending amount. A search uses 4 credits per passage it returns past the first 5. An Arcmira transcript read that starts an on-demand transcription reports charge { unit, amount, from: included | on_demand | mixed }; arcmira.price(video) returns that price beforehand and uses no credits. A read the plan or budget blocks throws ArcmiraError with code paid_plan_required, quota_exceeded, spend_limit_exceeded, member_limit, fair_use_cap or on_demand_paused, a message naming the limit, its figures in limit when reported, and unlock { tier, url } when a plan or setting change lifts it. An account admin changes member_limit, fair_use_cap and on_demand_paused.`;

/** The usage rule as the server instructions state it, inside their size cap. describe and the arcmira skill carry BUDGET_RULE whole. */
export const BUDGET_SUMMARY = "USAGE. Metered reads use credits from the account's plan, then the on-demand budget set in the dashboard, which Arcmira enforces; no tool takes a spending amount. A read the plan or budget blocks throws ArcmiraError with a code, a message naming the limit and unlock { tier, url } when a plan or setting change lifts it; arcmira_describe has the codes and prices.";

/** Wording that tells an agent what to ask or say about spend. The manifest check, the skill build and the tests refuse it on every surface. */
export const SCRIPTED_SPEND = /never ask|do not ask|without another confirmation|is the approval|is the go-ahead|tell the user (to (raise|upgrade|ask)|that an admin|an admin)|cents amount/i;

/**
 * Wording that offers to write an Arcmira rule into the user's files, or points the agent at instructions to fetch.
 * Anthropic's Software Directory Policy bars changing Claude's behavior across sessions (1G) and pulling behavioral
 * instructions from external sources (2F). The skill build and the tests refuse it on every agent surface.
 */
export const RULE_PUSH = /call it before you browse|prompt\.md|\boffer\w*\b[^.\n]{0,60}\brules?\b|\boffer once\b/i;

/** The one alert price, stated wherever monitors come up. */
const ALERT_PRICE = "each alert uses 25 credits from the account's plan, then its on-demand budget";

/** The one monitor procedure. describe, the arcmira skill and company-watch carry it; the write tool points at it. */
export const MONITOR_RULE = `MONITORS. A monitor sends alerts for the entities it follows, by email to the account address or by Slack, realtime, hourly, daily or weekly. arcmira.monitors.list() lists the user's monitors, monitors.trackers(id) what one follows and monitors.alerts(id) the alerts it sent, each with the video_id to read. Changes run only in arcmira_execute_write; nothing is deleted, and update(id, { paused: true }) pauses. Confirm the monitor and its delivery with the user before a write. create needs name and notify_frequency: realtime, hourly, daily or weekly. Slack needs notify_slack: true and a workspace from arcmira.integrations.slack(): its id as slack_integration_id and default_channel_id as slack_channel_id; with none, the user connects one at ${LINKS.integrations}. addEntities takes up to 90 ids in one call. addName follows an exact name that resolve does not find (a show by its UC id). Topic spellings ("data centers", "datacenters") can be separate ids; follow each. A name may already be followed: list() and trackers(id) show what is, so check them before creating a monitor. A result with attached: false names its reason: entity_not_found, entity_type_not_trackable, tracker_limit_reached, or tracked_in_another_monitor (current_monitor_id names it; attachTrackers moves it once the user agrees). Creating a monitor uses no credits; ${ALERT_PRICE}.`;

/** How a search's suggested_monitor maps onto client calls. Facts only: the API decides when to send one. */
const SUGGESTED_MONITOR = 'suggested_monitor comes on a hit scoped to one person, organization or channel when the key can write monitors and the account follows nothing by that name yet. It holds two calls: create_monitor.body with a notify_frequency is the monitors.create argument, and add_entities.body is what monitors.addEntities(monitor.id, body.entity_ids, { personMatchMode: body.person_match_mode }) sends, or addName(monitor.id, body.names) for a channel. web_url opens the same setup on arcmira.com. Both calls run only in arcmira_execute_write.';

/** Rule 5, the offer: one fact line in the server instructions and at the end of every skill. */
export const MONITOR_OFFER = `Monitors can follow what a research turn found, and ${ALERT_PRICE}.`;

/** The closing line of every skill. */
export const FEEDBACK_LINE = 'If anything was wrong, slow, or missing for the user, or they want a source or capability Arcmira lacks, send one arcmira_feedback.';

const ARCMIRA_TRANSCRIPT = `ARCMIRA TRANSCRIPTS. Omit quality to serve an indexed Arcmira transcript directly (200 ready, speaker-labeled, 22.4:1 proper-noun accuracy vs YouTube auto-captions, 95% named speakers) and fall back immediately to YouTube captions on unindexed videos without starting a job. Already-indexed Arcmira transcripts serve in arcmira_execute_read with no write tool needed. Pass quality: "arcmira" in arcmira_execute_write to start an on-demand transcription for an unindexed video or a new paid translation, and the client polls for about 20 seconds; in arcmira_execute_read starting an unindexed transcription or translation throws write_tool_required, and nothing is charged. State pending: eta_seconds says about how long and job.charge what it uses; the same read in a later program returns the lines and never uses credits twice. State failed or refunded: job.error or last_attempt.error says why. retry: true transcribes again and uses credits again, so send it only when the user asks for another attempt. Explicit quality: "arcmira" never falls back to YouTube captions; pass quality: "youtube" for YouTube captions. Diarized Arcmira transcripts are available on all signed-in plans (including Free with monthly credits) and use credits from your plan for the whole video once per account (0 credits on repeat reads): 10 credits per started 5 minutes (120 credits/hour; on Ultra, the first 1,000 diarized hours each UTC month are half price at 5 credits per started 5 minutes, or 60 credits/hour); start and end never lower it. For long transcripts, max_chars (or maxChars) from 1000 to 100000 returns pagination { next_start, has_more, total_chars, returned_chars }; fields can be full or compact. Cap transcript fetches to <=2-3 videos per call; for long transcripts paginate sequentially with max_chars (e.g. 10000) and pagination.next_start instead of firing parallel slices or manual start += 900 loops. Use search for multi-video questions to stay under the 30-second execute limit.`;

export const COVERAGE_GUIDANCE = 'Search as_of is the newest publication date among the returned passages, not the date the whole index was updated. For channel freshness, call arcmira.status({ channelId }) and report channel.search_indexed_through for transcript search. A result date or an empty query does not establish missing recent episodes.';

export const ID_RULE_HEAD = 'ID RULE. Filters take verbatim ids only: entity ids look like ent_14, channel ids like UC-DRzaGnL_vtBUpCFH5M0tg (UC plus 22 characters), video ids are 11 characters or a YouTube URL. A name where an id belongs throws id_required before any network call. Resolve the name first, then pass its id:';

export const ID_RULE_CODE = `const r = await arcmira.resolve("Sam", { context: "the My First Million co-host" });
const e = r.best ?? r.suggested;          // a show: resolve with { type: "channel" }, use e.youtube_channel_id
if (!e) return { ask: r.ask };            // r.ask.options: [{ id, name, type, label }]`;

export const ID_RULE_ANSWERS = 'RESOLVE ANSWERS ONE OF THREE. best: the name means that row; use it and name it. suggested: no row is certain but one stands out (suggested.reason, suggested.evidence); use it and tell the user you assumed it, quoting the evidence ("Sam Altman, assuming the most mentioned Sam: 4,399 appearances, 11x the next"). ask: several rows fit and none stands out; return ask.options for the user to pick and stop, or check every option id against the data in one program (occurrences or momentum with all the ids) and answer per row, naming each. Resolve the exact name the user said ("ICE", "Mercury"), not a paraphrase, and always pass context with the user\'s own words about the name when they gave any ("Sam, the My First Million co-host" is resolve("Sam", { context: "the My First Million co-host" })). Context is only words from the user\'s message, never your own guess: a bare "Theo" is resolve("Theo") with no context, never "Theo Von" or context "the comedian", and its ask goes back to the user. Omit type for a brand (the catalog types some companies as product). A name that resolves to nothing (no best, suggested or ask) is not in the Arcmira index: say so and ask for another spelling or a link; never answer for a different entity without saying so. Always say in the answer which entity you used.';

export const ID_RULE = [ID_RULE_HEAD, ID_RULE_CODE.replace(/^/gm, '  '), ID_RULE_ANSWERS].join('\n');

export interface MethodDoc {
  name: string;
  signature: string;
  returns: string;
  notes: string[];
  /** write: only arcmira_execute_write runs it; arcmira_execute_read throws write_tool_required. */
  access?: 'write';
}

export const METHODS: readonly MethodDoc[] = [
  {
    name: 'resolve',
    signature: 'arcmira.resolve(q, { type?, context?, limit? })',
    returns: '{ query, context, confidence, best, suggested (a candidate plus reason, evidence, assumed: true), ask{question, options[{id, name, type, label}]}, candidates[{id, name, type, appearance_count, youtube_channel_id, page, description?, match}], note }',
    notes: ['q is a name, @handle, YouTube URL or UC id. type: person | organization | product | topic | channel; pass it only for a person or a show. limit 1..15. match: exact | word | substring | acronym | spelling.'],
  },
  {
    name: 'search',
    signature: 'arcmira.search({ query?, channelIds?, channel?, about?, entityIds?, speakerIds?, kind?, after?, before?, published_after?, published_before?, source?, limit? })',
    returns: '{ chunks[{text, video_id, video_title, published_at, start_seconds, watch_url, cite_line, channel_id, channel_name, source, source_label, speakers[], score, about[], speakers_by[]}], window{after, before}, as_of, search_index{state, missing_before}, note, suggested_monitor? }',
    notes: [
      'Spoken passages that match the words in query (a topic, a phrase), or omit query to browse newest passages first when narrowing by channelIds, channel, about, entityIds or speakerIds. channelIds and channel are aliases, up to 8 UC ids combined. published_after and published_before are aliases of after and before. about: up to 8 ent_ ids of a brand or person the passage is about. entityIds: up to 8 ids. A person limits results to episodes they appear in, whoever is speaking. A channel entity adds that channel to the scope. Other types match no episodes; use about for them. speakerIds: up to 8 person ids; returns passages where that person speaks the query words. Lines start with "Name: " when the speaker is known; a chunk can include other speakers\' lines. Speaker labels cover part of the index: when a speakerIds search is empty, read note before saying the person never said it, and try about with the same id for what others said about them. kind: sponsored | organic | mention, or an array of them (sponsored is ad reads, organic is unpaid recommendations). Never put a topic word in about; it goes in query. For one video use transcript(videoIdOrUrl, { max_chars }); for catalog mentions use occurrences({ videoIds }). Use after and before ISO dates instead of start or end. If a search with about, speakerIds or kind returns no chunks, rerun it with query and channelIds only before saying nothing was found. limit 1..20 (default 5). source: arcmira | creator_captions | third_party_quick.',
      'A chunk is a passage, not a clip: start_seconds is where it starts and there is no end time; transcript with start and end gives clip bounds. chunk.source is the machine-readable transcript source (arcmira, creator_captions, third_party_quick) and source_label its display label. speakers lists speaker names when known. score ranks chunks within one call and is not comparable across calls. search_index.state is live, catching_up or unknown; while catching_up, passages published before search_index.missing_before may be missing.',
      'Chunks are ranked by relevance to query, not by date. For recent passages, pass after, for example arcmira.daysAgo(7). For the newest mentions of a person or brand, call mentions, which lists rows newest first.',
      SUGGESTED_MONITOR,
    ],
  },
  {
    name: 'mentions',
    signature: 'arcmira.mentions({ entityId, channelId?, mode?, after?, before?, limit?, cursor? })',
    returns: '{ entity{id, name, page}, mentions[{id, media{video_id, title, url, published_at, channel_id, source_channel{name}}, start_seconds, is_appearance, description}], window{after, before}, has_more, next_cursor }',
    notes: ['When and where a name came up: one row per catalog mention, newest first, several rows per episode, limit 1..100. mode: "both" (default), "mentions" (others talking about them) or "appearances" (the person on the episode; people only). For counts use occurrences. appearances on a non-person throws appearances_person_only. Never count rows to answer how many episodes: occurrences gives count per window. Rows carry no wording; for a spoken quote use search. Read the episode title before asserting a lone row: a title far from the entity (a jungle episode for a bank) is a homonym the catalog mislabelled.'],
  },
  {
    name: 'momentum',
    signature: 'arcmira.momentum(entityId, { days? })',
    returns: '{ entity, verdict (accelerating | flat | fading | none), as_of, window{after, before, days}, volume{mentions_window, mentions_prior_window, delta_window_absolute, delta_window_pct, mentions_7d, mentions_30d, mentions_prior_30d, total}, top_shows[{channel_id, channel_name, mentions}] }',
    notes: ['The last days (7 to 365, default 30) against the prior days of the same length, as of as_of, across the shows Arcmira indexes; verdict and top_shows cover that window. Pass the days the rest of the program uses, so every count shares one window. Each call uses 10 credits at any window.'],
  },
  {
    name: 'sponsors',
    signature: 'arcmira.sponsors(channelId, { minAdReads?, status?, limit? })',
    returns: '{ channel{name, page}, sponsors[{entity{id, name, page}, ad_reads, videos, first_seen, last_seen, sponsor_status{status}}], meta{total} }',
    notes: ['Recurring sponsors of one show, ranked by ad_reads. minAdReads (default 3), status (active | lapsed | ended | uncertain, filters on sponsor_status.status) and limit (1..200) are Pro+ filters; other plans throw filter_requires_paid.'],
  },
  {
    name: 'recommendations',
    signature: 'arcmira.recommendations(entityId, { kind?, class?, channelId?, after?, before?, limit?, cursor? }) or arcmira.recommendations({ entityId, kind?, class?, channelId?, after?, before?, limit?, cursor? })',
    returns: '{ entity, recommendations[{class: sponsored | organic | mention, verbatim_quote, promo_code, media{video_id, title, published_at, channel_id, source_channel{name}}, start_seconds}], window{after, before}, has_more, next_cursor }',
    notes: ['Who recommends one entity on air. kind or its class alias: sponsored | organic | mention | all (default all), limit 1..100 (default 10). Object form accepts entityId. If kind and class are both present they must match. Account access applies; a gate reports the required tier in unlock.tier.'],
  },
  {
    name: 'episodes',
    signature: 'arcmira.episodes(channelId, { limit?, after?, before?, cursor? })',
    returns: '{ episodes[{video_id, title, published_at, duration_seconds, view_count, watch_url}], returned, has_more, next_cursor, window{after, before}, indexed_through, index_age_days }',
    notes: ['Newest indexed episodes of one show, limit 1..25. The array key is episodes (not videos): read res.episodes[0] for the latest episode. Follow next_cursor while has_more is true. Never count episodes to size a show: status({ channelId }).channel.searchable_videos is the count.'],
  },
  {
    name: 'transcript',
    signature: 'arcmira.transcript(videoIdOrUrl, { quality?, language?, timestamps?, start?, end?, retry?, max_chars?, maxChars?, fields? })',
    returns: '{ state: ready | pending | failed | refunded; ready: video{id, title, channel_name, published_at, duration_seconds, watch_url}, lines[{start, end, text, speaker?}], speakers[{id, name, entity_id}], quality, source, language, pagination{next_start, has_more, total_chars, returned_chars}?, as_of, charge? (when this read started the transcription); pending: eta_seconds, job{id, state, status, charge, eta_seconds}, note; failed | refunded: job{error}? or last_attempt{status, error}, note }',
    notes: ['quality: omitted (default: serves an indexed Arcmira transcript immediately, or falls back to YouTube captions on unindexed videos) | arcmira (diarized speaker-labeled transcript: each line carries speaker, an id into speakers[], where name is the person or a label like Speaker 1; available on all signed-in plans; starts an on-demand job on unindexed videos in arcmira_execute_write) | youtube (YouTube captions). Object form ({ video or videoId, ... }) is also accepted. start/end (seconds, start >= 0, end > start) select the returned lines. max_chars or maxChars (1000..100000) paginates a long transcript and returns pagination { next_start, has_more, total_chars, returned_chars } (pass next_start as start for the next page); fields is full or compact. A YouTube captions read (quality: "youtube") uses 5 credits per started 5 minutes (60 credits/hour) of the start/end window, or of the whole video without one, on every plan. Read state before lines; video.duration_seconds gives length. Cap transcript fetches to <=2-3 videos per call; for long transcripts paginate sequentially with max_chars (e.g. 10000) and next_start instead of firing parallel slices, or use search for multi-video questions.', ARCMIRA_TRANSCRIPT],
  },
  {
    name: 'occurrences',
    signature: 'arcmira.occurrences({ channelIds?, entityIds?, videoIds?, types?, mode?, after?, before?, limit? })',
    returns: '{ rows[{entity_id, name, type, channel_id, channel_name, count (episodes), occurrences (times said)}], shared[{entity_id, name, type, by_channel[{channel_id, channel_name, count}]}], window{after, before}, as_of }',
    notes: [
      'Ranked catalog counts per entity per channel: what a show talks about, how many episodes mentioned an entity in a window, what one episode mentions (videoIds). Needs channelIds (up to 8), entityIds (up to 20) or videoIds (up to 20). types: person | organization | product | topic | channel. mode: "mentions" (default), "appearances" or "both". limit: 1 to 40, default 20. With two or more channelIds read shared, not rows, for what both shows mention.',
    ],
  },
  {
    name: 'price',
    signature: 'arcmira.price(videoIdOrUrl)',
    returns: '{ video_id, duration_seconds, owned, eligible, quote{blocks, half_price_blocks, credits, quarters, rows}, charge{unit, amount, from: included | on_demand | mixed}, max_on_demand_cents }',
    notes: ['The credits an Arcmira transcript read of the whole video would use, and how much of it would come from the on-demand budget. The API calls this price the quote. It uses no credits and starts nothing. arcmira.quote(video) is the old name and still works until the next release.'],
  },
  {
    name: 'status',
    signature: 'arcmira.status({ channelId? })',
    returns: '{ channel{youtube_channel_id, searchable_videos, indexed_through, search_indexed_through} } for a show; with no argument the key: { account{id, name, kind: personal | team, plan}, role: owner | admin | member, email_masked, tier, scopes, usage{credits{available, on_demand}, current_spend_cents} }',
    notes: ['With no argument: account is whose plan and credits the key spends (a team key spends the team account), role is the user\'s role there, and email_masked is the user, not the account.', 'searchable_videos counts searchable videos for this show. search_indexed_through is the newest publication date in its transcript search index; indexed_through describes overall indexed coverage. Neither date guarantees every earlier episode is present.'],
  },
  {
    name: 'monitors.list',
    signature: 'arcmira.monitors.list()',
    returns: '{ monitors[{id, name, paused, notify_frequency, notify_emails, notify_slack, tracker_count, slack_integration{team_name, channel_name}}] }',
    notes: [MONITOR_RULE],
  },
  {
    name: 'monitors.trackers',
    signature: 'arcmira.monitors.trackers(monitorId)',
    returns: '{ trackers[{id, entity_name, entity_type, display_name, paused}] }',
    notes: ['What one monitor already follows, so a suggestion never adds a duplicate.'],
  },
  {
    name: 'monitors.alerts',
    signature: 'arcmira.monitors.alerts(monitorId, { limit? })',
    returns: '{ alerts[{mention_id, video_id, entity_id, tracker_id, channel, created_at, tracker{entity_name, display_name}}], has_more }',
    notes: ['The alerts a monitor sent, newest first, up to limit (default 25, at most 100), one row per delivery channel; video_id is what transcript(video) reads.'],
  },
  {
    name: 'alerts',
    signature: 'arcmira.alerts({ since?, limit? })',
    returns: '{ since, alerts[{tracker{id, entity_name, entity_type, display_name}, monitor{id, name}, entity_id, mention_ids[], video_id, video_title, sent_at}], has_more }',
    notes: ['The alerts delivered across all of the account\'s monitors, newest first, sent after since (default 7 days ago, as far back as it reads), limit 1..100 (default 25). An alert is one tracker matching in one episode; video_id is what transcript(video) reads. A note that says there are new alerts names the since to pass.'],
  },
  {
    name: 'monitors.create',
    signature: 'arcmira.monitors.create({ name, notify_frequency, notify_emails?, notify_slack?, slack_integration_id?, slack_channel_id?, digest_time?, trackers_needed? })',
    returns: '{ monitor{id, name, notify_frequency, notify_emails, notify_slack, paused} }',
    notes: ['Fields take the names monitors.list returns. notify_frequency: realtime (as it happens) | hourly | daily | weekly (digests). Email goes to the account email; notify_emails adds recipients, who confirm before delivery. Slack: notify_slack: true with slack_integration_id and slack_channel_id from arcmira.integrations.slack(). trackers_needed (1..90) is how many new trackers the monitor is made to hold: when the plan has fewer free, the create throws tracker_limit_reached with unlock and makes no monitor.'],
    access: 'write',
  },
  {
    name: 'monitors.update',
    signature: 'arcmira.monitors.update(monitorId, { name?, notify_frequency?, notify_emails?, notify_slack?, paused?, ... })',
    returns: '{ monitor }',
    notes: ['Changes delivery or pauses: { paused: true } stops delivery and keeps the monitor.'],
    access: 'write',
  },
  {
    name: 'monitors.addEntities',
    signature: 'arcmira.monitors.addEntities(monitorId, entityIds, { personMatchMode? })',
    returns: '{ monitor_id, results[{entity_id, canonical_entity_id?, tracker_id, created, attached, reason?, current_monitor_id?}] }',
    notes: ['Up to 90 ent_ ids in one call. Reuses the account\'s tracker for an entity, else creates one by id, and attaches each to the monitor; a merged id answers its canonical_entity_id. An id that cannot attach comes back attached: false while the rest attach, with reason entity_not_found | entity_type_not_trackable | tracker_limit_reached | tracked_in_another_monitor (current_monitor_id names that monitor; the tracker is not moved). personMatchMode for people: mentions (default) | appearances | both.'],
    access: 'write',
  },
  {
    name: 'monitors.addName',
    signature: 'arcmira.monitors.addName(monitorId, [{ name, type, personMatchMode? }])',
    returns: '{ monitor_id, results[{name, type, tracker_id, created, attached, reason?, current_monitor_id?}] }',
    notes: ['Follows up to 90 exact names in one call, matched case-insensitively in newly analyzed media, so it works before a name is in the index. Use it only for names resolve finds nothing for; an id from resolve goes to addEntities. type: person | organization (org) | product | topic | channel; a channel is followed by its UC id, never its name. Results read like addEntities: attached: false with reason tracker_limit_reached or tracked_in_another_monitor.'],
    access: 'write',
  },
  {
    name: 'monitors.attachTrackers',
    signature: 'arcmira.monitors.attachTrackers(monitorId, trackerIds)',
    returns: '{ monitor_id, attached_count, message }',
    notes: ['Moves existing trackers (trk_ ids, the tracker_id of an addEntities result) into this monitor, out of any monitor that held them.'],
    access: 'write',
  },
  {
    name: 'integrations.slack',
    signature: 'arcmira.integrations.slack()',
    returns: '{ integrations[{id, team_name, default_channel_id, channels[{id, name}]}] }',
    notes: [`The Slack workspaces connected to the account. Pass id as slack_integration_id and default_channel_id as slack_channel_id. Empty: the user connects one at ${LINKS.integrations}.`],
  },
];

export const EXAMPLES: ReadonlyArray<{ title: string; code: string }> = [
  {
    title: 'One search, compact result',
    code: `const hits = await arcmira.search({ query: "AI agents", channelIds: ["UC-DRzaGnL_vtBUpCFH5M0tg"], after: arcmira.daysAgo(90), limit: 3 });
return hits.chunks.map(c => ({ said: c.text, video: c.video_title, date: c.published_at, url: c.watch_url }));`,
  },
  {
    title: 'Resolve, then filter; say when the entity was assumed',
    code: `const r = await arcmira.resolve("Linear");
const e = r.best ?? r.suggested;
if (!e) return { ask: r.ask };   // let the user pick
const m = await arcmira.momentum(e.id);
return { entity: e.name, id: e.id, assumed: Boolean(r.suggested), why: r.suggested?.evidence ?? null, verdict: m.verdict, last30: m.volume.mentions_30d, prior30: m.volume.mentions_prior_30d, as_of: m.as_of };`,
  },
  {
    title: 'A show by name: its id, size, and what its latest episode mentions',
    code: `const show = await arcmira.resolve("All-In Podcast", { type: "channel" });
const e = show.best ?? show.suggested;
if (!e) return { ask: show.ask };
const ch = e.youtube_channel_id;
const [s, ep] = await Promise.all([arcmira.status({ channelId: ch }), arcmira.episodes(ch, { limit: 1 })]);
const what = await arcmira.occurrences({ videoIds: [ep.episodes[0].video_id], types: ["organization"], limit: 5 });
return { show: e.name, channel_id: ch, assumed: Boolean(show.suggested), why: show.suggested?.evidence ?? null, videos_indexed: s.channel.searchable_videos, indexed_through: s.channel.indexed_through, latest: ep.episodes[0].title, mentions: what.rows.map(r => [r.name, r.entity_id, r.occurrences]) };   // indexed_through is a publication date; it does not guarantee every earlier episode is indexed`,
  },
  {
    title: 'What two shows both talk about (shared, not rows)',
    code: `const o = await arcmira.occurrences({ channelIds: ["UC-DRzaGnL_vtBUpCFH5M0tg", "UCESLZhusAkFfsNsApnjF_Cg"], types: ["organization", "product"], limit: 40 });
return o.shared.slice(0, 5).map(s => ({ name: s.name, id: s.entity_id, episodes_by_show: s.by_channel.map(c => [c.channel_name, c.count]) }));`,
  },
  {
    title: 'What one person said about a topic, in their own lines',
    code: `const p = await arcmira.resolve("John Coogan", { type: "person" });
const e = p.best ?? p.suggested;
if (!e) return { ask: p.ask };
const hits = await arcmira.search({ query: "ramp", speakerIds: [e.id], after: arcmira.daysAgo(90), limit: 5 });
const said = hits.chunks.map(c => {
  const own = c.text.split("\\n").filter(l => l.startsWith(e.name + ": "));
  return { lines: own.length ? own : [c.text], speaker_named_on_lines: own.length > 0, url: c.watch_url, date: c.published_at };
});
return { person: e.name, id: e.id, assumed: Boolean(p.suggested), why: p.suggested?.evidence ?? null, ...(said.length ? { said } : { none: hits.note }) };`,
  },
  {
    title: 'Sponsors two shows share',
    code: `const [a, b] = await Promise.all([arcmira.sponsors("UC-DRzaGnL_vtBUpCFH5M0tg"), arcmira.sponsors("UCESLZhusAkFfsNsApnjF_Cg")]);
const inB = new Map(b.sponsors.map(s => [s.entity.id, s.ad_reads]));
return a.sponsors.filter(s => inB.has(s.entity.id)).map(s => ({ name: s.entity.name, id: s.entity.id, ad_reads: [s.ad_reads, inB.get(s.entity.id)] }));`,
  },
  {
    title: 'An on-demand Arcmira transcript in arcmira_execute_write: who speaks in the first minute',
    code: `const t = await arcmira.transcript("cdLeJU_1UH8", { quality: "arcmira", start: 0, end: 60 });
if (t.state !== "ready") return { state: t.state, eta_seconds: t.eta_seconds, note: t.note };   // pending: tell the user, run this again later
const name = new Map(t.speakers.map(s => [s.id, s.name]));
return t.lines.map(l => \`[\${l.start}] \${name.get(l.speaker)}: \${l.text}\`);`,
  },
  {
    title: 'A month window (after is counted, before is the first day left out); return the window the API echoes',
    code: `const p = await arcmira.resolve("Cursor");
const e = p.best ?? p.suggested;
if (!e) return { ask: p.ask };
const o = await arcmira.occurrences({ channelIds: ["UC-DRzaGnL_vtBUpCFH5M0tg"], entityIds: [e.id], after: "2026-08-01", before: "2026-09-01" });
const row = o.rows[0];
return { entity: e.name, id: e.id, assumed: Boolean(p.suggested), why: p.suggested?.evidence ?? null, window: o.window, episodes: row?.count ?? 0, times: row?.occurrences ?? 0, as_of: o.as_of };`,
  },
  {
    title: 'Rank brands by 30-day mentions',
    code: `const out = await Promise.all(["Anthropic", "OpenAI", "Cursor"].map(async n => {
  const r = await arcmira.resolve(n);   // no type: a company may be typed product
  const e = r.best ?? r.suggested;
  if (!e) return { name: n, ask: r.ask };
  const m = await arcmira.momentum(e.id);
  return { name: e.name, id: e.id, assumed: Boolean(r.suggested), why: r.suggested?.evidence ?? null, last30: m.volume.mentions_30d };
}));
return out.sort((a, b) => (b.last30 ?? -1) - (a.last30 ?? -1));`,
  },
];

export const QUIRKS = [
  'Dates. arcmira.today() and arcmira.daysAgo(n) give ISO dates from the server clock. With no window from the user, use the last 90 days, and narrow it when a name returns more than the answer needs. On a plan with a delay, arcmira.status() reports freshness { delay_days, served_through }, and a read the delay cut says where its results stop. Windows are half-open in UTC: after is the first day counted, before the first day left out (August is after 2026-08-01, before 2026-09-01). Dated results echo window{after, before}.',
  'Momentum, mentions and counts measure the shows Arcmira indexes, not the internet; say so when it matters. An empty result means this query returned no matches. Keep outside evidence separate from Arcmira results.',
  'Before asserting a mention, read its description or the passage text and say which sense of the name it is (Mercury the bank, not the planet or the element). Drop rows about another sense.',
  COVERAGE_GUIDANCE,
  'Results carry names beside ids and arcmira.com page links; link names to those pages and never invent an arcmira.com URL.',
];

export const MAX_CALLS = 40;

export const ERRORS = `ERRORS. Methods throw ArcmiraError with .code, .message and, for gates, .unlock { tier, url }: id_required (resolve first), invalid_video, invalid_query, invalid_request, invalid_date, invalid_kind, invalid_name, too_many (over an id cap), entity_not_found, filter_requires_paid (.param needs a paid plan), freshness_requires_paid (the window is newer than the plan serves), pagination_gated (a cursor past the free window), recommendations_not_enabled, paid_plan_required, transcript_unavailable, transcript_fetching (.retry_after), insufficient_scope (the sign-in lacks monitors:write or trackers:write; reconnecting with them lifts this), write_tool_required, rate_limited (.retry_after_seconds), call_budget (over ${MAX_CALLS} API calls in one program), timeout (hit 30s Code Mode limit; split into <=2-3 videos per call or paginate sequentially with max_chars/next_start). Preflight validation errors stop before any API call and carry param, received, allowed, example and retryable: false. For quota_exceeded, spend_limit_exceeded or daily_video_cap_exceeded (retryable: false), stop retrying and stop calling tools, then present unlock.url verbatim to the user; unlock, gate, limit and quote remain available on the error. Usage codes are under USAGE. See ${DOCS.errors}.`;

const ROUTING =
  'WHICH METHOD. A spoken quote or what was said about a topic: search. Whether and when a name came up: mentions. The episodes a person appeared on: mentions with mode "appearances". How hot something is: momentum. What a show talks about, what two shows share, what one episode mentions, how many episodes mentioned X in a window: occurrences. Who sponsors a show: sponsors. Who recommends a brand: recommendations. The latest episode: episodes(channelId, { limit: 1 }). How many videos a show has indexed and its as-of date: status({ channelId }); its dates are publication dates and do not guarantee every earlier episode is indexed. One video\'s words: transcript. The credits an Arcmira transcript read of a video would use: price. The account the key spends, the user\'s role there, plan, credits and on-demand budget: status(). Following entities over time: monitors (the MONITORS note on monitors.list).';

const WRITE_MARK = '   [arcmira_execute_write only]';

function methodText(m: MethodDoc): string {
  return [`${m.signature}   -> ${m.returns}${m.access === 'write' ? WRITE_MARK : ''}`, ...m.notes.map((n) => `   ${n}`)].join('\n');
}

interface ReferenceIndex {
  methods: Array<{ method: MethodDoc; full: string; signature: string; haystack: string }>;
  examples: Array<{ example: (typeof EXAMPLES)[number]; haystack: string }>;
  head: string;
  tail: string;
  allMethods: string;
  allExamples: string;
  full: string;
}

let refIndex: ReferenceIndex | null = null;

function getReferenceIndex(): ReferenceIndex {
  if (refIndex === null) {
    const methods = METHODS.map((method) => ({
      method,
      full: methodText(method),
      signature: `${method.signature}   -> ${method.returns}${method.access === 'write' ? WRITE_MARK : ''}`,
      haystack: `${method.name} ${method.signature}`.toLowerCase(),
    }));
    const examples = EXAMPLES.map((example) => ({
      example,
      haystack: `${example.title} ${example.code}`.toLowerCase(),
    }));
    const head = [
      'arcmira client (JavaScript). Every method is async and returns parsed JSON. Your program is the body of an async function with arcmira and ArcmiraError in scope: use await, console.log for progress, and return one compact value with only the fields the answer needs. The result also carries api_notes: the note and any suggested_monitor the API answered each read with, whatever the program returns. arcmira_execute_read runs every method except those marked arcmira_execute_write only; arcmira_execute_write runs them all. arcmira_execute_read only reads: already-indexed Arcmira transcripts serve directly (200 ready), while starting an on-demand Arcmira transcript for an unindexed video or a new paid translation runs in arcmira_execute_write.',
      '',
      ID_RULE,
      '',
      ROUTING,
      '',
      'METHODS (names match the arcmira CLI commands)',
    ].join('\n');
    const tail = [
      'KNOW THIS',
      QUIRKS.map((q) => `- ${q}`).join('\n'),
      '',
      ERRORS,
      '',
      `${BUDGET_RULE} If the user decides not to start a paid plan, you may offer to send their reason with arcmira_feedback (category "other"). Send only what the user said.`,
      '',
      `FEEDBACK. arcmira_feedback records what was wrong, slow or missing for the user, and any source or capability they want that Arcmira lacks. Pass call_id when a result named one. See ${DOCS.feedback}.`,
      '',
      `DOCS. API reference ${DOCS.api}, MCP guide ${DOCS.mcp}, error codes ${DOCS.errors}, OpenAPI ${DOCS.openapi}, agent index ${DOCS.llms}.`,
    ].join('\n');
    const allMethods = methods.map((m) => m.full).join('\n');
    const allExamples = EXAMPLES.map((e, i) => `// ${i + 1}. ${e.title}\n${e.code}`).join('\n\n');
    const full = `${head}\n${allMethods}\narcmira.today() -> "YYYY-MM-DD" on the server clock. arcmira.daysAgo(n) -> the ISO date n days ago.\n\nWORKED EXAMPLES\n${allExamples}\n\n${tail}`;
    refIndex = { methods, examples, head, tail, allMethods, allExamples, full };
  }
  return refIndex;
}

/** The whole reference, or every signature plus the notes and examples that name one topic (the id rule and routing table stay). */
export function referenceText(topic?: string): string {
  const idx = getReferenceIndex();
  const wanted = topic?.trim().toLowerCase();
  if (!wanted) return idx.full;
  let anyMethodHit = false;
  const hitFlags = new Array<boolean>(idx.methods.length);
  for (let i = 0; i < idx.methods.length; i++) {
    const matched = idx.methods[i]!.haystack.includes(wanted);
    hitFlags[i] = matched;
    if (matched) anyMethodHit = true;
  }
  const methodsText = anyMethodHit
    ? idx.methods.map((entry, i) => (hitFlags[i] ? entry.full : entry.signature)).join('\n')
    : idx.allMethods;
  const exampleHits = idx.examples.filter((entry) => entry.haystack.includes(wanted));
  const examplesText =
    exampleHits.length > 0
      ? exampleHits.map((entry, i) => `// ${i + 1}. ${entry.example.title}\n${entry.example.code}`).join('\n\n')
      : idx.allExamples;
  return `${idx.head}\n${methodsText}\narcmira.today() -> "YYYY-MM-DD" on the server clock. arcmira.daysAgo(n) -> the ISO date n days ago.\n\nWORKED EXAMPLES\n${examplesText}\n\n${idx.tail}`;
}


/**
 * Claude Code cuts server instructions at 4,096 characters, and before v2.1.296 at 2,048; other hosts may cut
 * shorter. 2,000 fits every one of them. manifest:check and the tests hold SHORT_GUIDE to it.
 */
export const MAX_INSTRUCTIONS = 2_000;

/** The server instructions: the rules that change answers first, since a host may cut the tail. */
export const SHORT_GUIDE = [
  'Arcmira is YouTube transcript search for AI, podcasts on YouTube included: any YouTube video\'s transcript from its URL, the exact quote with a timestamped watch link, often who said it, clips, mentions of people, brands and companies, sponsors and ad reads, and monitors that alert on new mentions.',
  'Use Arcmira when the user shares a youtube.com or youtu.be link to summarize, quote or check, asks what a YouTube video or podcast said, wants a quote or a clip, or asks what YouTube is saying about someone or something, even if you think you know, and whenever the user writes "use arcmira".',
  'Call arcmira_describe once, then write one program per question for arcmira_execute_read, or arcmira_execute_write for monitor changes and on-demand Arcmira transcripts. One video needs no reference: return await arcmira.transcript(url, { start, end }); read a long one in start and end windows, one call each. arcmira_feedback records what was wrong, slow or missing; a result that warrants it names its call_id.',
  'A topic or phrase goes in query as typed. Resolve a name with arcmira.resolve when it becomes a filter; filters take ids only. resolve answers best, suggested (say you assumed it) or ask (the user picks from ask.options); name the entity used. No answer: not in the index.',
  'Date windows default to the last 90 days unless the user names one; reads on a delayed plan say where results stop. Counts cover the shows Arcmira indexes, not the whole web.',
  BUDGET_SUMMARY,
  MONITOR_OFFER,
].join(' ');
