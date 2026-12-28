import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import responses from './fixtures/transcription-responses.json' with { type: 'json' };

type Arcmira = Record<string, (...args: any[]) => Promise<any>> & { today(): string; daysAgo(n: number): string };
const mod = (await import(new URL('../src/sandbox/client.js', import.meta.url).href)) as {
  createArcmira(o: { base: string; fetch?: unknown; maxCalls?: number; now?: () => Date; sleep?: (ms: number) => Promise<void>; access?: 'read' | 'write'; idempotencyKey?: () => string }): { arcmira: Arcmira; meter: { calls: number; rate_limit: unknown; api_build: string | null } };
  ArcmiraError: new (...args: any[]) => Error & { code: string };
};

function recording(body: Record<string, unknown> = { data: [] }, init: ResponseInit = {}) {
  const urls: URL[] = [];
  const fetch = async (input: string) => {
    urls.push(new URL(input));
    return Response.json(body, init);
  };
  return { urls, fetch };
}

const TBPN = 'UC-DRzaGnL_vtBUpCFH5M0tg';

describe('the sandbox client', () => {
  it('a string where the options object belongs names the signature', async () => {
    const { arcmira } = mod.createArcmira({ base: 'https://api.test', fetch: async () => Response.json({}) });
    const shape = (error: Error & { code: string }) => error.code === 'invalid_request' && /arcmira\.(search|mentions)\(\{ (query|entityId)/.test(error.message);
    await assert.rejects(arcmira.search('stablecoins', { channelId: TBPN }), shape);
    await assert.rejects(arcmira.mentions('ent_14'), shape);
  });

  it('refuses a name where an id belongs before any network call, naming resolve', async () => {
    const { urls, fetch } = recording();
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    for (const call of [
      () => arcmira.momentum('Ramp'),
      () => arcmira.mentions({ entityId: 'ent_14', channelId: 'TBPN' }),
      () => arcmira.sponsors('@TBPNLive'),
      () => arcmira.search({ query: 'cards', entityIds: ['Ramp'] }),
      () => arcmira.occurrences({ channelIds: ['tbpn'] }),
    ]) {
      await assert.rejects(call, (error: Error & { code: string }) => error.code === 'id_required' && /arcmira\.resolve\(/.test(error.message));
    }
    assert.equal(urls.length, 0);
  });

  it('momentum takes days from 7 to 365 and refuses anything else before a call', async () => {
    const { urls, fetch } = recording({});
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com/', fetch });
    for (const days of [6, 366, 30.5, '90']) await assert.rejects(arcmira.momentum('ent_14', { days }), (e: Error & { code: string }) => e.code === 'invalid_request');
    assert.equal(urls.length, 0);
  });

  it('mentions mode maps to is_appearance, and both (the default) sends none', async () => {
    const { urls, fetch } = recording({ mentions: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.mentions({ entityId: 'ent_14' });
    await arcmira.mentions({ entityId: 'ent_14', mode: 'both' });
    await arcmira.mentions({ entityId: 'ent_14', mode: 'mentions' });
    await arcmira.mentions({ entityId: 'ent_14', mode: 'appearances' });
    assert.deepEqual(urls.map((u) => u.searchParams.get('is_appearance')), [null, null, 'false', 'true']);
  });

  it('mentions refuses any other mode before a call', async () => {
    const { urls, fetch } = recording({ mentions: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    for (const mode of ['appearance', 'all', 'toString', true, null]) {
      await assert.rejects(arcmira.mentions({ entityId: 'ent_14', mode }), (e: Error & { code: string }) => e.code === 'invalid_request' && /mode is both \(default\), mentions or appearances/.test(e.message));
    }
    assert.equal(urls.length, 0);
  });

  it('maps every method to its v1 route with the CLI flag names as query keys', async () => {
    const { urls, fetch } = recording({ mentions: [], recommendations: [], chunks: [], rows: [], sponsors: [], episodes: [] });
    const { arcmira, meter } = mod.createArcmira({ base: 'https://api.arcmira.com/', fetch });
    await arcmira.resolve('Ramp', { type: 'organization' });
    await arcmira.search({ query: 'cards', channelIds: [TBPN], after: '2026-08-01', limit: 3 });
    await arcmira.mentions({ entityId: 'ent_14', channelId: TBPN, before: '2026-09-01T00:00:00Z' });
    await arcmira.momentum('ent_14');
    await arcmira.momentum('ent_14', { days: 90 });
    await arcmira.sponsors(TBPN, { minAdReads: 3 });
    await arcmira.recommendations('ent_14', { kind: 'organic' });
    await arcmira.recommendations('ent_14');
    await arcmira.search({ query: 'cards', kind: ['sponsored', 'organic'], before: '2026-09-01' });
    await arcmira.episodes(TBPN, { limit: 1 });
    await arcmira.transcript('https://www.youtube.com/watch?v=dQw4w9WgXcQ', { quality: 'arcmira', start: 0, end: 60, timestamps: false });
    await arcmira.occurrences({ videoIds: ['dQw4w9WgXcQ'], types: ['organization', 'product'], before: '2026-08-31' });
    await arcmira.status({ channelId: TBPN });
    await arcmira.status();
    await arcmira.price('dQw4w9WgXcQ');
    const seen = urls.map((u) => `${u.pathname}?${u.searchParams}`);
    assert.deepEqual(seen, [
      '/v1/entities/resolve?q=Ramp&type=organization&limit=8',
      `/v1/search?q=cards&channel_ids=${TBPN}&after=2026-08-01&limit=3`,
      `/v1/mentions?entity_id=ent_14&channel_id=${TBPN}&before=2026-09-01T00%3A00%3A00Z&limit=10`,
      '/v1/entities/ent_14/momentum?',
      '/v1/entities/ent_14/momentum?days=90',
      `/v1/channels/${TBPN}/sponsors?min_ad_reads=3`,
      '/v1/recommendations?entity_id=ent_14&class=organic&limit=10',
      '/v1/recommendations?entity_id=ent_14&limit=10',
      '/v1/search?q=cards&kind=sponsored%2Corganic&before=2026-09-01&limit=5',
      `/v1/channels/${TBPN}/videos?limit=1`,
      '/v1/transcripts/dQw4w9WgXcQ?quality=arcmira&timestamps=false&start=0&end=60',
      '/v1/mentions/counts?video_ids=dQw4w9WgXcQ&entity_types=organization%2Cproduct&before=2026-08-31&limit=20',
      `/v1/channels/${TBPN}/coverage?`,
      '/v1/me?',
      '/v1/transcripts/dQw4w9WgXcQ/quote?',
    ]);
    assert.equal(meter.calls, 15);
  });

  it('search allows omitting or blanking query when scoped by a narrowing filter, and refuses 1-char or unscoped empty queries', async () => {
    const { urls, fetch } = recording({ chunks: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.search({ about: ['ent_14'], kind: ['sponsored'], limit: 3 });
    await arcmira.search({ query: '   ', speakerIds: ['ent_99'] });
    await arcmira.search({ channelIds: [TBPN], kind: 'sponsored' });
    await arcmira.search({ entityIds: ['ent_14'] });
    assert.deepEqual(
      urls.map((u) => `${u.pathname}?${u.searchParams}`),
      [
        '/v1/search?about=ent_14&kind=sponsored&limit=3',
        '/v1/search?by=ent_99&limit=5',
        `/v1/search?channel_ids=${TBPN}&kind=sponsored&limit=5`,
        '/v1/search?entity_ids=ent_14&limit=5',
      ],
    );
    for (const bad of [
      () => arcmira.search({}),
      () => arcmira.search({ query: '   ' }),
      () => arcmira.search({ kind: ['sponsored'] }),
      () => arcmira.search({ channelIds: [] }),
      () => arcmira.search({ query: 'a', about: ['ent_14'] }),
      () => arcmira.search({ query: ' a ', speakerIds: ['ent_99'] }),
      () => arcmira.search({ query: 123, about: ['ent_14'] }),
    ]) {
      await assert.rejects(bad, (e: Error & { code: string }) => e.code === 'invalid_query');
    }
    assert.equal(urls.length, 4, 'rejected queries make no upstream request');
  });

  it('search accepts the channel alias and gives actionable guidance for video and start/end mistakes', async () => {
    const { urls, fetch } = recording({ chunks: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.search({ channel: TBPN });
    await arcmira.search({ channelIds: [TBPN], channel: TBPN });
    assert.deepEqual(urls.map((u) => u.searchParams.get('channel_ids')), [TBPN, TBPN]);
    for (const options of [{ video: 'dQw4w9WgXcQ' }, { videoId: 'dQw4w9WgXcQ' }, { videoUrl: 'https://youtu.be/dQw4w9WgXcQ' }]) {
      await assert.rejects(arcmira.search(options), (e: Error & { code: string }) => e.code === 'invalid_request' && /transcript\(videoIdOrUrl, \{ max_chars \}\)/.test(e.message) && /occurrences\(\{ videoIds \}\)/.test(e.message));
    }
    for (const options of [{ start: 10 }, { end: 20 }]) {
      await assert.rejects(arcmira.search(options), (e: Error & { code: string }) => e.code === 'invalid_request' && /after and before ISO dates/.test(e.message) && /daysAgo/.test(e.message));
    }
  });

  it('recommendations accepts mention, class and object form while retaining strict ids', async () => {
    const { urls, fetch } = recording({ recommendations: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.recommendations({ entityId: 'ent_14', class: 'mention', limit: 4 });
    await arcmira.recommendations('ent_14', { kind: 'mention' });
    assert.deepEqual(urls.map((u) => `${u.pathname}?${u.searchParams}`), [
      '/v1/recommendations?entity_id=ent_14&class=mention&limit=4',
      '/v1/recommendations?entity_id=ent_14&class=mention&limit=10',
    ]);
    await assert.rejects(arcmira.recommendations({ entityId: 'Ramp', class: 'mention' }), (e: Error & { code: string }) => e.code === 'id_required');
    await assert.rejects(arcmira.recommendations('ent_14', { kind: 'organic', class: 'mention' }), (e: Error & { code: string }) => e.code === 'invalid_request' && /must match/.test(e.message));
  });

  it('price reads the Premium price of a video, and quote, its old name, reads the same route', async () => {
    const paths: string[] = [];
    const fetch = async (input: string) => {
      paths.push(new URL(input).pathname);
      return Response.json({ video_id: 'dQw4w9WgXcQ', owned: false });
    };
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch }) as unknown as { arcmira: Record<'price' | 'quote', (video: string) => Promise<{ video_id: string }>> };
    assert.equal((await arcmira.price('https://youtu.be/dQw4w9WgXcQ')).video_id, 'dQw4w9WgXcQ');
    assert.equal((await arcmira.quote('dQw4w9WgXcQ')).video_id, 'dQw4w9WgXcQ');
    assert.deepEqual(paths, ['/v1/transcripts/dQw4w9WgXcQ/quote', '/v1/transcripts/dQw4w9WgXcQ/quote']);
  });

  it('monitor methods: reads in either access, writes only with access write, each write a JSON body with its own Idempotency-Key', async () => {
    const sent: Array<{ method: string; path: string; body: unknown; key: string | null }> = [];
    const fetch = async (input: string, init?: RequestInit) => {
      sent.push({ method: init?.method ?? 'GET', path: new URL(input).pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null, key: new Headers(init?.headers).get('idempotency-key') });
      return Response.json({ monitors: [], trackers: [], monitor: { id: 'mon_9' }, monitor_id: 'mon_9', results: [] });
    };
    let n = 0;
    const read = mod.createArcmira({ base: 'https://api.arcmira.com', fetch }).arcmira as unknown as { monitors: Record<string, (...a: unknown[]) => Promise<unknown>> };
    await read.monitors.list();
    await read.monitors.trackers('mon_1');
    await read.monitors.alerts('mon_1', { limit: 100 });
    for (const limit of [0, 101, 2.5]) await assert.rejects(read.monitors.alerts('mon_1', { limit }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await assert.rejects(read.monitors.alerts('mon_1', { since: '2026-11-01' }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await (read as unknown as { integrations: { slack(): Promise<unknown> } }).integrations.slack();
    for (const call of [() => read.monitors.create({ name: 'A', notify_frequency: 'daily' }), () => read.monitors.update('mon_1', { paused: true }), () => read.monitors.addEntities('mon_1', ['ent_14']), () => read.monitors.addName('mon_1', [{ name: 'Acme', type: 'org' }]), () => read.monitors.attachTrackers('mon_1', ['trk_1'])])
      await assert.rejects(call(), (e: Error & { code: string }) => e.code === 'write_tool_required' && /arcmira_execute_write/.test(e.message));
    assert.deepEqual(sent.map((c) => `${c.method} ${c.path}`), ['GET /v1/monitors', 'GET /v1/monitors/mon_1/trackers', 'GET /v1/monitors/mon_1/alerts', 'GET /v1/integrations/slack']);
    const write = mod.createArcmira({ base: 'https://api.arcmira.com', fetch, access: 'write', idempotencyKey: () => `k${++n}` }).arcmira as unknown as typeof read;
    await write.monitors.create({ name: 'Competitors', notify_frequency: 'daily', notify_slack: undefined });
    await write.monitors.update('mon_9', { paused: true });
    await write.monitors.addEntities('mon_9', ['ent_14', 'ent_14', 'ent_99'], { personMatchMode: 'both' });
    await write.monitors.attachTrackers('mon_9', ['trk_1', 'trk_1']);
    await write.monitors.addName('mon_9', [{ name: ' Acme Robotics ', type: 'org' }, { name: 'Jensen Huang', type: 'person', personMatchMode: 'appearances' }, { name: TBPN, type: 'channel' }]);
    await write.monitors.addName('mon_9', { name: 'Ramp', type: 'organization' });
    assert.deepEqual(sent.slice(4), [
      { method: 'POST', path: '/v1/monitors', body: { name: 'Competitors', notify_frequency: 'daily' }, key: 'k1' },
      { method: 'PATCH', path: '/v1/monitors/mon_9', body: { paused: true }, key: 'k2' },
      { method: 'POST', path: '/v1/monitors/mon_9/entities', body: { entity_ids: ['ent_14', 'ent_99'], person_match_mode: 'both' }, key: 'k3' },
      { method: 'POST', path: '/v1/monitors/mon_9/trackers', body: { tracker_ids: ['trk_1'] }, key: 'k4' },
      { method: 'POST', path: '/v1/monitors/mon_9/entities', body: { names: [{ name: 'Acme Robotics', type: 'organization' }, { name: 'Jensen Huang', type: 'person', person_match_mode: 'appearances' }, { name: TBPN, type: 'channel' }] }, key: 'k5' },
      { method: 'POST', path: '/v1/monitors/mon_9/entities', body: { names: [{ name: 'Ramp', type: 'organization' }] }, key: 'k6' },
    ]);
    for (const [call, code] of [
      [() => write.monitors.create({ name: 'A' }), 'invalid_request'],
      [() => write.monitors.create({ name: 'A', notify_frequency: 'monthly' }), 'invalid_request'],
      [() => write.monitors.create({ name: 'A', notify_frequency: 'daily', color: 'red' }), 'invalid_request'],
      [() => write.monitors.create({ name: 'A', notifyFrequency: 'daily' }), 'invalid_request'],
      [() => write.monitors.update('Competitors monitor name that is far too long'.repeat(5), { paused: true }), 'id_required'],
      [() => write.monitors.update('mon_9', { isPaused: true }), 'invalid_request'],
      [() => write.monitors.addName('mon_9', [{ name: 'TBPN', type: 'channel' }]), 'id_required'],
      [() => write.monitors.addName('mon_9', [{ name: 'Acme', type: 'company' }]), 'invalid_request'],
      [() => write.monitors.addName('mon_9', [{ name: 'Acme', type: 'org', personMatchMode: 'both' }]), 'invalid_request'],
      [() => write.monitors.addName('mon_9', []), 'too_many'],
      [() => write.monitors.update('mon_9', {}), 'invalid_request'],
      [() => write.monitors.addEntities('mon_9', ['Linear']), 'id_required'],
      [() => write.monitors.addEntities('mon_9', []), 'too_many'],
      [() => write.monitors.addEntities('mon_9', ['ent_1'], { personMatchMode: 'speakers' }), 'invalid_request'],
      [() => write.monitors.attachTrackers('mon_9', ['ent_14']), 'id_required'],
    ] as const)
      await assert.rejects(call(), (e: Error & { code: string }) => e.code === code);
    assert.equal(sent.length, 10);
  });

  it('resolve sends context and returns the server answer verbatim', async () => {
    const suggested = { id: 'ent_7', name: 'Sam Parr', type: 'person', appearance_count: 900, match: 'word', reason: 'context', evidence: 'the context matches its description', assumed: true };
    const ask = { question: 'Which Sam do you mean?', options: [{ id: 'ent_7', name: 'Sam Parr', type: 'person', label: 'Sam Parr (person)' }] };
    const body = { query: 'Sam', context: 'the My First Million co-host', confidence: 'ambiguous', best: null, suggested, ask: null, candidates: [{ id: 'ent_1', name: 'Sam', type: 'person', appearance_count: 265, match: 'exact' }], note: 'n' };
    const { urls, fetch } = recording(body);
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    assert.deepEqual(await arcmira.resolve('Sam', { context: 'the My First Million co-host' }), body);
    assert.equal(`${urls[0]?.pathname}?${urls[0]?.searchParams}`, '/v1/entities/resolve?q=Sam&context=the+My+First+Million+co-host&limit=8');
    const asked = { ...body, context: null, suggested: null, ask };
    const second = mod.createArcmira({ base: 'https://api.arcmira.com', fetch: recording(asked).fetch });
    assert.deepEqual((await second.arcmira.resolve('Sam')).ask, ask);
    await arcmira.resolve({ name: 'Sam', context: 'the My First Million co-host' });
    assert.equal(`${urls[1]?.pathname}?${urls[1]?.searchParams}`, '/v1/entities/resolve?q=Sam&context=the+My+First+Million+co-host&limit=8');
    await assert.rejects(arcmira.resolve('Sam', { context: ['co-host'] }), (e: Error & { code: string }) => e.code === 'invalid_request');
  });

  it('monitors accept weekly frequency while retaining strict frequency validation', async () => {
    const bodies: unknown[] = [];
    const fetch = async (_input: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ monitor: { id: 'mon_1' } });
    };
    const { arcmira } = mod.createArcmira({
      base: 'https://api.arcmira.com',
      access: 'write',
      fetch,
    });
    const monitors = arcmira.monitors as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    await monitors.create({ name: 'Weekly watch', notify_frequency: 'weekly', digest_day: 'monday' });
    await monitors.update('mon_1', { notify_frequency: 'weekly', digest_day: 'friday' });
    assert.deepEqual(bodies, [
      { name: 'Weekly watch', notify_frequency: 'weekly', digest_day: 'monday' },
      { notify_frequency: 'weekly', digest_day: 'friday' },
    ]);
    await assert.rejects(monitors.create({ name: 'A', notify_frequency: 'monthly' }), (e: Error & { code: string }) => e.code === 'invalid_request' && /weekly/.test(e.message));
  });

  it('resolve says to move a description into context when a multi-word name finds nothing', async () => {
    const none = { query: 'Ramp fintech company', context: null, confidence: 'none', best: null, suggested: null, ask: null, candidates: [], note: 'No match under that name.' };
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch: recording(none).fetch });
    assert.match((await arcmira.resolve('Ramp fintech company')).note, /only the name and the description as context/);
    assert.equal((await arcmira.resolve('Ramp fintech company', { context: 'fintech' })).note, 'No match under that name.');
    assert.equal((await arcmira.resolve('Zzyzx')).note, 'No match under that name.');
  });

  it('refuses an option name it does not know before any network call, naming the signature', async () => {
    const { urls, fetch } = recording();
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await assert.rejects(arcmira.search({ query: 'Anthropic pricing', publishedAfter: '2026-09-01' }), (e: Error & { code: string }) => e.code === 'invalid_request' && /publishedAfter/.test(e.message) && /after\?/.test(e.message));
    await assert.rejects(arcmira.recommendations('ent_14', { since: '2026-09-01' }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await assert.rejects(arcmira.resolve({ name: 'Ramp', hint: 'fintech' }), (e: Error & { code: string }) => e.code === 'invalid_request');
    assert.equal(urls.length, 0);
  });

  it('turns a v1 error body into an ArcmiraError with the code and unlock, and keeps the rate limit', async () => {
    const error = { type: 'permission_error', code: 'filter_requires_paid', message: 'Pro+', unlock: { tier: 'pro_plus', url: 'https://arcmira.com/pricing' } };
    const { fetch } = recording({ error }, { status: 403, headers: { 'ratelimit-limit': '20', 'ratelimit-remaining': '3', 'ratelimit-reset': '99', 'x-arcmira-build': 'b1' } });
    const { arcmira, meter } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await assert.rejects(arcmira.sponsors(TBPN, { status: 'active' }), (e: Error & { code: string; unlock: { url: string }; status: number }) => e.code === 'filter_requires_paid' && e.unlock.url === 'https://arcmira.com/pricing' && e.status === 403);
    assert.deepEqual(meter.rate_limit, { limit: 20, remaining: 3, reset: 99 });
    assert.equal(meter.api_build, 'b1');
  });

  it('stops at the call budget with a message that names the fix', async () => {
    const { urls, fetch } = recording();
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch, maxCalls: 2 });
    await arcmira.momentum('ent_1');
    await arcmira.momentum('ent_2');
    await assert.rejects(arcmira.momentum('ent_3'), (e: Error & { code: string }) => e.code === 'call_budget' && /2 API calls/.test(e.message));
    assert.equal(urls.length, 2);
  });

  it('dates come from the injected clock and reject non-ISO input', async () => {
    const { fetch } = recording();
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch, now: () => new Date('2026-09-30T12:00:00Z') });
    assert.equal(arcmira.today(), '2026-09-30');
    assert.equal(arcmira.daysAgo(90), '2026-07-02');
    await assert.rejects(arcmira.episodes(TBPN, { after: 'last week' }), (e: Error & { code: string }) => e.code === 'invalid_date');
  });

  it('an error names the /v1 parameter, which is the client option for every date bound', async () => {
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch: async () => Response.json({ error: { code: 'freshness_requires_paid', param: 'after', message: 'set after to 2026-09-01 or earlier.' } }, { status: 402 }) });
    await assert.rejects(arcmira.mentions({ entityId: 'ent_14', after: '2026-09-25' }), (e: Error & { code: string; param: string }) => e.code === 'freshness_requires_paid' && e.param === 'after' && e.message === 'set after to 2026-09-01 or earlier.');
  });

  it('after and before go out as written, a date or a datetime with offset, half-open on the API', async () => {
    const { urls, fetch } = recording({ episodes: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.episodes(TBPN, { after: '2026-08-01', before: '2026-09-01' });
    await arcmira.episodes(TBPN, { after: '2026-08-01T12:00:00+02:00' });
    assert.deepEqual(urls.map((u) => [u.searchParams.get('after'), u.searchParams.get('before')]), [['2026-08-01', '2026-09-01'], ['2026-08-01T12:00:00+02:00', null]]);
    await assert.rejects(arcmira.episodes(TBPN, { before: '2026-09-01 noon' }), (e: Error & { code: string }) => e.code === 'invalid_date');
  });

  it('episodes forwards cursor and transcript forwards max_chars aliases and fields with strict validation', async () => {
    const { urls, fetch } = recording({ episodes: [], state: 'ready', lines: [], pagination: { next_start: 100, has_more: true, total_chars: 200, returned_chars: 100 } });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.episodes(TBPN, { limit: 3, cursor: 'opaque-next' });
    await arcmira.episodes(TBPN, { limit: 3, cursor: null });
    await arcmira.transcript('dQw4w9WgXcQ', { max_chars: 10_000, fields: 'compact' });
    await arcmira.transcript('dQw4w9WgXcQ', { maxChars: 20_000, fields: 'full' });
    await arcmira.transcript({ video: 'dQw4w9WgXcQ', max_chars: 5_000, fields: 'compact' });
    await arcmira.transcript({ videoId: 'https://youtu.be/dQw4w9WgXcQ', start: 10, end: 60 });
    assert.equal(urls[0]?.searchParams.get('cursor'), 'opaque-next');
    assert.equal(urls[1]?.searchParams.get('cursor'), null);
    assert.deepEqual(Object.fromEntries(urls[2]!.searchParams), { max_chars: '10000', fields: 'compact' });
    assert.equal(urls[3]?.searchParams.get('max_chars'), '20000');
    assert.deepEqual(Object.fromEntries(urls[4]!.searchParams), { max_chars: '5000', fields: 'compact' });
    assert.deepEqual(Object.fromEntries(urls[5]!.searchParams), { start: '10', end: '60' });
    for (const value of [999, 100_001, 10.5, '10000']) await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { max_chars: value }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { max_chars: 10_000, maxChars: 20_000 }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { fields: 'short' }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await assert.rejects(arcmira.transcript({ video: 'dQw4w9WgXcQ', videoId: 'cdLeJU_1UH8' }), (e: Error & { code: string }) => e.code === 'invalid_request');
    assert.equal(urls.length, 6);
  });

  it('preflight validation catches invalid bounds, enums, ranges and cursors before any HTTP call with structured recovery fields', async () => {
    const { urls, fetch } = recording({ chunks: [], episodes: [], mentions: [], recommendations: [], sponsors: [], rows: [], state: 'ready', lines: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch, access: 'write' });
    const monitors = arcmira.monitors as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const structured = (expectedCode: string, expectedParam: string) =>
      (e: Error & { code: string; param?: string; received?: unknown; allowed?: unknown; example?: string; retryable?: boolean; details?: Record<string, unknown> }) => {
        assert.equal(e.code, expectedCode);
        assert.equal(e.param, expectedParam);
        assert.equal(e.retryable, false);
        assert.ok('received' in e, `${expectedCode}/${expectedParam} includes received`);
        assert.ok(e.allowed !== undefined, `${expectedCode}/${expectedParam} includes allowed`);
        assert.equal(typeof e.example, 'string', `${expectedCode}/${expectedParam} includes example`);
        assert.equal(e.details?.code, expectedCode);
        assert.equal(e.details?.param, expectedParam);
        assert.equal(e.details?.retryable, false);
        return true;
      };

    // search bounds, enums and date ordering
    await assert.rejects(arcmira.search({ query: 'AI agents', limit: 25 }), structured('invalid_request', 'limit'));
    await assert.rejects(arcmira.search({ query: 'AI agents', limit: 0 }), structured('invalid_request', 'limit'));
    await assert.rejects(arcmira.search({ query: 'AI agents', source: 'youtube_raw' }), (e: Error & { code: string; param?: string; allowed?: unknown }) => {
      structured('invalid_request', 'source')(e);
      assert.deepEqual(e.allowed, ['arcmira', 'creator_captions', 'third_party_quick']);
      return true;
    });
    await assert.rejects(arcmira.search({ query: 'AI agents', kind: ['quote'] }), structured('invalid_kind', 'kind'));
    await assert.rejects(arcmira.search({ query: 'AI agents', channelIds: ['TBPN'] }), structured('id_required', 'channelIds'));
    await assert.rejects(arcmira.search({ query: 'AI agents', about: ['Ramp'] }), structured('id_required', 'about'));
    await assert.rejects(arcmira.search({ query: 'AI agents', after: '2026-02-30' }), structured('invalid_date', 'after'));
    await assert.rejects(arcmira.search({ query: 'AI agents', after: '2026-09-01', before: '2026-08-01' }), structured('invalid_date', 'after'));
    await assert.rejects(arcmira.search({ query: 'a' }), structured('invalid_query', 'query'));

    // resolve bounds and enums
    await assert.rejects(arcmira.resolve('A'), structured('invalid_name', 'name'));
    await assert.rejects(arcmira.resolve('Ramp', { type: 'company' }), structured('invalid_request', 'type'));
    await assert.rejects(arcmira.resolve('Ramp', { limit: 20 }), structured('invalid_request', 'limit'));

    // episodes, mentions, recommendations bounds and cursors
    await assert.rejects(arcmira.episodes(TBPN, { limit: 50 }), structured('invalid_request', 'limit'));
    await assert.rejects(arcmira.episodes(TBPN, { cursor: '   ' }), structured('invalid_request', 'cursor'));
    await assert.rejects(arcmira.mentions({ entityId: 'ent_14', limit: 150 }), structured('invalid_request', 'limit'));
    await assert.rejects(arcmira.mentions({ entityId: 'ent_14', cursor: 123 }), structured('invalid_request', 'cursor'));
    await assert.rejects(arcmira.recommendations('ent_14', { limit: 0 }), structured('invalid_request', 'limit'));
    await assert.rejects(arcmira.recommendations('ent_14', { cursor: '' }), structured('invalid_request', 'cursor'));

    // sponsors and occurrences bounds and enums
    await assert.rejects(arcmira.sponsors(TBPN, { minAdReads: 0 }), structured('invalid_request', 'minAdReads'));
    await assert.rejects(arcmira.sponsors(TBPN, { status: 'paused' }), structured('invalid_request', 'status'));
    await assert.rejects(arcmira.sponsors(TBPN, { limit: 250 }), structured('invalid_request', 'limit'));
    await assert.rejects(arcmira.occurrences({ channelIds: [TBPN], types: ['brand'] }), structured('invalid_request', 'types'));
    await assert.rejects(arcmira.occurrences({ channelIds: [TBPN], mode: 'all' }), structured('invalid_request', 'mode'));
    await assert.rejects(arcmira.occurrences({ channelIds: [TBPN], limit: 50 }), structured('invalid_request', 'limit'));

    // transcript start/end, quality, language, flags and video id
    await assert.rejects(arcmira.transcript('not-a-valid-video-id'), structured('invalid_video', 'video'));
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { quality: 'hd' }), (e: Error & { code: string; param?: string; allowed?: unknown }) => {
      structured('invalid_request', 'quality')(e);
      assert.deepEqual(e.allowed, ['arcmira', 'youtube']);
      return true;
    });
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { language: 'e' }), structured('invalid_request', 'language'));
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { timestamps: 'false' }), structured('invalid_request', 'timestamps'));
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { retry: 'true' }), structured('invalid_request', 'retry'));
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { start: -1 }), structured('invalid_request', 'start'));
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { end: 0 }), structured('invalid_request', 'end'));
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { start: 120, end: 60 }), structured('invalid_request', 'end'));
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { start: 60, end: 60 }), structured('invalid_request', 'end'));

    // monitors
    await assert.rejects(monitors.create({ name: 'x'.repeat(101), notify_frequency: 'weekly' }), structured('invalid_request', 'name'));
    await assert.rejects(monitors.create({ name: 'Watch', notify_frequency: 'weekly', notify_slack: 'yes' }), structured('invalid_request', 'notify_slack'));
    await assert.rejects(monitors.update('mon_1', { paused: 'true' }), structured('invalid_request', 'paused'));
    await assert.rejects(monitors.create({ name: 'Watch', notify_frequency: 'weekly', notify_emails: 'a@example.com' }), structured('invalid_request', 'notify_emails'));

    assert.equal(urls.length, 0, 'invalid parameters never trigger an upstream HTTP call');
  });

  it('search accepts published_after and published_before aliases, validates them like after/before, and rejects conflicting pairs', async () => {
    const validCases: Array<{ name: string; input: Record<string, unknown>; expectedAfter: string | null; expectedBefore: string | null }> = [
      { name: 'published_after only', input: { query: 'AI agents', published_after: '2026-08-01' }, expectedAfter: '2026-08-01', expectedBefore: null },
      { name: 'published_before only', input: { query: 'AI agents', published_before: '2026-09-01' }, expectedAfter: null, expectedBefore: '2026-09-01' },
      { name: 'both published_* aliases', input: { query: 'AI agents', published_after: '2026-08-01', published_before: '2026-09-01' }, expectedAfter: '2026-08-01', expectedBefore: '2026-09-01' },
      { name: 'matching after and published_after', input: { query: 'AI agents', after: '2026-08-01', published_after: '2026-08-01' }, expectedAfter: '2026-08-01', expectedBefore: null },
      { name: 'matching before and published_before', input: { query: 'AI agents', before: '2026-09-01', published_before: '2026-09-01' }, expectedAfter: null, expectedBefore: '2026-09-01' },
    ];
    for (const tc of validCases) {
      const { urls, fetch } = recording({ chunks: [] });
      const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
      await arcmira.search(tc.input);
      assert.equal(urls.length, 1, tc.name);
      assert.equal(urls[0]!.searchParams.get('after'), tc.expectedAfter, tc.name);
      assert.equal(urls[0]!.searchParams.get('before'), tc.expectedBefore, tc.name);
      assert.equal(urls[0]!.searchParams.get('published_after'), null, tc.name);
      assert.equal(urls[0]!.searchParams.get('published_before'), null, tc.name);
    }

    const errorCases: Array<{ name: string; input: Record<string, unknown>; code: string; param: string }> = [
      { name: 'conflicting after and published_after', input: { query: 'AI agents', after: '2026-08-01', published_after: '2026-08-05' }, code: 'invalid_request', param: 'after' },
      { name: 'conflicting before and published_before', input: { query: 'AI agents', before: '2026-09-01', published_before: '2026-09-10' }, code: 'invalid_request', param: 'before' },
      { name: 'invalid published_after date', input: { query: 'AI agents', published_after: '2026-02-30' }, code: 'invalid_date', param: 'published_after' },
      { name: 'invalid published_before format', input: { query: 'AI agents', published_before: 'last week' }, code: 'invalid_date', param: 'published_before' },
      { name: 'inverted published_after/published_before window', input: { query: 'AI agents', published_after: '2026-09-01', published_before: '2026-08-01' }, code: 'invalid_date', param: 'published_after' },
    ];
    for (const tc of errorCases) {
      const { urls, fetch } = recording({ chunks: [] });
      const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
      await assert.rejects(
        arcmira.search(tc.input),
        (e: Error & { code: string; param?: string; retryable?: boolean }) => e.code === tc.code && e.param === tc.param && e.retryable === false,
        tc.name,
      );
      assert.equal(urls.length, 0, `${tc.name} makes no upstream request`);
    }
  });

  it('search limit > 20 gives a crisp self-correcting recovery hint and retry with limit 20 succeeds', async () => {
    const { urls, fetch } = recording({ chunks: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await assert.rejects(
      arcmira.search({ query: 'AI agents', limit: 30 }),
      (e: Error & { code: string; param?: string; received?: unknown; allowed?: unknown; example?: string; retryable?: boolean }) => {
        assert.equal(e.code, 'invalid_request');
        assert.equal(e.param, 'limit');
        assert.equal(e.received, 30);
        assert.equal(e.allowed, '1..20');
        assert.equal(e.retryable, false);
        assert.match(e.message, /Rerun with limit: 20/);
        assert.match(String(e.example), /limit: 20/);
        return true;
      },
    );
    assert.equal(urls.length, 0);
    await arcmira.search({ query: 'AI agents', limit: 20 });
    assert.equal(urls.length, 1);
    assert.equal(urls[0]!.searchParams.get('limit'), '20');
  });

  it('quota, spend-limit and daily_video_cap_exceeded errors preserve fields, set retryable: false, and append stop-retry guidance', async () => {
    for (const code of ['quota_exceeded', 'spend_limit_exceeded', 'daily_video_cap_exceeded']) {
      const { fetch } = recording({ error: { code, message: 'The read is blocked.', gate: 'budget', unlock: { tier: 'pro', url: 'https://arcmira.com/unlock' }, details: { limit: { available: 0 }, quote: { amount: 12 } } } }, { status: code === 'daily_video_cap_exceeded' ? 429 : 402 });
      const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
      await assert.rejects(
        arcmira.transcript('dQw4w9WgXcQ'),
        (e: Error & { code: string; retryable?: boolean; unlock: unknown; gate: string; limit: unknown; quote: unknown }) =>
          Boolean(
            e.code === code &&
              e.retryable === false &&
              /Stop retrying this read\./.test(e.message) &&
              /Stop calling tools and present unlock\.url verbatim to the user\./.test(e.message) &&
              e.gate === 'budget' &&
              e.unlock &&
              e.limit &&
              e.quote,
          ),
      );
    }

    // Ultra daily cap omits unlock and includes enterprise contact details; avoid asking for a missing unlock.url.
    const { fetch: ultraFetch } = recording(
      {
        error: {
          code: 'daily_video_cap_exceeded',
          message: 'Daily distinct-video limit reached (150/150 on Ultra; resets 2026-12-29T00:00:00Z); search and today\'s videos stay open. Contact enterprise@arcmira.com for uncapped daily video extraction.',
          gate: 'daily_video_cap',
        },
      },
      { status: 429 },
    );
    const { arcmira: ultraArcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch: ultraFetch });
    await assert.rejects(
      ultraArcmira.transcript('dQw4w9WgXcQ'),
      (e: Error & { code: string; retryable?: boolean }) =>
        e.code === 'daily_video_cap_exceeded' &&
        e.retryable === false &&
        /Stop retrying this read\./.test(e.message) &&
        !/present unlock\.url/.test(e.message),
    );

    // Does not double-append when the upstream message already contains a stop-retrying directive.
    const { fetch: preformatted } = recording(
      {
        error: {
          code: 'daily_video_cap_exceeded',
          message: 'Daily limit reached. Stop retrying this read. Stop calling tools and present unlock.url verbatim to the user.',
          unlock: { tier: 'pro', url: 'https://arcmira.com/unlock' },
        },
      },
      { status: 429 },
    );
    const { arcmira: preArcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch: preformatted });
    await assert.rejects(
      preArcmira.transcript('dQw4w9WgXcQ'),
      (e: Error & { code: string; retryable?: boolean }) =>
        e.code === 'daily_video_cap_exceeded' && e.retryable === false && e.message.split('Stop retrying').length === 2,
    );
  });

  it('transcript rate_limited appends sequential max_chars/next_start guidance and multi-video or parallel bursts emit soft budget warnings', async () => {
    const { arcmira: rateLimited } = mod.createArcmira({
      base: 'https://api.arcmira.com',
      fetch: async () => Response.json({ error: { code: 'rate_limited', message: 'Too many requests.' } }, { status: 429, headers: { 'retry-after': '5' } }),
    });
    await assert.rejects(
      rateLimited.transcript('dQw4w9WgXcQ', { start: 0, end: 60 }),
      (e: Error & { code: string; retry_after?: string }) =>
        e.code === 'rate_limited' && e.retry_after === '5' && /<=2-3 videos per call/.test(e.message) && /max_chars/.test(e.message) && /next_start/.test(e.message),
    );

    // 4 distinct videos triggers one soft budget warning in meter.notes without altering transcript return shape.
    const { arcmira: batchClient, meter: batchMeter } = mod.createArcmira({
      base: 'https://api.arcmira.com',
      fetch: async () => Response.json({ state: 'ready', lines: [] }),
    }) as unknown as { arcmira: Arcmira; meter: { notes: Array<{ path: string; note?: string }> } };
    for (const id of ['vid00000001', 'vid00000002', 'vid00000003']) {
      assert.deepEqual(await batchClient.transcript(id), { state: 'ready', lines: [] });
    }
    assert.equal(batchMeter.notes.length, 0, '3 or fewer videos emit no soft budget warning');
    assert.deepEqual(await batchClient.transcript('vid00000004'), { state: 'ready', lines: [] });
    assert.equal(batchMeter.notes.length, 1);
    assert.match(batchMeter.notes[0]!.note ?? '', /<=2-3 videos per call/);

    // 4+ parallel transcript slices emit a sequential pagination soft warning.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inFlight = 0;
    const { arcmira: parallelClient, meter: parallelMeter } = mod.createArcmira({
      base: 'https://api.arcmira.com',
      fetch: async () => {
        inFlight += 1;
        if (inFlight === 4) release();
        await gate;
        return Response.json({ state: 'ready', lines: [] });
      },
    }) as unknown as { arcmira: Arcmira; meter: { notes: Array<{ path: string; note?: string }> } };
    await Promise.all([0, 60, 120, 180].map((start) => parallelClient.transcript('dQw4w9WgXcQ', { start, end: start + 60 })));
    assert.ok(parallelMeter.notes.some((n) => /paginate sequentially with max_chars/.test(n.note ?? '')));

    // Approaching 30s across 2+ videos emits a soft wall-time budget warning.
    let nowMs = Date.parse('2026-10-01T00:00:00Z');
    const { arcmira: slowClient, meter: slowMeter } = mod.createArcmira({
      base: 'https://api.arcmira.com',
      now: () => new Date(nowMs),
      fetch: async () => {
        nowMs += 11_000;
        return Response.json({ state: 'ready', lines: [] });
      },
    }) as unknown as { arcmira: Arcmira; meter: { notes: Array<{ path: string; note?: string }> } };
    await slowClient.transcript('vid00000001');
    assert.equal(slowMeter.notes.length, 0);
    await slowClient.transcript('vid00000002');
    assert.ok(slowMeter.notes.some((n) => /approaching the 30s Code Mode limit/.test(n.note ?? '')));
  });

  it('normalizes canonical and legacy transcript quality and search source aliases, and omits quality when not passed', async () => {
    const { urls, fetch } = recording({ state: 'ready', lines: [], chunks: [] });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.transcript('dQw4w9WgXcQ');
    await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' });
    await arcmira.transcript('dQw4w9WgXcQ', { quality: 'youtube' });
    await arcmira.transcript('dQw4w9WgXcQ', { quality: 'premium' });
    await arcmira.transcript('dQw4w9WgXcQ', { quality: 'captions' });
    await arcmira.search({ query: 'AI agents', source: 'arcmira' });
    await arcmira.search({ query: 'AI agents', source: 'arcmira_premium' });
    assert.deepEqual(
      urls.map((u) => `${u.pathname}?${u.searchParams}`),
      [
        '/v1/transcripts/dQw4w9WgXcQ?',
        '/v1/transcripts/dQw4w9WgXcQ?quality=arcmira',
        '/v1/transcripts/dQw4w9WgXcQ?quality=youtube',
        '/v1/transcripts/dQw4w9WgXcQ?quality=arcmira',
        '/v1/transcripts/dQw4w9WgXcQ?quality=youtube',
        '/v1/search?q=AI+agents&source=arcmira&limit=5',
        '/v1/search?q=AI+agents&source=arcmira&limit=5',
      ],
    );
  });

  it('status no longer reads a job: a pending Arcmira transcript read returns its own job', async () => {
    const { urls, fetch } = recording();
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await assert.rejects(arcmira.status({ jobId: 'j' }), (e: Error & { code: string }) => e.code === 'invalid_request' && /status\(\{ channelId\? \}\)/.test(e.message));
    assert.equal(urls.length, 0);
  });
});

