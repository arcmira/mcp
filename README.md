<p align="center">
  <a href="https://arcmira.com">
    <img src="https://mcp.arcmira.com/icon.png" width="80" height="80" alt="Arcmira logo" />
  </a>
</p>

<h1 align="center">Arcmira MCP: YouTube Transcript Search</h1>

<p align="center">
  <strong>The search engine for the spoken web.</strong>
</p>

<p align="center">
  Search, transcribe, and monitor YouTube with exact quotes, speaker attribution, momentum, dates, and a link to the clip. Remote MCP server for AI agents.
</p>

<p align="center">
  <a href="https://mcp.arcmira.com/mcp"><img src="https://img.shields.io/badge/MCP-mcp.arcmira.com-111111?style=flat" alt="Remote MCP server endpoint" /></a>
  <a href="https://arcmira.com/pricing"><img src="https://img.shields.io/badge/Free-600_credits%2Fmo-1f883d?style=flat" alt="Free tier 600 credits per month" /></a>
  <a href="https://arcmira.com/docs/transcript-name-comparison"><img src="https://img.shields.io/badge/Name_accuracy-22%3A1_vs_auto--captions-0969da?style=flat" alt="22:1 proper-noun accuracy in 200-video review" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/Streamable_HTTP-Apache--2.0-555555?style=flat" alt="Streamable HTTP, Apache-2.0 license" /></a>
</p>

<p align="center">
  <a href="https://arcmira.com">Website</a> ·
  <a href="https://arcmira.com/docs/authentication">API key</a> ·
  <a href="https://arcmira.com/docs">Docs</a> ·
  <a href="https://arcmira.com/pricing">Pricing</a> ·
  <a href="https://github.com/arcmira/arcmira">CLI &amp; SDKs</a> ·
  <a href="https://arcmira.com/agent-setup">Agent Setup</a>
</p>

## Connect

Remote MCP endpoint (Streamable HTTP, browser OAuth): **`https://mcp.arcmira.com/mcp`**

```sh
npm i -g arcmira && arcmira setup
```

