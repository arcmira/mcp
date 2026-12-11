import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { callTool, textOf, withoutRecords, type ToolReply } from './handler.ts';

const TBPN = 'UC-DRzaGnL_vtBUpCFH5M0tg';
const VIDEO = 'dQw4w9WgXcQ';

interface SeenRequest {
  method: string;
  pathname: string;
  query: Record<string, string>;
  body: Record<string, unknown> | null;
  idempotencyKey: string | null;
}

function upstream(answer: (req: SeenRequest) => Response) {
  const seen: SeenRequest[] = [];
  return {
    seen,
    handler: withoutRecords((url: URL, init?: RequestInit) => {
      if (url.pathname === '/v1/me') return Response.json({ id: 'caller' });
      const req: SeenRequest = {
        method: (init?.method ?? 'GET').toUpperCase(),
        pathname: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null,
        idempotencyKey: new Headers(init?.headers).get('idempotency-key'),
      };
      seen.push(req);
      return answer(req);
    }),
  };
}

const bodyOf = (reply: ToolReply) => JSON.parse(textOf(reply)) as Record<string, unknown>;

describe('/mcp/apps typed tools', () => {
  it('arcmira_entity_mentions resolves names, maps appearances mode, and surfaces factual preview boundaries', async () => {
    const api = upstream((req) => {
      if (req.pathname === '/v1/entities/resolve') {
        if (req.query.type === 'channel') return Response.json({ best: { id: 'ent_5', name: 'TBPN', youtube_channel_id: TBPN }, suggested: null, ask: null });
        return Response.json({ best: { id: 'ent_14', name: 'Jensen Huang' }, suggested: null, ask: null });
      }
      return Response.json({
        entity: { id: 'ent_14', name: 'Jensen Huang', type: 'person', page: 'https://arcmira.com/entity/jensen-huang' },
        mentions: [
          {
            id: 'men_1',
            start_seconds: 642,
            is_appearance: true,
            description: 'Guest interview on Blackwell supply.',
            sentiment: 'positive',
            media: {
              video_id: VIDEO,
              title: 'Jensen Huang Live',
              url: `https://www.youtube.com/watch?v=${VIDEO}&t=642`,
              published_at: '2026-11-01T17:00:00Z',
              channel_id: TBPN,
              source_channel: { name: 'TBPN' },
            },
          },
        ],
        window: { after: '2026-10-01', before: null },
        has_more: true,
        next_cursor: 'cur_2',
        unlock: { tier: 'pro', url: 'https://arcmira.com/pricing?src=mcp-tool' },
        note: 'Free preview stops at 10 rows. Upgrade to Pro at https://arcmira.com/pricing.',
      });
    });

    const reply = await callTool(
      'arcmira_entity_mentions',
      { entity: 'Jensen Huang', channel: 'TBPN', mode: 'appearances', after: '2026-10-01', limit: 5 },
      api.handler,
      {},
      '/mcp/apps',
    );
    assert.equal(reply.result.isError, undefined, textOf(reply));
    assert.deepEqual(
      api.seen.map((r) => [r.method, r.pathname, r.query]),
      [
        ['GET', '/v1/entities/resolve', { q: 'Jensen Huang', limit: '5', src: 'mcp-tool' }],
        ['GET', '/v1/entities/resolve', { q: 'TBPN', type: 'channel', limit: '5', src: 'mcp-tool' }],
        ['GET', '/v1/mentions', { entity_id: 'ent_14', channel_id: TBPN, is_appearance: 'true', after: '2026-10-01', limit: '5', src: 'mcp-tool' }],
      ],
    );
    const body = bodyOf(reply);
    assert.deepEqual(body.entity, { id: 'ent_14', name: 'Jensen Huang', type: 'person' });
    assert.equal((body.mentions as Array<Record<string, unknown>>)[0]!.watch_url, `https://www.youtube.com/watch?v=${VIDEO}&t=642`);
    assert.equal(body.note, 'Showing the initial slice available on your current plan. View plan entitlements at https://arcmira.com/dashboard');
    assert.equal(body.unlock, undefined);
  });

  it('arcmira_entity_momentum resolves entity names and returns verdict, volume and top_shows', async () => {
    const api = upstream((req) => {
      if (req.pathname === '/v1/entities/resolve') {
        return Response.json({ best: null, suggested: { id: 'ent_14', name: 'Ramp', evidence: '12x more mentions than the next match.' }, ask: null });
      }
      return Response.json({
        entity: { id: 'ent_14', name: 'Ramp', type: 'organization' },
        verdict: 'accelerating',
        as_of: '2026-11-10T00:00:00Z',
        coverage: 'Counts cover the shows Arcmira indexes.',
        window: { after: '2026-10-11', before: '2026-11-10', days: 30 },
        volume: { mentions_window: 42, mentions_prior_window: 18, delta_window_absolute: 24, delta_window_pct: 133.3, total: 300 },
        top_shows: [{ channel_id: TBPN, channel_name: 'TBPN', mentions: 12 }],
      });
    });

    const reply = await callTool('arcmira_entity_momentum', { entity: 'Ramp', days: 30 }, api.handler, {}, '/mcp/apps');
    assert.equal(reply.result.isError, undefined, textOf(reply));
    assert.equal(api.seen[1]!.pathname, '/v1/entities/ent_14/momentum');
    assert.equal(api.seen[1]!.query.days, '30');
    const body = bodyOf(reply);
    assert.equal(body.verdict, 'accelerating');
    assert.deepEqual(body.resolved, [{ filter: 'entity', name: 'Ramp', matched: 'Ramp', id: 'ent_14', assumed: '12x more mentions than the next match.' }]);
    assert.deepEqual(body.top_shows, [{ channel_id: TBPN, channel_name: 'TBPN', mentions: 12 }]);
  });

  it('arcmira_channel_sponsors surfaces factual sponsor slice counts without upsell wording', async () => {
    const api = upstream((req) => {
      if (req.pathname === '/v1/entities/resolve') {
        return Response.json({ best: { id: 'ent_5', name: 'TBPN', youtube_channel_id: TBPN }, suggested: null, ask: null });
      }
      return Response.json({
        channel: { id: 'ent_5', youtube_channel_id: TBPN, name: 'TBPN', page: 'https://arcmira.com/yt/tbpn' },
        sponsors: [
          {
            entity: { id: 'ent_14', name: 'Ramp' },
            ad_reads: 42,
            videos: 38,
            first_seen: '2026-01-05',
            last_seen: '2026-11-09',
            sponsor_status: { status: 'active' },
            receipt: {
              video_id: VIDEO,
              title: 'TBPN Episode',
              published_at: '2026-11-09T17:00:00Z',
              start_seconds: 120,
              verbatim_quote: 'Ramp automates corporate spend.',
              watch_url: `https://arcmira.com/watch?v=${VIDEO}&t=120`,
            },
          },
        ],
        meta: { min_ad_reads: 3, count: 3, total: 17, ad_reads: 210 },
        access: { type: 'permission_error', code: 'feature_not_available', message: 'Upgrade to Pro+ for all sponsors.' },
      });
    });

    const reply = await callTool('arcmira_channel_sponsors', { channel: 'TBPN' }, api.handler, {}, '/mcp/apps');
    assert.equal(reply.result.isError, undefined, textOf(reply));
    const body = bodyOf(reply);
    assert.equal(
      body.note,
      'Showing top 3 of 17 sponsors; 14 additional sponsors and 168 ad reads are not included on your current plan. View plan entitlements at https://arcmira.com/dashboard',
    );
    assert.equal(body.access, undefined);
    const first = (body.sponsors as Array<Record<string, unknown>>)[0]!;
    assert.equal((first.receipt as Record<string, unknown>).watch_url, `https://arcmira.com/watch?v=${VIDEO}&t=120`);
  });

  it('arcmira_recommendations maps kind and generates timestamped YouTube watch links', async () => {
    const api = upstream(() =>
      Response.json({
        entity: { id: 'ent_14', name: 'Linear', type: 'product' },
        recommendations: [
          {
            id: 'com_1',
            class: 'organic',
            verbatim_quote: 'We switched our whole roadmap to Linear.',
            promo_code: null,
            offer: null,
            sentiment: 'positive',
            speaker_role: 'host',
            start_seconds: 815,
            media: { video_id: VIDEO, title: 'Founder Chat', published_at: '2026-10-12T12:00:00Z', channel_id: TBPN, source_channel: { name: 'TBPN' } },
          },
        ],
        window: { after: '2026-09-01', before: null },
        has_more: false,
        next_cursor: null,
      }),
    );

    const reply = await callTool('arcmira_recommendations', { entity: 'ent_14', kind: 'organic', limit: 5 }, api.handler, {}, '/mcp/apps');
    assert.equal(reply.result.isError, undefined, textOf(reply));
    assert.equal(api.seen[0]!.query.class, 'organic');
    const rec = (bodyOf(reply).recommendations as Array<Record<string, unknown>>)[0]!;
    assert.equal(rec.kind, 'organic');
    assert.equal(rec.watch_url, `https://www.youtube.com/watch?v=${VIDEO}&t=815`);
  });

  it('arcmira_channel_episodes optionally fetches channel coverage', async () => {
    const api = upstream((req) => {
      if (req.pathname.endsWith('/coverage')) {
        return Response.json({ channel: { youtube_channel_id: TBPN, searchable_videos: 412, indexed_through: '2026-12-09', search_indexed_through: '2026-12-08' } });
      }
      return Response.json({
        channel: { id: 'ent_5', youtube_channel_id: TBPN, name: 'TBPN' },
        episodes: [{ video_id: VIDEO, title: 'Latest Show', published_at: '2026-12-09T17:00:00Z', duration_seconds: 5400, view_count: 25000, watch_url: `https://www.youtube.com/watch?v=${VIDEO}` }],
        indexed_through: '2026-12-09',
        index_age_days: 1,
      });
    });

    const withoutCov = await callTool('arcmira_channel_episodes', { channel: TBPN, limit: 1 }, api.handler, {}, '/mcp/apps');
    assert.equal(withoutCov.result.isError, undefined);
    assert.equal(api.seen.length, 1);
    assert.equal(bodyOf(withoutCov).coverage, undefined);

    const withCov = await callTool('arcmira_channel_episodes', { channel: TBPN, limit: 1, include_coverage: true }, api.handler, {}, '/mcp/apps');
    assert.equal(withCov.result.isError, undefined);
    assert.equal(api.seen.length, 3);
    assert.deepEqual(bodyOf(withCov).coverage, { searchable_videos: 412, indexed_through: '2026-12-09', search_indexed_through: '2026-12-08' });
  });

  it('arcmira_list_monitors and arcmira_list_alerts read account monitors, trackers, Slack workspaces and alerts', async () => {
    const api = upstream((req) => {
      if (req.pathname === '/v1/monitors') return Response.json({ monitors: [{ id: 'mon_1', name: 'Competitors', paused: false, notify_frequency: 'daily', tracker_count: 2 }] });
      if (req.pathname === '/v1/monitors/mon_1/trackers') return Response.json({ trackers: [{ id: 'trk_1', entity_name: 'Ramp', entity_type: 'organization', paused: false }] });
      if (req.pathname === '/v1/integrations/slack') return Response.json({ integrations: [{ id: 'si_1', team_name: 'Arcmira HQ', default_channel_id: 'C123', channels: [{ id: 'C123', name: 'alerts' }] }] });
      if (req.pathname === '/v1/alerts') {
        return Response.json({
          since: '2026-12-03T00:00:00Z',
          alerts: [{ monitor: { id: 'mon_1', name: 'Competitors' }, tracker: { id: 'trk_1', entity_name: 'Ramp', entity_type: 'organization' }, entity_id: 'ent_14', video_id: VIDEO, video_title: 'Show', sent_at: '2026-12-09T18:00:00Z' }],
          has_more: false,
        });
      }
      return Response.json({ alerts: [{ mention_id: 'men_1', video_id: VIDEO, tracker_id: 'trk_1', channel: 'email', created_at: '2026-12-09T18:00:00Z', tracker: { entity_name: 'Ramp' } }], has_more: false });
    });

    const listed = await callTool('arcmira_list_monitors', { monitor_id: 'mon_1', include_slack: true }, api.handler, {}, '/mcp/apps');
    assert.equal(listed.result.isError, undefined, textOf(listed));
    const listedBody = bodyOf(listed);
    assert.equal((listedBody.monitors as unknown[]).length, 1);
    assert.equal((listedBody.trackers as unknown[]).length, 1);
    assert.equal((listedBody.slack_workspaces as unknown[]).length, 1);

    const accountAlerts = await callTool('arcmira_list_alerts', { since: '2026-12-03', limit: 10 }, api.handler, {}, '/mcp/apps');
    assert.equal(accountAlerts.result.isError, undefined);
    assert.equal((bodyOf(accountAlerts).alerts as Array<Record<string, unknown>>)[0]!.watch_url, `https://www.youtube.com/watch?v=${VIDEO}`);

    const monitorAlerts = await callTool('arcmira_list_alerts', { monitor_id: 'mon_1', limit: 5 }, api.handler, {}, '/mcp/apps');
    assert.equal(monitorAlerts.result.isError, undefined);
    assert.equal(bodyOf(monitorAlerts).monitor_id, 'mon_1');
  });

  it('arcmira_create_monitor resolves names, auto-selects Slack, sets trackers_needed and attaches trackers', async () => {
    const api = upstream((req) => {
      if (req.pathname === '/v1/entities/resolve') {
        if (req.query.type === 'channel') return Response.json({ best: { id: 'ent_5', name: 'TBPN', youtube_channel_id: TBPN }, suggested: null, ask: null });
        return Response.json({ best: { id: 'ent_14', name: 'Ramp' }, suggested: null, ask: null });
      }
      if (req.pathname === '/v1/integrations/slack') {
        return Response.json({ integrations: [{ id: 'si_1', team_name: 'Arcmira HQ', default_channel_id: 'C123', channels: [] }] });
      }
      if (req.method === 'POST' && req.pathname === '/v1/monitors') {
        return Response.json({ monitor: { id: 'mon_9', name: 'Competitors', paused: false, notify_frequency: 'daily', notify_slack: true } }, { status: 201 });
      }
      if (req.method === 'POST' && req.pathname === '/v1/monitors/mon_9/entities') {
        return Response.json({ monitor_id: 'mon_9', results: [{ entity_id: 'ent_14', tracker_id: 'trk_1', created: true, attached: true }, { name: TBPN, type: 'channel', tracker_id: 'trk_2', created: true, attached: true }] });
      }
      return Response.json({});
    });

    const reply = await callTool(
      'arcmira_create_monitor',
      { name: 'Competitors', notify_frequency: 'daily', entities: ['Ramp'], exact_names: [{ name: 'TBPN', type: 'channel' }], notify_slack: true },
      api.handler,
      {},
      '/mcp/apps',
    );
    assert.equal(reply.result.isError, undefined, textOf(reply));
    const createReq = api.seen.find((r) => r.method === 'POST' && r.pathname === '/v1/monitors')!;
    assert.ok(createReq.idempotencyKey);
    assert.deepEqual(createReq.body, {
      name: 'Competitors',
      notify_frequency: 'daily',
      notify_slack: true,
      slack_integration_id: 'si_1',
      slack_channel_id: 'C123',
      trackers_needed: 2,
    });
    const attachReq = api.seen.find((r) => r.method === 'POST' && r.pathname === '/v1/monitors/mon_9/entities')!;
    assert.deepEqual(attachReq.body, { entity_ids: ['ent_14'], names: [{ name: TBPN, type: 'channel' }] });
    const body = bodyOf(reply);
    assert.equal((body.monitor as Record<string, unknown>).id, 'mon_9');
    assert.equal((body.attached as unknown[]).length, 2);
  });

  it('arcmira_create_monitor stops before writing when Slack is disconnected or an entity is ambiguous', async () => {
    const noSlack = upstream(() => Response.json({ integrations: [] }));
    const slackReply = await callTool('arcmira_create_monitor', { name: 'Watch', notify_frequency: 'realtime', notify_slack: true }, noSlack.handler, {}, '/mcp/apps');
    assert.equal(slackReply.result.isError, true);
    assert.equal(
      (bodyOf(slackReply).error as Record<string, unknown>).message,
      'No Slack workspace is connected to this account. Connect one at https://arcmira.com/dashboard/integrations and try again.',
    );
    assert.deepEqual(noSlack.seen.map((r) => `${r.method} ${r.pathname}`), ['GET /v1/integrations/slack']);

    const ambiguous = upstream(() => Response.json({ best: null, suggested: null, ask: { options: [{ id: 'ent_1', label: 'Mercury (bank)' }, { id: 'ent_2', label: 'Mercury (planet)' }] } }));
    const askReply = await callTool('arcmira_create_monitor', { name: 'Watch', notify_frequency: 'daily', entities: ['Mercury'] }, ambiguous.handler, {}, '/mcp/apps');
    assert.equal(askReply.result.isError, true);
    assert.equal((bodyOf(askReply).error as Record<string, unknown>).code, 'name_not_resolved');
    assert.equal((bodyOf(askReply).options as unknown[]).length, 2);
    assert.deepEqual(ambiguous.seen.map((r) => `${r.method} ${r.pathname}`), ['GET /v1/entities/resolve']);
  });

  it('arcmira_update_monitor refuses empty edits before calling the API, and patches + attaches when fields are supplied', async () => {
    const emptyApi = upstream(() => Response.json({}));
    const emptyReply = await callTool('arcmira_update_monitor', { monitor_id: 'mon_1' }, emptyApi.handler, {}, '/mcp/apps');
    assert.equal(emptyReply.result.isError, true);
    assert.equal(emptyApi.seen.length, 0);

    const api = upstream((req) => {
      if (req.method === 'PATCH') return Response.json({ monitor: { id: 'mon_1', name: 'Competitors', paused: true, notify_frequency: 'hourly' } });
      if (req.method === 'POST') return Response.json({ monitor_id: 'mon_1', results: [{ entity_id: 'ent_14', tracker_id: 'trk_1', created: false, attached: true }] });
      return Response.json({});
    });
    const reply = await callTool(
      'arcmira_update_monitor',
      { monitor_id: 'mon_1', paused: true, notify_frequency: 'hourly', add_entities: ['ent_14'] },
      api.handler,
      {},
      '/mcp/apps',
    );
    assert.equal(reply.result.isError, undefined, textOf(reply));
    assert.deepEqual(api.seen.map((r) => `${r.method} ${r.pathname}`), ['PATCH /v1/monitors/mon_1', 'POST /v1/monitors/mon_1/entities']);
    assert.ok(api.seen[0]!.idempotencyKey);
    assert.ok(api.seen[1]!.idempotencyKey);
    assert.equal((bodyOf(reply).monitor as Record<string, unknown>).paused, true);
  });
});