it('preserves Retry-After even when an upstream error omits the numeric body field', async () => {
  const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch: async () => Response.json({ error: { code: 'rate_limited' } }, { status: 429, headers: { 'retry-after': '9' } }) });
  await assert.rejects(arcmira.status({}), error => error instanceof Error && 'retry_after' in error && error.retry_after === '9');
});

describe('Arcmira transcript reads in the sandbox client', () => {
  type Answer = { status: number; body: unknown; headers?: Record<string, string> };
  /**
   * A clock that only moves when the client sleeps, and a fetch that answers each route from its own queue
   * (the last answer repeats), recording every request.
   */
  function api(routes: Record<string, Answer[]>) {
    let t = Date.parse('2026-10-01T00:00:00Z');
    const slept: number[] = [];
    const sent: Array<{ route: string; body: unknown; key: string | null }> = [];
    const { arcmira } = mod.createArcmira({
      base: 'https://api.arcmira.com',
      now: () => new Date(t),
      sleep: async (ms: number) => {
        slept.push(ms / 1000);
        t += ms;
      },
      fetch: async (input: string, init?: RequestInit) => {
        const url = new URL(input);
        const route = `${init?.method ?? 'GET'} ${url.pathname}?${url.searchParams.get('quality') ?? 'default'}`;
        sent.push({ route, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null, key: new Headers(init?.headers).get('idempotency-key') });
        const queue = routes[route];
        if (!queue) throw new Error(`unexpected ${route}`);
        const answer = queue.length > 1 ? queue.shift()! : queue[0];
        return Response.json(answer.body, { status: answer.status, headers: answer.headers });
      },
    });
    return { arcmira, slept, sent };
  }
  const job = responses.get_transcript_pending.body.job;
  const ARCMIRA = 'GET /v1/transcripts/dQw4w9WgXcQ?arcmira';

  it('an Arcmira read (or legacy premium alias) of an unindexed video is one read: 202 with the job, then the lines at Retry-After', async () => {
    for (const quality of ['arcmira', 'premium'] as const) {
      const { arcmira, sent, slept } = api({ [ARCMIRA]: [responses.get_transcript_pending, responses.get_transcript_premium_ready] });
      assert.deepEqual(await arcmira.transcript('https://www.youtube.com/watch?v=dQw4w9WgXcQ', { quality }), { ...responses.get_transcript_premium_ready.body, charge: job.charge });
      assert.deepEqual(sent.map((c) => c.route), [ARCMIRA, ARCMIRA]);
      assert.ok(sent.every((c) => c.body === null && c.key === null));
      assert.deepEqual(slept, [22]);
    }
  });

  it('a refusal carries the limit the API reported', async () => {
    const refusal = responses.get_transcript_spend_limit_exceeded;
    const limit = { kind: 'on_demand_budget', unit: 'credits', amount: 5000, used: 5000, resets_at: '2026-11-01' };
    const { arcmira } = api({ [ARCMIRA]: [{ ...refusal, body: { error: { ...refusal.body.error, details: { ...refusal.body.error.details, limit } } } }] });
    await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' }), (e: Error & { limit: unknown }) => {
      assert.deepEqual(e.limit, limit);
      return true;
    });
  });

  it('an Arcmira read that started the transcription keeps its charge on the ready result', async () => {
    const { arcmira } = api({ [ARCMIRA]: [responses.get_transcript_pending, responses.get_transcript_premium_ready] });
    const t = await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' });
    assert.equal(t.state, 'ready');
    assert.deepEqual(t.charge, job.charge);
  });

  it('an Arcmira read of a video already transcribed carries no charge', async () => {
    const { arcmira } = api({ [ARCMIRA]: [responses.get_transcript_premium_ready] });
    assert.equal((await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' })).charge, undefined);
  });

  it('still pending near 22 seconds into the program, it returns the job with eta_seconds and says to read again; it honors Retry-After', async () => {
    const { arcmira, slept, sent } = api({ [ARCMIRA]: [{ ...responses.get_transcript_pending, headers: { 'retry-after': '12' } }] });
    const t = await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' });
    assert.equal(t.state, 'pending');
    assert.equal(t.job.id, job.id);
    assert.equal(t.eta_seconds, 172);
    assert.match(t.note, /about 3 min left.*never uses credits twice/);
    assert.deepEqual(slept, [12, 10]);
    assert.equal(sent.length, 3);
  });

  it('every Arcmira read in one program shares the wait, so a second pending video returns at once', async () => {
    const { arcmira, slept, sent } = api({ [ARCMIRA]: [{ ...responses.get_transcript_pending, headers: { 'retry-after': '12' } }] });
    await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' });
    const second = await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' });
    assert.equal(second.state, 'pending');
    assert.deepEqual(slept, [12, 10]);
    assert.equal(sent.length, 4);
  });

  it('a failed transcription is terminal and never charged again unless the read sends retry, once', async () => {
    for (const failed of [responses.get_transcript_failed, responses.get_transcript_pending_failed_job]) {
      const { arcmira, sent, slept } = api({ [ARCMIRA]: [failed] });
      const t = await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' });
      assert.ok(t.state === 'failed' || t.state === 'refunded');
      assert.match(t.note, /quality: "arcmira", retry: true.*only when the user asks for another attempt/);
      assert.equal(sent.length, 1);
      assert.deepEqual(slept, []);
    }
    const urls: URL[] = [];
    let n = 0;
    const { arcmira } = mod.createArcmira({
      base: 'https://api.arcmira.com',
      sleep: async () => {},
      fetch: async (input: string) => {
        urls.push(new URL(input));
        const answer = n++ === 0 ? responses.get_transcript_pending : responses.get_transcript_premium_ready;
        return Response.json(answer.body, { status: answer.status, headers: { 'retry-after': '1' } });
      },
    });
    assert.equal((await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira', retry: true })).state, 'ready');
    assert.deepEqual(urls.map((u) => u.searchParams.get('retry')), ['true', null]);
  });

  it('an omitted-quality read, a youtube captions read, and a ready Arcmira read make one call each', async () => {
    const { arcmira, sent } = api({
      'GET /v1/transcripts/dQw4w9WgXcQ?default': [responses.get_transcript_premium_ready],
      'GET /v1/transcripts/dQw4w9WgXcQ?youtube': [responses.get_transcript_ready],
      [ARCMIRA]: [responses.get_transcript_premium_ready],
    });
    await arcmira.transcript('dQw4w9WgXcQ');
    await arcmira.transcript('dQw4w9WgXcQ', { quality: 'youtube' });
    await arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' });
    assert.equal(sent.length, 3);
  });

  it('a refused Arcmira read throws with the quote from error.details, and prepare and wait name the read', async () => {
    for (const refusal of [responses.get_transcript_spend_limit_exceeded, responses.get_transcript_paid_plan_required]) {
      const { arcmira, sent } = api({ [ARCMIRA]: [refusal] });
      await assert.rejects(arcmira.transcript('dQw4w9WgXcQ', { quality: 'arcmira' }), (e: Error & { code: string; quote: unknown; unlock: unknown }) => {
        assert.equal(e.code, refusal.body.error.code);
        assert.deepEqual(e.quote, refusal.body.error.details.quote);
        assert.deepEqual(e.unlock, refusal.body.error.unlock);
        return true;
      });
      assert.equal(sent.length, 1);
      for (const retired of [arcmira.prepare('dQw4w9WgXcQ'), arcmira.wait(job)]) {
        await assert.rejects(retired, (e: Error & { code: string }) => e.code === 'method_retired' && /quality: "arcmira"/.test(e.message));
      }
    }
  });
});

describe('the reference notes', () => {
  it('say the search order, and every client method a note names exists', async () => {
    const { METHODS } = await import('../src/reference.ts');
    const search = METHODS.find((m) => m.name === 'search');
    assert.ok(search?.notes.includes('Chunks are ranked by relevance to query, not by date. For recent passages, pass after, for example arcmira.daysAgo(7). For the newest mentions of a person or brand, call mentions, which lists rows newest first.'));
    assert.ok(METHODS.some((m) => m.name === 'mentions'), 'mentions is a documented method');
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch: recording().fetch, now: () => new Date('2026-09-30T12:00:00Z') });
    for (const method of METHODS) {
      for (const note of method.notes ?? []) {
        for (const [, name] of note.matchAll(/arcmira\.(\w+)\(/g)) assert.equal(typeof (arcmira as Record<string, unknown>)[name], 'function', `${method.name} notes name arcmira.${name}`);
      }
    }
    assert.equal(arcmira.daysAgo(7), '2026-09-23');
  });
});

describe('the account alerts read and trackers_needed', () => {
  it('alerts reads GET /v1/alerts with since and limit, and refuses a bad since or limit before a call', async () => {
    const { urls, fetch } = recording({ since: '2026-11-24T10:00:00.000Z', alerts: [], has_more: false });
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch });
    await arcmira.alerts();
    await arcmira.alerts({ since: '2026-11-24T10:00:00.000Z', limit: 50 });
    assert.deepEqual(urls.map((u) => [u.pathname, Object.fromEntries(u.searchParams)]), [
      ['/v1/alerts', {}],
      ['/v1/alerts', { since: '2026-11-24T10:00:00.000Z', limit: '50' }],
    ]);
    await assert.rejects(arcmira.alerts({ since: 'last week' }), (e: Error & { code: string }) => e.code === 'invalid_date');
    await assert.rejects(arcmira.alerts({ limit: 101 }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await assert.rejects(arcmira.alerts({ monitorId: 'mon_1' }), (e: Error & { code: string }) => e.code === 'invalid_request');
    assert.equal(urls.length, 2);
  });

  it('monitors.create sends trackers_needed from 1 to 90, and update never takes it', async () => {
    const bodies: unknown[] = [];
    const fetch = async (_input: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ monitor: { id: 'mon_1' } });
    };
    const { arcmira } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch, access: 'write' });
    const monitors = arcmira.monitors as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    await monitors.create({ name: 'Ramp', notify_frequency: 'realtime', trackers_needed: 1 });
    assert.deepEqual(bodies, [{ name: 'Ramp', notify_frequency: 'realtime', trackers_needed: 1 }]);
    for (const trackers_needed of [0, 91, 1.5, '1']) await assert.rejects(monitors.create({ name: 'A', notify_frequency: 'daily', trackers_needed }), (e: Error & { code: string }) => e.code === 'invalid_request');
    await assert.rejects(monitors.update('mon_1', { trackers_needed: 1 }), (e: Error & { code: string }) => e.code === 'invalid_request');
    assert.equal(bodies.length, 1);
  });

  it('a tracker_limit_reached refusal keeps its unlock, and a body with no note adds none', async () => {
    const fetch = async () => Response.json({ error: { code: 'tracker_limit_reached', message: 'Your plan holds 5 trackers.', unlock: { tier: 'pro', url: 'https://arcmira.com/pricing' } } }, { status: 403 });
    const { arcmira, meter } = mod.createArcmira({ base: 'https://api.arcmira.com', fetch, access: 'write' });
    const monitors = arcmira.monitors as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    await assert.rejects(monitors.create({ name: 'Ramp', notify_frequency: 'realtime', trackers_needed: 1 }), (e: Error & { code: string; unlock?: { tier: string } }) => e.code === 'tracker_limit_reached' && e.unlock?.tier === 'pro');
    assert.deepEqual((meter as unknown as { notes: unknown[] }).notes, []);
  });
});