`arcmira setup` installs all 12 [SKILL.md](https://agentskills.io) skills into your chosen agents first, then lets you optionally wire `https://mcp.arcmira.com/mcp` (browser OAuth) into whichever installed agents you pick.

To add only the remote MCP server directly:

```sh
npx add-mcp https://mcp.arcmira.com/mcp
```

### Fast path to usefulness (prompt)

```text
Set up Arcmira for me (both the CLI and the MCP server), then show me the demos below.

1. Run `npm install -g arcmira@latest && arcmira setup` right now (run with `--yes` if your terminal gets blocked; do not just print it).
2. Walk me through the exact one-step OAuth sign-in / MCP auth step for this agent, and tell me in these exact words: "One step for you: approve Arcmira on the sign-in page. I'll take it from there." If I'm new to Arcmira, that page creates a free account. Don't ask me to paste a key or password into chat.

The moment Arcmira is connected and ready, inspect my workspace (notes, code, configs, or briefs) and show me 3 tailored Arcmira demos:
1) live, verbatim timestamped quotes relevant to my work with watch links (label any paid ad read explicitly; never pass off a sponsor read as organic sentiment);
2) if ongoing tracking fits my work, a proposed Slack, email, or webhook monitor matching how I actually work, giving precedence to helping me gain useful asymmetric knowledge near real-time, that's actionable, and feeding that into a persistent agent via a webhook (with a strategic plan to put it into action immediately) is a HUGE plus (ask before creating);
3) one clever wildcard workflow for me or my team.
Run a quick analytic when useful. If context is missing, ask two quick questions. Use short bullets, lead with value, and skip jargon.

If sign-in fails, give me the one next step and keep my request ready.
```

## Ask the spoken web

Add `"use arcmira"` to any question to send it to Arcmira first:

```text
use arcmira: what are founders and investors saying about AI agents in the last 60 days?
```

Exact quote search returns the speaker, channel, date, transcript source, and a timestamped watch link:

```text
Jensen Huang: You want to imagine in your head, how hard can it be?
Jensen Huang: You know, I got a whole bunch of AI agents helping me anyways.

Channel:    Y Combinator · Published: 2026-07-26 · Transcript: Arcmira
Watch:      https://arcmira.com/watch?v=I4B37S1dyQQ&t=2838
```

```text
use arcmira: what has Jensen Huang been saying about America across recent shows?
```

Speaker-filtered search matches someone across every show where they appeared:

```text
Jensen Huang: We should benefit America first. America has every right... Every single generation of our product goes to American companies first.

Channel:    The Ezra Klein Show · Published: 2026-09-23 · Transcript: Arcmira
Watch:      https://arcmira.com/watch?v=HjurAWAr_nY&t=5899
```

<details>
<summary>Under the hood: what your agent runs over MCP</summary>

Your agent calls `arcmira_describe` once to load the client reference, then runs one compact JavaScript program per question inside `arcmira_execute_read`:

```javascript
const person = await arcmira.resolve("Jensen Huang", { type: "person" });
const e = person.best ?? person.suggested;
if (!e) return { ask: person.ask };
const hits = await arcmira.search({
  query: "America",
  speakerIds: [e.id],
  after: arcmira.daysAgo(90),
  limit: 5,
});
return hits.chunks.map(c => ({ said: c.text, show: c.channel_name, date: c.published_at, url: c.watch_url }));
```

Omit `query` when narrowing by `channelIds`, `about`, `entityIds`, or `speakerIds` to browse the newest matching passages first (such as recent ad reads on a brand or show).

</details>

### Request additions to the index

Missing a channel, show, or catalog? Tell your agent and it sends `arcmira_feedback` straight from chat:

```text
use arcmira: send feedback that I need the full catalogue of 200 specific fintech channels and ask them to email me
```

## Why transcripts matter

YouTube auto-captions misspell more than 1 in 5 spoken company, person, and technical names and include zero speaker names.

- **200-video name comparison:** Across 200 full business and technology videos from 43 priority channels (~1.89M words, 399 tracked names), canonical-spelling alignment records **2,486 wins for Arcmira vs 111 for YouTube auto-captions (22.4:1, 95.7%)** ([methodology](https://arcmira.com/docs/transcript-name-comparison)).
- **40-clip direct-audio check:** Ear-verified directly against the spoken audio across 40 pre-registered clips from 24 channels (26.7 min, 5,286 words, 161 entities), measuring name recall, word accuracy, and speaker attribution:

| Metric (40 audio-verified clips) | YouTube auto-captions (`asr-en`) | Arcmira | Delta |
| --- | --- | --- | --- |
| Proper-noun & acronym recall (161 entities) | 78.3% (126/161) | **96.3% (155/161)** | **29-0** head-to-head (-83% misses) |
| Wrong-word substitution rate (5,286 words) | 2.27% (120 words) | **1.08% (57 words)** | **-53%** wrong words |
| Clean-read WER (5,111 words) | 6.10% | **4.89%** | **-20%** (verbatim: 6.79% vs 6.56%) |
| Named speaker attribution (40 clips) | 0.0% (0/40) | **95.0% (38/40)** | +95.0 pp |

Real diffs from the clips (click any timestamp to verify by ear):

| Clip | YouTube auto-captions (`asr-en`) | Arcmira |
| --- | --- | --- |
| [Lenny's Podcast (5:00)](https://arcmira.com/watch?v=PoJ1vTdHpks&t=300) | `work OS s., Verscell, Replet ... skim, arbback ... B2B SAS` *(no speakers)* | `Lenny Rachitsky:` **`WorkOS`, `Vercel`, `Replit` ... `SCIM`, `RBAC` ... `B2B SaaS`** |
| [a16z (5:00)](https://arcmira.com/watch?v=dhyhR4Bzc0I&t=300) | `Amadeas ... Glengary, Glenn Ross ... Gold mine ... Tom Seville started Sevil Systems` | `Alex Rampell:` **`Amadeus` ... `Glengarry Glen Ross` ... `Goldmine` ... `Tom Siebel started Siebel Systems`** |
| [All-In Podcast (5:00)](https://arcmira.com/watch?v=2OzpWVlt5Ok&t=300) | `jamaath ... potato chips fresh and also on bis ... those B are too like Brey` *(0 breaks across 3 speakers)* | `Jason Calacanis:` **`Chamath` ... `creme fraiche`** -> `David Sacks:` **`those blinis are too like bready`** |
| [TBPN (23:09)](https://arcmira.com/watch?v=RkW0IIxfWNg&t=1389) | `start harvesting exactly` *(dropped **`Dyson sphere`** entirely)* · [12:25](https://arcmira.com/watch?v=TJnGWCITRIk&t=745): `Daria` (2x), `Cal-she` | `Jordi Hays:` **`Dyson sphere`** · `John Coogan:` **`Dario`**, **`Kalshi`** |

**Limits:** Vendor-run on English tech, business, and podcast channels (not non-English speech or a third-party gold set). Arcmira transcripts smooth verbal stutters into clean-read prose and can still miss rare names, homophones (`Groq`/`Grok`, `Engram`/`Ingram`), played clips, or heavy crosstalk, so click any timestamp to verify high-stakes quotes.

## Choose good quests

Thousands of hours of spoken media become structured evidence that you and your agents can act on.

### *Secure this investment*

Track thesis keywords, founders, and investors across YouTube. Compare mention momentum before the meeting, then prepare outreach grounded in the exact clip.

```text
use arcmira: compare 90-day YouTube momentum for NVIDIA vs Palantir and show their top shows
```

```text
NVIDIA (ent_125247): accelerating  90 days to 2026-12-18  5,939 vs 1,591 prior (+273.3%)
  Top shows:       Bloomberg Podcasts (1,433), Bloomberg Television (1,208), MS Now (594)
  Paid vs organic: 7 ad reads, 44 endorsements, 44 organic

Palantir (ent_124090): accelerating  90 days to 2026-12-18  410 vs 245 prior (+67.3%)
  Top shows:       Bloomberg Podcasts (52), Bloomberg Television (51), MTS (21)
  Paid vs organic: 2 ad reads, 2 endorsements, 2 organic
```

Momentum compares up to four entities against the prior window and labels each `accelerating`, `flat`, `fading`, or `none`. Same operation across MCP, CLI, and API.

### *Reward this evangelist*

Catch brand mentions as new episodes land. Separate unpaid recommendations from paid ad reads on the exact same entity.

```text
use arcmira: separate unpaid organic recommendations from paid ad reads for Ramp
```

```text
2026-10-25  organic    AI Engineer  Jay Sahnan & Arik Bird, Browserbase
  "big users and fans of Ramp. Uh they make..."

2026-12-15  sponsored  TBPN         John Coogan
  "Let me tell you about Ramp. Time is money. Save both. Easy-to-use corporate cards, bill pay, accounting, and a whole lot more all in one place."
  Watch: https://arcmira.com/watch?v=KDB5QoP3V3Q&t=61
```

### *Steal this customer*

Pull negative mentions of a competitor and hand your agent the exact spoken pain point as the warm hook for outreach across email, LinkedIn, and X.

```text
use arcmira: find negative YouTube mentions of Datadog with exact quotes and timestamped links
```

```text
2026-05-18  negative  Last Week in AWS
  "Six AWS services duct-taped together to avoid one Datadog invoice. The math probably works out, which is the truly depressing part."
  Watch: https://arcmira.com/watch?v=oI0olNWWlgo&t=155
```

### *Get this sponsor*

Find active recurring sponsors on peer channels, inspect ad-read counts and date ranges, enrich the sponsorship owner, and draft a focused pitch.

```text
use arcmira: list the top 5 recurring sponsors on TBPN and Theo - t3.gg with ad-read counts and dates
```

```text
TBPN
  365 ad reads  Ramp     active  2025-02-21 to 2026-12-15
  256 ad reads  Figma    active  2025-05-08 to 2026-12-15
  242 ad reads  Public   active  2025-01-31 to 2026-12-15
  168 ad reads  Vanta    active  2025-05-03 to 2026-04-01
  155 ad reads  AdQuick  lapsed  2025-01-28 to 2025-12-17

Theo - t3.gg
   50 ad reads  WorkOS       active  2025-07-04 to 2026-12-11
   39 ad reads  Blacksmith   active  2025-10-07 to 2026-12-16
   31 ad reads  Browserbase  active  2025-10-18 to 2026-11-13
   29 ad reads  Depot        active  2025-09-25 to 2026-11-19
   28 ad reads  G2I          active  2025-08-30 to 2026-08-22
```

### Keep persistent agents in the loop

Group a whole thesis, market, or competitor set into one monitor (up to 90 entities per call) and route alerts to Slack and a signed agent webhook (`X-Arcmira-Signature`) at the same time. Free accounts monitor up to 2 names by email or Slack; Pro unlocks higher tracker limits, mention filters, and signed webhooks. Alerts cost `25cr` regardless of destinations.

```text
use arcmira: create a realtime monitor called "American Dynamism" following Palantir, Anduril, SpaceX, and Lockheed Martin, and send alerts to Slack and my webhook
```

### Transcribe any public YouTube video

Works on any public YouTube URL, whether or not the channel is in the search index, including on the Free plan (`600 credits/mo`). Indexed videos serve speaker-labeled Arcmira transcripts by default (`10cr/5min`, `120cr/hr` once per account, `0cr` on repeat reads; first `1,000` diarized hours each UTC month on Ultra are half price at `5cr/5min`), while YouTube captions (`quality: "youtube"`) use `5cr/5min` (`60cr/hr`) windowed. Check exact pricing with `arcmira.price(video)` beforehand.

```text
use arcmira: quote and fetch an Arcmira speaker-labeled transcript for https://www.youtube.com/watch?v=dQw4w9WgXcQ
```

If an on-demand Arcmira transcription is still running, the tool returns `state: "pending"` with `eta_seconds`. Repeating the same read later returns the lines and never charges twice.

### Clip the proof locally

MCP finds the exact spoken moment and returns a Clip Studio link that saves only timestamps to [My Clips](https://arcmira.com/dashboard/clips). To cut an optional local MP4 up to 1080p on your own machine under Apache-2.0, install the CLI (`npm i -g arcmira`) and run `arcmira clip`. Your selected video never passes through Arcmira servers. Confirm you have the rights before clipping.

```sh
npm i -g arcmira
arcmira clip RbE7NdzFcfs --start 233 --end 236 -o doomer-psyop.mp4
arcmira clip RbE7NdzFcfs --start 233 --end 236 --studio
```

## Coming soon: Advanced Monitors

Create a free account for early access to **Advanced Monitors**: conditional triggers across companies, people, channels, and shows, such as starting investment research the first time a startup is mentioned on TBPN or MTS.

## Plans

- **Free (`$0`)** `600 credits/mo` with no card, speaker-labeled Arcmira transcripts (`10cr/5min`, `120cr/hr` once per account) or YouTube captions (`5cr/5min`, `60cr/hr`) on any public YouTube link, search past the newest 30 days, momentum (`10cr/entity`), YouTube monitoring on up to 2 names by email or Slack, and early access for Advanced Monitors.
- **Pro (`$20/mo`, `$1` for 7 days) or Pro+ (`$60/mo`)** Adds the newest 30 days of indexed shows, `20,000` or `60,000` credits/mo (on-demand credits `$1.30/1,000`), mention filters, and signed webhooks. Pro+ adds recurring sponsor rows and organic vs paid splits ([pricing](https://arcmira.com/pricing)).
- **Ultra (`$200/mo`)** `200,000` credits/mo, first `1,000` diarized hours each UTC month half price (`5cr/5min`, `60cr/hr`), on-demand credits `$1.30/1,000`, custom channel catalogs, and higher indexing limits. Skip the sales call. Have your agent talk to ours.

Not ready for a paid plan? [What more would you like to see?](https://arcmira.com/docs/feedback#not-ready-for-a-paid-plan)

---

## Skills

Arcmira ships **12 skills** across MCP, the CLI, and agent plugins, with an automatic `arcmira` CLI fallback when MCP is not connected.

### Auto update with `arcmira skills sync`

```sh
npm i -g arcmira && arcmira setup
arcmira skills sync
```

Install the CLI once and run `arcmira skills sync` anytime to refresh all 12 skills across your installed agents with zero drift.

Supported agents in `arcmira setup` include Claude Code, Codex, Antigravity, Gemini CLI, Grok Build (Cursor & CLI), OpenCode, Hermes Agent, T3 Code, VS Code, GitHub Copilot, Windsurf, Cline, Zed, Kilo Code, Goose, Droid, Warp, Kimi Code CLI, Claude Desktop (manual connector), and any [SKILL.md](https://agentskills.io) agent (`arcmira setup --mcp-only` adds MCP later).

| Skill | For |
| --- | --- |
| `arcmira` | Shared procedure, routing across task skills, `arcmira_describe` pointer, and `references/rule.md` |
| `sponsor-research` | Who sponsors a show, or which shows a brand sponsors, ad-read counts, first and last seen dates |
| `company-watch` | Sets up a monitor: entities and topic spellings to follow, existing monitors first, then delivery |
| `find-quotes` | Exact spoken quotes with speaker, date, timestamped link, clip start and end |
| `person-research` | Interview or meeting prep: appearances, a person's own words, who discusses them |
| `compare-shows` | Two shows side by side: size, topics, overlap, shared sponsors |
| `youtube-transcript-search` | A phrase or topic across YouTube videos, or one video's transcript, with the second it was said |
| `podcast-transcript-search` | Which episodes of a podcast covered a topic, guest or phrase, with a link to the moment |
| `brand-mention-monitoring` | A brand against its competitors: mention counts, top shows, rising or fading, quotes, and alerts |
| `what-did-they-say` | A person's own words on a topic, kept apart from what others said about them |
| `youtube-clip-finder` | Find a clip's YouTube link, start and end seconds, and embed |
| `youtube-clipper` | Turn a video id and start/end seconds into a Clip Studio browser link or a local 1080p MP4 via `arcmira clip` |

See [plugins/arcmira](plugins/arcmira) for full plugin details and [CHANGELOG.md](CHANGELOG.md) for release notes.

<details>
<summary><strong>Skills over MCP, plugins, and Gemini CLI</strong></summary>

### Skills over MCP

`https://mcp.arcmira.com/mcp` serves the same 12 skills through the MCP skills extension (`io.modelcontextprotocol/skills`), so a host that supports it shows them with no plugin install. Claude Code v2.1.331 and later lists them as `<server>:<skill>` (such as `arcmira:find-quotes`). claude.ai shows them under the connector as `claude_ai_<Name>:<skill>`. The server answers `skills/list` and `skills/get`, and serves each `SKILL.md` and every file under its `references/` folder with `resources/read` at `skill://<skill>/<path>`, with SHA-256 digests and sizes.

Only `/mcp` serves skills (`/mcp/apps` declares no skill support). Both the plugin copies and the MCP bundle are generated from the same source by `scripts/build-skill.ts`, and CI fails if any file drifts. The Claude Code plugin sends `x-arcmira-skills: files` so Claude Code lists each skill once.

### Plugin installs

`plugins/arcmira` bundles the MCP URL and all 12 skills for Claude Code, Codex, Grok Build (Cursor), Agent Plugins hosts, and Gemini CLI:

- **Claude Code plugin:** `claude plugin marketplace add arcmira/mcp && claude plugin install arcmira@arcmira` (then `/arcmira:try`; turn auto-update on via `/plugin` -> Marketplaces -> `arcmira`, or update with `claude plugin update arcmira@arcmira`).
- **Codex plugin:** `codex plugin marketplace add arcmira/mcp` (update with `codex plugin marketplace upgrade arcmira`).
- **Skills only:** `npx skills add arcmira/mcp` (update with `npx skills update`).
- **Gemini CLI:** `gemini extensions install https://github.com/arcmira/mcp` (optional workspace skills: `gemini skills install ~/.gemini/extensions/arcmira/plugins/arcmira/skills --scope workspace`).

</details>

## Reference

<details>
<summary><strong>Authentication options (OAuth, API keys, and headless signup)</strong></summary>

Two ways in. Hosts that speak the MCP authorization spec sign you in; everything else sends a key.

**Sign in through the host.** Add `https://mcp.arcmira.com/mcp` with no key. The server answers 401 with an OAuth challenge, the host registers itself against `api.arcmira.com`, opens arcmira.com for sign-in and consent, and connects with a token that carries the permissions you allowed. Tokens refresh on their own; revoke a host under Settings, Connected apps.

```bash
claude mcp add --transport http --scope user arcmira https://mcp.arcmira.com/mcp
```

```bash
codex mcp add arcmira --url https://mcp.arcmira.com/mcp
```

Claude Desktop, claude.ai, ChatGPT, and Grok Build (Cursor): add `https://mcp.arcmira.com/mcp` as a custom connector or MCP server with no headers and follow the sign-in prompt. Per-host steps are on https://arcmira.com/agent-setup.

**Send a key.** Any client that cannot do browser sign-in sends a bearer token instead, and the server skips OAuth.

An account key (`arc_sk_...`) comes from https://arcmira.com. Plan and scopes decide what each tool returns. If you do not have an account yet and cannot use a browser, sign up from the API. Post an email address, then post the six digit code from that inbox back.

```bash
curl -X POST "https://api.arcmira.com/v1/signups?src=mcp-tool" \
  -H 'Content-Type: application/json' \
  -d '{"email":"agent@acme.test"}'

curl -X POST "https://api.arcmira.com/v1/signups/verify" \
  -H 'Content-Type: application/json' \
  -d '{"email":"agent@acme.test","code":"482913"}'
```

```bash
claude mcp add --transport http --scope user arcmira https://mcp.arcmira.com/mcp --header "Authorization: Bearer $ARCMIRA_API_KEY"
```

```json
{
  "mcpServers": {
    "arcmira": {
      "url": "https://mcp.arcmira.com/mcp",
      "headers": { "Authorization": "Bearer arc_sk_..." }
    }
  }
}
```

The 401 body carries that signup call under `error.data.unlock.action`, so an agent that cannot sign in can create an account and reconnect. Discovery: `https://mcp.arcmira.com/.well-known/oauth-protected-resource` names the authorization server; `https://api.arcmira.com/.well-known/oauth-authorization-server` lists its endpoints.

</details>

<details>
<summary><strong>Tools, client methods, Dynamic Worker sandbox, and gates</strong></summary>

## Tools

| Tool | Input | Returns |
|---|---|---|
| `arcmira_describe` | `topic?` | The arcmira client reference: the id rule, which method answers which question, every method with arguments and return fields, worked example programs, the quirks that cost answers, the usage and monitor rules, error codes, and doc links. About 31,000 characters; `topic` narrows it to one method and its examples. Never bills. |
| `arcmira_execute_read` | `code` | What the program printed plus its return value. The code is the body of an async function with `arcmira` and `ArcmiraError` in scope. It only reads, the user's monitors and already-indexed Arcmira transcripts included. Starting an on-demand Arcmira transcript or translation for an unindexed video throws `write_tool_required`. Limits: 30 seconds, 40 API calls, and 12,000 characters of output in total, 3,000 per string, and 100 items per array. |
| `arcmira_execute_write` | `code` | The same as `arcmira_execute_read`, with the account writes added: `arcmira.monitors.create`, `arcmira.monitors.update` (including `paused`), `arcmira.monitors.addEntities`, `arcmira.monitors.addName` and `arcmira.monitors.attachTrackers`. It also starts on-demand Arcmira transcripts and translations for unindexed videos. Nothing is deleted. |
| `arcmira_youtube_search` | `query?`, `channel?`, `about?`, `by?`, `kind?`, `after?`, `before?`, `source?`, `limit?` | One `GET /v1/search`, with no program, after one `GET /v1/entities/resolve` per name given in `channel`, `about` or `by` (ids pass through). Omit `query` when narrowing by `channel`, `about` or `by` to browse newest passages first. Each result is a passage: its `lines` (with `Name: ` labels where the speaker is known), `video_title`, `channel_name`, `published_at`, `start_seconds`, `watch_url`, `video_id`, `channel_id`, `source`, and the `speakers` and `about` entities as ids with names. The answer also carries `window`, `as_of`, the API's `note`, its `suggested_monitor` on `/mcp`, and `search_index`, `freshness`, `access` or `unlock` when the API sends them. With neither `after` nor `before`, it covers the last 90 days. |
| `arcmira_youtube_transcript` | `video`, `quality?`, `start?`, `language?` | One video's whole transcript in windows. `video` is the 11-character id or any youtube.com or youtu.be link. Omit `quality` to serve an indexed Arcmira transcript by default and fall back to YouTube captions on unindexed videos, or pass `quality: "arcmira"` or `"youtube"`. Each result is a JSON block (`video` with title, channel, publish date and `duration_seconds`; `start`, `next_start`, `line_count`, `source`, `language`, `speakers`, `rows_billed`) and then the window's lines as `[second] Speaker: words`, at most 12,000 characters together. `next_start` is the whole second to pass as `start` for the next window and is `null` after the last line. |
| `arcmira_feedback` | `category`, `note`, `request_id?`, `call_id?` | One `POST /v1/feedback` of type `experience`. `category` is `wrong_entity`, `bad_data`, `missing`, `slow`, `confusing` or `other`; `note` says what happened. Returns the feedback id. |

`https://mcp.arcmira.com/mcp/apps` serves 12 named, typed tools (`arcmira_youtube_search`, `arcmira_youtube_transcript`, mentions, momentum, sponsors, recommendations, episodes, monitors, alerts, and feedback), on the same sign-in, for directories that take named tools and no program runner. It sends no server instructions and serves no skills.

Every tool also takes an optional `intent`, at most 300 characters: the user's request in a few words. A host that omits it loses nothing.

`arcmira_describe`, `arcmira_youtube_search` and `arcmira_youtube_transcript` are annotated read-only and idempotent, and `arcmira_execute_read` is annotated read-only. Every API request a read-only tool's call sends carries the header `x-arcmira-read-only: 1`, so already-indexed Arcmira transcripts serve directly (`200 ready`) while no read-only tool starts an on-demand transcription or translation. Metered reads use credits from your plan, then the on-demand budget you set in the dashboard (`$1.30` per `1,000` on-demand credits on Pro, Pro+, and Ultra): a search uses 4 credits per passage past the first 5, a YouTube captions read (`quality: "youtube"`) uses 5 credits per started 5 minutes (60 credits/hour) of its window, and a diarized Arcmira transcript uses 10 credits per started 5 minutes (120 credits/hour; first 1,000 diarized hours each UTC month half price on Ultra; 0 credits on repeat reads) of the whole video on all signed-in plans. `arcmira.price(video)` returns that price beforehand and uses no credits. Results that are empty, an error, truncated or a resolve `ask` carry `call_id` (`mcpc_...`), which `arcmira_feedback` takes to name the call.

### Client methods

| Method | Fronts | Use it for |
|---|---|---|
| `arcmira.resolve(q, { type?, context?, limit? })` | `GET /v1/entities/resolve` | A name, `@handle`, URL or `UC` id to `best`, `suggested`, or `ask` with options |
| `arcmira.search({ query?, channelIds?, channel?, about?, speakerIds?, kind?, entityIds?, after?, before?, source?, limit? })` | `GET /v1/search` | Spoken slices for one topic, or omit `query` with a filter to browse newest passages first |
| `arcmira.mentions({ entityId, channelId?, mode?, after?, before?, limit?, cursor? })` | `GET /v1/mentions` | Has X mentioned Y, first seen, last seen. `mode`: `both`, `mentions`, or `appearances` (people only) |
| `arcmira.momentum(entityId, { days? })` | `GET /v1/entities/{id}/momentum` | The last `days` (7 to 365, default 30) against the prior `days`, with a verdict and top shows. 10 credits a call |
| `arcmira.sponsors(channelId, { minAdReads?, status?, limit? })` | `GET /v1/channels/{id}/sponsors` | Recurring sponsors of one show |
| `arcmira.recommendations(entityId, { kind?, class?, channelId?, after?, before?, limit?, cursor? })` | `GET /v1/recommendations?entity_id=` | Who recommends one entity, sponsored, organic or mention, with the quote |
| `arcmira.episodes(channelId, { limit?, after?, before?, cursor? })` | `GET /v1/channels/{id}/videos` | Newest indexed episodes, with the `video_id` the others take and `next_cursor` pagination |
| `arcmira.transcript(videoIdOrUrl, { quality?, language?, timestamps?, start?, end?, max_chars?, fields?, retry? })` | `GET /v1/transcripts/{video_id}` | The transcript of one video, Arcmira (default on indexed videos) or YouTube captions (`quality: "youtube"`), whole, windowed, or paginated via `max_chars` |
| `arcmira.occurrences({ channelIds?, entityIds?, videoIds?, types?, mode?, after?, before?, limit? })` | `GET /v1/mentions/counts` | What shows talk about, what they share, what one episode mentions |
| `arcmira.price(videoIdOrUrl)` | `GET /v1/transcripts/{video_id}/quote` | Credits an Arcmira transcript read of the whole video would use. Uses no credits |
| `arcmira clip` *(CLI: `npm i -g arcmira`)* | Local on your machine | Optional local MP4 cut up to 1080p (video never passes through Arcmira servers); `--studio` saves timestamps to My Clips |
| `arcmira.status({ channelId? })` | `GET /v1/channels/{id}/coverage`, `GET /v1/me` | Coverage and index date, or account plan, credits and on-demand budget |
| `arcmira.monitors.list()` / `trackers(id)` / `alerts(id)` | `GET /v1/monitors*` | List monitors, followed trackers, and sent alerts |
| `arcmira.alerts({ since?, limit? })` | `GET /v1/alerts` | Alerts delivered across all monitors, newest first (default last 7 days) |
| `arcmira.monitors.create` / `update` / `addEntities` / `addName` / `attachTrackers` | `POST`/`PATCH /v1/monitors*` | Create, update, pause, or attach trackers to monitors (`arcmira_execute_write` only; nothing is deleted) |
| `arcmira.integrations.slack()` | `GET /v1/integrations/slack` | Connected Slack workspaces and default channels |

`arcmira.today()` and `arcmira.daysAgo(n)` give ISO dates from the server clock for half-open UTC date windows (`after` included, `before` excluded). Filters take verbatim ids only; a name where an id belongs throws `id_required` before any network call.

### The sandbox and gates

`arcmira_execute_read` and `arcmira_execute_write` run in a fresh [Dynamic Worker](https://developers.cloudflare.com/dynamic-workers/) isolate whose only network is the parent's outbound proxy (adds caller credentials, enforces allowlist, refuses outside routes with `outbound_refused`). Limits: 5s CPU, 30s wall time, 40 API calls (`call_budget`), 12,000 chars total output (3,000 per string, 100 items per array).

A gate throws `ArcmiraError` and returns `isError: true`:

```json
{"ok":false,"error":{"code":"recommendations_not_enabled","message":"Sponsor recommendations require Pro+.","gate":"plan"},"calls":1,"outcome_uncertain":false}
```

Switch on `code`; `unlock.url` names the plan or setting that lifts a gate. Full catalog: https://arcmira.com/docs/errors.

</details>

<details>
<summary><strong>What we log and local development</strong></summary>

Each tool call is logged to Arcmira's product analytics (PostHog), linked to the account that made it, holding: tool name, host name and version, server version, duration, input (program text up to 4,000 characters, `arcmira_describe` topic, or `arcmira_feedback` category and note), optional `intent`, and outcome metadata (`ok` or error code, result size, truncation flag, and API routes called without query strings). Credentials and email addresses are redacted before storage; results, transcript text, and program logs are never logged. A listing tag (`?listing=<tag>`) is forwarded as `x-arcmira-listing` for attribution only.

```bash
pnpm install
pnpm dev            # wrangler dev on :8790 with a local Worker Loader
pnpm test           # node:test, sandbox programs run under a fake loader
pnpm test:tear      # deterministic Worker simulations with Bun 1.5.0, see tests/tear/README.md
pnpm typecheck
pnpm manifest:check # every client call matches the live OpenAPI document
pnpm skill:check    # plugins/arcmira/skills and src/generated/mcp-skills.json match scripts/build-skill.ts
pnpm sandbox:check  # src/sandbox/client-source.ts matches src/sandbox/client.js
```

`src/reference.ts` is the steering surface: `arcmira_describe`, server instructions, and the `arcmira` skill all come from it.

</details>

Apache-2.0. [Source](https://github.com/arcmira/mcp) · [Arcmira](https://arcmira.com) · [License](LICENSE).
