import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMcpHandler } from 'agents/mcp/server';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  LOG_LEVEL_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  SERVER_INFO_META_KEY,
  SUPPORTED_PROTOCOL_VERSIONS,
  localhostAllowedHostnames,
} from '@modelcontextprotocol/server';
import worker from '../src/index.ts';
import { createApiClient } from '../src/api.ts';
import { checkCredential } from '../src/auth.ts';
import { tryFastMcp } from '../src/fast-mcp.ts';
import { CHANNEL_ID, DATE_BOUND, ENTITY_ID, parseVideoId } from '../src/ids.ts';
import * as mcpProtocol from '../src/mcp-protocol.ts';
import { renderExecution } from '../src/output.ts';
import {
  CHANNEL_ID as SANDBOX_CHANNEL_ID,
  DATE_BOUND as SANDBOX_DATE_BOUND,
  ENTITY_ID as SANDBOX_ENTITY_ID,
  videoIdOf,
} from '../src/sandbox/client.js';
import { APPS_PATH, MCP_PATH, SURFACES, createServer, type Caller, type Surface } from '../src/server.ts';
import { callTool, withFetch, withoutRecords } from './handler.ts';

const MCP_SURFACE = SURFACES.get(MCP_PATH)!;
const APPS_SURFACE = SURFACES.get(APPS_PATH)!;

const MODERN_META = {
  [PROTOCOL_VERSION_META_KEY]: '2026-07-28',
  [CLIENT_CAPABILITIES_META_KEY]: {},
  [CLIENT_INFO_META_KEY]: { name: 'parity-client', version: '1.0.0' },
};

const EMPTY_CTX = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

function makeCaller(): Caller {
  return {
    api: (call) => createApiClient({ ARCMIRA_API_BASE: 'https://api.arcmira.com' }, 'arc_sk_fixture', call),
    sandbox: () => {
      throw new Error('sandbox unused in parity test');
    },
    record: () => {},
  };
}

function parseWire(text: string): unknown {
  const dataLines = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice(5)));
  if (dataLines.length === 1) return dataLines[0];
  if (dataLines.length > 1) return dataLines;
  return text === '' ? null : JSON.parse(text);
}

async function runSdk(
  request: Request,
  surface: Surface,
  serveSkills: boolean,
  deploy: string | null,
): Promise<{ status: number; body: unknown }> {
  const handler = createMcpHandler(() => createServer(makeCaller(), deploy, surface, serveSkills), {
    route: surface.path,
  });
  const response = await handler(request, {}, EMPTY_CTX);
  return { status: response.status, body: parseWire(await response.text()) };
}

async function runFast(
  request: Request,
  parsedBody: unknown,
  surface: Surface,
  serveSkills: boolean,
  deploy: string | null,
): Promise<{ status: number; body: unknown } | null> {
  const response = await tryFastMcp(request, parsedBody, surface, serveSkills, deploy, makeCaller());
  if (response === null) return null;
  return { status: response.status, body: parseWire(await response.text()) };
}

function modernRequest(path: string, method: string, params: Record<string, unknown> = {}, id: number | null = 1, extraHeaders: Record<string, string> = {}) {
  const fullParams = { ...params, _meta: { ...MODERN_META, ...(params._meta as Record<string, unknown> | undefined) } };
  const payload =
    id === null
      ? { jsonrpc: '2.0', method, params: fullParams }
      : { jsonrpc: '2.0', id, method, params: fullParams };
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': method,
  };
  if (method === 'tools/call' || method === 'prompts/get') {
    if (typeof params.name === 'string') headers['mcp-name'] = params.name;
  } else if (method === 'resources/read') {
    if (typeof params.uri === 'string') headers['mcp-name'] = params.uri;
  }
  Object.assign(headers, extraHeaders);
  return {
    payload,
    make: () =>
      new Request(`https://mcp.arcmira.com${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      }),
  };
}

function legacyRequest(path: string, payload: unknown, extraHeaders: Record<string, string> = {}) {
  return {
    payload,
    make: () =>
      new Request(`https://mcp.arcmira.com${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...extraHeaders,
        },
        body: JSON.stringify(payload),
      }),
  };
}

describe('fast MCP dispatcher parity with the SDK handler', () => {
  const modernCases: Array<{ label: string; surface: Surface; skills: boolean; deploy: string | null; method: string; params?: Record<string, unknown> }> = [
    { label: '/mcp server/discover', surface: MCP_SURFACE, skills: true, deploy: null, method: 'server/discover' },
    { label: '/mcp server/discover (no skills)', surface: MCP_SURFACE, skills: false, deploy: null, method: 'server/discover' },
    { label: '/mcp/apps server/discover', surface: APPS_SURFACE, skills: false, deploy: null, method: 'server/discover' },
    { label: '/mcp tools/list', surface: MCP_SURFACE, skills: true, deploy: null, method: 'tools/list' },
    { label: '/mcp/apps tools/list', surface: APPS_SURFACE, skills: false, deploy: null, method: 'tools/list' },
    { label: '/mcp prompts/list', surface: MCP_SURFACE, skills: true, deploy: null, method: 'prompts/list' },
    { label: '/mcp prompts/get', surface: MCP_SURFACE, skills: true, deploy: null, method: 'prompts/get', params: { name: 'weekly-brand-watch', arguments: { brand: 'Linear' } } },
    { label: '/mcp skills/list', surface: MCP_SURFACE, skills: true, deploy: null, method: 'skills/list' },
    { label: '/mcp skills/get', surface: MCP_SURFACE, skills: true, deploy: null, method: 'skills/get', params: { uri: 'skill://youtube-clip-finder/SKILL.md' } },
    { label: '/mcp resources/list', surface: MCP_SURFACE, skills: true, deploy: null, method: 'resources/list' },
    { label: '/mcp resources/read', surface: MCP_SURFACE, skills: true, deploy: null, method: 'resources/read', params: { uri: 'skill://youtube-clipper/SKILL.md' } },
    { label: '/mcp arcmira_describe (no deploy)', surface: MCP_SURFACE, skills: true, deploy: null, method: 'tools/call', params: { name: 'arcmira_describe', arguments: {} } },
    { label: '/mcp arcmira_describe (with deploy)', surface: MCP_SURFACE, skills: true, deploy: 'dep_test_1', method: 'tools/call', params: { name: 'arcmira_describe', arguments: {} } },
    { label: '/mcp arcmira_describe topic', surface: MCP_SURFACE, skills: true, deploy: 'dep_test_1', method: 'tools/call', params: { name: 'arcmira_describe', arguments: { topic: 'search' } } },
  ];

  for (const c of modernCases) {
    it(`modern 2026-07-28 parity: ${c.label}`, async () => {
      const req = modernRequest(c.surface.path, c.method, c.params ?? {});
      const fast = await runFast(req.make(), req.payload, c.surface, c.skills, c.deploy);
      const sdk = await runSdk(req.make(), c.surface, c.skills, c.deploy);
      assert.ok(fast !== null, `expected fast path to handle ${c.label}`);
      assert.equal(fast.status, sdk.status);
      assert.deepEqual(fast.body, sdk.body);
    });
  }

  const legacyCases: Array<{ label: string; surface: Surface; skills: boolean; deploy: string | null; payload: Record<string, unknown> }> = [
    {
      label: '/mcp initialize',
      surface: MCP_SURFACE,
      skills: true,
      deploy: null,
      payload: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '1' } } },
    },
    {
      label: '/mcp/apps initialize',
      surface: APPS_SURFACE,
      skills: false,
      deploy: null,
      payload: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'c', version: '1' } } },
    },
    { label: '/mcp tools/list', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} } },
    { label: '/mcp/apps tools/list', surface: APPS_SURFACE, skills: false, deploy: null, payload: { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} } },
    { label: '/mcp prompts/list', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 3, method: 'prompts/list', params: {} } },
    { label: '/mcp prompts/get', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'weekly-brand-watch', arguments: { brand: 'Linear' } } } },
    { label: '/mcp skills/list', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 5, method: 'skills/list', params: {} } },
    { label: '/mcp skills/get', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 6, method: 'skills/get', params: { uri: 'skill://youtube-clipper/SKILL.md' } } },
    { label: '/mcp resources/list', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 7, method: 'resources/list', params: {} } },
    { label: '/mcp resources/read', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri: 'skill://youtube-clipper/SKILL.md' } } },
    { label: '/mcp ping', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 9, method: 'ping', params: {} } },
    { label: '/mcp arcmira_describe (no deploy)', surface: MCP_SURFACE, skills: true, deploy: null, payload: { jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'arcmira_describe', arguments: {} } } },
    { label: '/mcp arcmira_describe (with deploy)', surface: MCP_SURFACE, skills: true, deploy: 'dep_test_2', payload: { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'arcmira_describe', arguments: {} } } },
  ];

  for (const c of legacyCases) {
    it(`legacy 2025 parity: ${c.label}`, async () => {
      const req = legacyRequest(c.surface.path, c.payload);
      const fast = await runFast(req.make(), req.payload, c.surface, c.skills, c.deploy);
      const sdk = await runSdk(req.make(), c.surface, c.skills, c.deploy);
      assert.ok(fast !== null, `expected fast path to handle ${c.label}`);
      assert.equal(fast.status, sdk.status);
      assert.deepEqual(fast.body, sdk.body);
    });
  }

  it('modern and legacy notifications return 202', async () => {
    const mod = modernRequest('/mcp', 'notifications/initialized', {}, null);
    const modFast = await runFast(mod.make(), mod.payload, MCP_SURFACE, true, null);
    assert.equal(modFast?.status, 202);

    const leg = legacyRequest('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' });
    const legFast = await runFast(leg.make(), leg.payload, MCP_SURFACE, true, null);
    assert.equal(legFast?.status, 202);
  });

  it('tools/call fast path matches SDK on optional-query search, legacy quality alias, and explicit client header', async () => {
    const channelId = 'UCaaaaaaaaaaaaaaaaaaaaaa';
    const stubFetch = (url: URL) => {
      if (url.pathname === '/v1/search') {
        assert.equal(url.searchParams.get('q'), null);
        assert.equal(url.searchParams.get('channel_ids'), channelId);
        return Response.json({
          chunks: [
            {
              text: 'Host: hello',
              video_id: 'dQw4w9WgXcQ',
              watch_url: 'https://arcmira.com/watch?v=dQw4w9WgXcQ&t=12',
              source: 'arcmira_premium',
              start_seconds: 12,
            },
          ],
        });
      }
      if (url.pathname === '/v1/transcripts/dQw4w9WgXcQ') {
        assert.equal(url.searchParams.get('quality'), 'arcmira');
        return Response.json({
          state: 'ready',
          video: { id: 'dQw4w9WgXcQ', title: 'Test', watch_url: 'https://arcmira.com/watch?v=dQw4w9WgXcQ' },
          source: 'arcmira_premium',
          lines: [{ start: 1.2, text: 'hello' }],
        });
      }
      throw new Error(`unexpected ${url.pathname}`);
    };
    const cases = [
      modernRequest('/mcp', 'tools/call', { name: 'arcmira_youtube_search', arguments: { channel: [channelId] } }, 21, {
        'x-arcmira-client': 'explicit-host/2.0',
      }),
      legacyRequest('/mcp', {
        jsonrpc: '2.0',
        id: 22,
        method: 'tools/call',
        params: { name: 'arcmira_youtube_transcript', arguments: { video: 'dQw4w9WgXcQ', quality: 'premium' } },
      }),
    ];
    await withFetch(stubFetch, async () => {
      for (const c of cases) {
        const fast = await runFast(c.make(), c.payload, MCP_SURFACE, true, null);
        const sdk = await runSdk(c.make(), MCP_SURFACE, true, null);
        assert.ok(fast !== null);
        assert.equal(fast.status, sdk.status);
        assert.deepEqual(fast.body, sdk.body);
      }
    });
  });

  it('defers invalid envelopes, mismatched headers, bad args, and unknown items to the SDK fallback', async () => {
    const fallbackCases: Array<{ label: string; req: { payload: unknown; make: () => Request } }> = [
      {
        label: 'modern missing clientCapabilities',
        req: {
          payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { [PROTOCOL_VERSION_META_KEY]: '2026-07-28' } } },
          make: () =>
            new Request('https://mcp.arcmira.com/mcp', {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { [PROTOCOL_VERSION_META_KEY]: '2026-07-28' } } }),
            }),
        },
      },
      {
        label: 'modern ping (removed in 2026-07-28)',
        req: modernRequest('/mcp', 'ping', {}),
      },
      {
        label: 'modern wrong Mcp-Method header',
        req: modernRequest('/mcp', 'tools/list', {}, 1, { 'mcp-method': 'prompts/list' }),
      },
      {
        label: 'modern wrong Mcp-Name header',
        req: modernRequest('/mcp', 'tools/call', { name: 'arcmira_describe', arguments: {} }, 1, { 'mcp-name': 'other' }),
      },
      {
        label: 'modern notification with wrong Mcp-Method header',
        req: modernRequest('/mcp', 'notifications/initialized', {}, null, { 'mcp-method': 'tools/list' }),
      },
      {
        label: 'legacy with modern protocol header',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, { 'mcp-protocol-version': '2026-07-28' }),
      },
      {
        label: 'tools/call with null arguments',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'arcmira_describe', arguments: null } }),
      },
      {
        label: 'tools/call with unknown tool',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'no_such_tool', arguments: {} } }),
      },
      {
        label: 'resources/read with unknown URI',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'skill://missing/SKILL.md' } }),
      },
      {
        label: 'empty batch',
        req: legacyRequest('/mcp', []),
      },
      {
        label: 'legacy batch containing initialize',
        req: legacyRequest('/mcp', [
          { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'c', version: '1' } } },
          { jsonrpc: '2.0', id: 2, method: 'ping', params: {} },
        ]),
      },
      {
        label: 'GET method not allowed',
        req: { payload: undefined, make: () => new Request('https://mcp.arcmira.com/mcp', { method: 'GET' }) },
      },
      {
        label: 'DELETE method not allowed',
        req: { payload: undefined, make: () => new Request('https://mcp.arcmira.com/mcp', { method: 'DELETE' }) },
      },
      {
        label: '415 non-JSON content-type',
        req: {
          payload: {},
          make: () =>
            new Request('https://mcp.arcmira.com/mcp', {
              method: 'POST',
              headers: { 'content-type': 'text/plain', accept: 'application/json, text/event-stream' },
              body: '{}',
            }),
        },
      },
      {
        label: '400 invalid JSON parse error',
        req: {
          payload: undefined,
          make: () =>
            new Request('https://mcp.arcmira.com/mcp', {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
              body: '{invalid',
            }),
        },
      },
      {
        label: '406 legacy missing accept',
        req: {
          payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
          make: () =>
            new Request('https://mcp.arcmira.com/mcp', {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'text/plain' },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
            }),
        },
      },
      {
        label: 'tools/call invalid argument type',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'arcmira_describe', arguments: { topic: 123 } } }),
      },
      {
        label: 'skills/get unknown URI',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'skills/get', params: { uri: 'skill://missing/SKILL.md' } }),
      },
      {
        label: 'prompts/get unknown name',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'prompts/get', params: { name: 'no_such_prompt' } }),
      },
      {
        label: 'modern unknown tool',
        req: modernRequest('/mcp', 'tools/call', { name: 'no_such_tool', arguments: {} }),
      },
      {
        label: 'modern unknown method',
        req: modernRequest('/mcp', 'bogus/method', {}),
      },
      {
        label: 'legacy unknown method',
        req: legacyRequest('/mcp', { jsonrpc: '2.0', id: 1, method: 'bogus/method', params: {} }),
      },
    ];

    for (const c of fallbackCases) {
      const fast = await runFast(c.req.make(), c.req.payload, MCP_SURFACE, true, null);
      assert.equal(fast, null, `expected fast path to return null for: ${c.label}`);
      // Verify the Worker end-to-end answers with the same HTTP status and JSON-RPC error code as the SDK.
      const sdk = await runSdk(c.req.make(), MCP_SURFACE, true, null);
      const authReq = c.req.make();
      authReq.headers.set('authorization', 'Bearer arc_sk_fixture');
      const live = await withFetch(
        () => Response.json({ id: 'caller' }),
        async () => {
          const res = await worker.fetch(authReq, {}, EMPTY_CTX);
          return { status: res.status, body: parseWire(await res.text()) };
        },
      );
      assert.equal(live.status, sdk.status, `status mismatch for ${c.label}`);
      assert.deepEqual(live.body, sdk.body, `body mismatch for ${c.label}`);
    }
  });

  it('mcp-protocol.ts constants stay in lockstep with @modelcontextprotocol/server', () => {
    assert.deepEqual([...mcpProtocol.SUPPORTED_PROTOCOL_VERSIONS], [...SUPPORTED_PROTOCOL_VERSIONS]);
    assert.equal(mcpProtocol.PROTOCOL_VERSION_META_KEY, PROTOCOL_VERSION_META_KEY);
    assert.equal(mcpProtocol.CLIENT_CAPABILITIES_META_KEY, CLIENT_CAPABILITIES_META_KEY);
    assert.equal(mcpProtocol.CLIENT_INFO_META_KEY, CLIENT_INFO_META_KEY);
    assert.equal(mcpProtocol.LOG_LEVEL_META_KEY, LOG_LEVEL_META_KEY);
    assert.equal(mcpProtocol.SERVER_INFO_META_KEY, SERVER_INFO_META_KEY);
    assert.deepEqual([...mcpProtocol.LOCALHOST_HOSTNAMES], localhostAllowedHostnames());
  });
});

describe('parallel upstream fetches keep ordering and write safety', () => {
  it('arcmira_youtube_search resolves channel, about, and by names concurrently while keeping input order', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const reply = await callTool(
      'arcmira_youtube_search',
      { query: 'pricing', channel: ['Show A', 'Show B'], about: ['Brand X'], by: ['Guest Y'] },
      withoutRecords(async (url) => {
        if (url.pathname === '/v1/me') return Response.json({ account: { id: 'acc_1' } });
        if (url.pathname === '/v1/entities/resolve') {
          inFlight += 1;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          const q = url.searchParams.get('q')!;
          // Reverse delays to prove ordering does not depend on completion timing.
          await delay(q === 'Show A' ? 30 : q === 'Show B' ? 5 : 15);
          inFlight -= 1;
          if (q === 'Show A') return Response.json({ best: { id: 'ent_1', name: 'Show A', youtube_channel_id: 'UCaaaaaaaaaaaaaaaaaaaaaa' } });
          if (q === 'Show B') return Response.json({ best: { id: 'ent_2', name: 'Show B', youtube_channel_id: 'UCbbbbbbbbbbbbbbbbbbbbbb' } });
          if (q === 'Brand X') return Response.json({ best: { id: 'ent_3', name: 'Brand X' } });
          return Response.json({ best: { id: 'ent_4', name: 'Guest Y' } });
        }
        if (url.pathname === '/v1/search') {
          assert.equal(url.searchParams.get('channel_ids'), 'UCaaaaaaaaaaaaaaaaaaaaaa,UCbbbbbbbbbbbbbbbbbbbbbb');
          assert.equal(url.searchParams.get('about'), 'ent_3');
          assert.equal(url.searchParams.get('by'), 'ent_4');
          return Response.json({ chunks: [] });
        }
        throw new Error(`unexpected ${url.pathname}`);
      }),
    );
    assert.ok(maxInFlight >= 4, `expected 4 concurrent entity resolves, got ${maxInFlight}`);
    const data = JSON.parse(reply.result.content[0]!.text) as { resolved: Array<{ filter: string; name: string }> };
    assert.deepEqual(
      data.resolved.map((r) => `${r.filter}:${r.name}`),
      ['channel:Show A', 'channel:Show B', 'about:Brand X', 'by:Guest Y'],
    );
  });

  it('arcmira_list_monitors runs monitors, trackers, and slack reads concurrently', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const reply = await callTool(
      'arcmira_list_monitors',
      { monitor_id: 'mon_1', include_slack: true },
      withoutRecords(async (url) => {
        if (url.pathname === '/v1/me') return Response.json({ account: { id: 'acc_1' } });
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 20));
        inFlight -= 1;
        if (url.pathname === '/v1/monitors') return Response.json({ monitors: [{ id: 'mon_1', name: 'Test', paused: false, notify_frequency: 'daily', tracker_count: 1 }] });
        if (url.pathname === '/v1/monitors/mon_1/trackers') return Response.json({ trackers: [{ id: 'trk_1', entity_name: 'Ramp', entity_type: 'organization', paused: false }] });
        if (url.pathname === '/v1/integrations/slack') return Response.json({ integrations: [] });
        throw new Error(`unexpected ${url.pathname}`);
      }),
      {},
      '/mcp/apps',
    );
    assert.equal(maxInFlight, 3, `expected 3 concurrent reads, got ${maxInFlight}`);
    assert.ok(!reply.result.isError);
  });

  it('arcmira_update_monitor resolves reads concurrently then runs PATCH before POST /trackers sequentially', async () => {
    const events: string[] = [];
    let readInFlight = 0;
    let maxReadInFlight = 0;
    const reply = await callTool(
      'arcmira_update_monitor',
      { monitor_id: 'mon_1', name: 'Renamed', notify_slack: true, add_entities: ['Linear'] },
      withoutRecords(async (url, init) => {
        if (url.pathname === '/v1/me') return Response.json({ account: { id: 'acc_1' } });
        const method = init?.method ?? 'GET';
        const label = `${method} ${url.pathname}`;
        if (method === 'GET') {
          readInFlight += 1;
          if (readInFlight > maxReadInFlight) maxReadInFlight = readInFlight;
          await new Promise((r) => setTimeout(r, 20));
          readInFlight -= 1;
          if (url.pathname === '/v1/entities/resolve') return Response.json({ best: { id: 'ent_9', name: 'Linear' } });
          if (url.pathname === '/v1/integrations/slack') {
            return Response.json({ integrations: [{ id: 'si_1', team_name: 'HQ', default_channel_id: 'C1', channels: [{ id: 'C1', name: 'alerts' }] }] });
          }
          throw new Error(`unexpected ${label}`);
        }
        events.push(`start:${label}`);
        await new Promise((r) => setTimeout(r, 15));
        events.push(`end:${label}`);
        if (url.pathname === '/v1/monitors/mon_1') return Response.json({ monitor: { id: 'mon_1', name: 'Renamed', paused: false, notify_frequency: 'daily' } });
        if (url.pathname === '/v1/monitors/mon_1/entities') return Response.json({ monitor_id: 'mon_1', results: [{ entity_id: 'ent_9', tracker_id: 'trk_9', created: true, attached: true }] });
        throw new Error(`unexpected ${label}`);
      }),
      {},
      '/mcp/apps',
    );
    assert.ok(!reply.result.isError);
    assert.equal(maxReadInFlight, 2, `expected 2 concurrent pre-write reads, got ${maxReadInFlight}`);
    assert.deepEqual(events, [
      'start:PATCH /v1/monitors/mon_1',
      'end:PATCH /v1/monitors/mon_1',
      'start:POST /v1/monitors/mon_1/entities',
      'end:POST /v1/monitors/mon_1/entities',
    ]);
  });

  it('arcmira_channel_episodes runs episodes and coverage reads concurrently', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const channelId = 'UCaaaaaaaaaaaaaaaaaaaaaa';
    const reply = await callTool(
      'arcmira_channel_episodes',
      { channel: channelId, include_coverage: true, limit: 1 },
      withoutRecords(async (url) => {
        if (url.pathname === '/v1/me') return Response.json({ account: { id: 'acc_1' } });
        inFlight += 1;
        if (inFlight > maxInFlight) maxInFlight = inFlight;
        await new Promise((r) => setTimeout(r, 20));
        inFlight -= 1;
        if (url.pathname.endsWith('/coverage')) {
          return Response.json({ channel: { youtube_channel_id: channelId, searchable_videos: 10, indexed_through: '2026-12-09' } });
        }
        return Response.json({ channel: { id: 'ent_1', youtube_channel_id: channelId, name: 'Test' }, episodes: [], indexed_through: '2026-12-09', index_age_days: 0 });
      }),
      {},
      '/mcp/apps',
    );
    assert.ok(!reply.result.isError);
    assert.equal(maxInFlight, 2, `expected 2 concurrent reads, got ${maxInFlight}`);
  });
});

describe('hot-path helper invariants', () => {
  it('src/ids.ts matches the sandbox client patterns and videoIdOf on valid and invalid inputs', () => {
    assert.equal(ENTITY_ID.source, SANDBOX_ENTITY_ID.source);
    assert.equal(CHANNEL_ID.source, SANDBOX_CHANNEL_ID.source);
    assert.equal(DATE_BOUND.source, SANDBOX_DATE_BOUND.source);
    const samples = [
      'dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
      'https://youtu.be/dQw4w9WgXcQ?si=abc',
      'https://youtube.com/shorts/dQw4w9WgXcQ',
      'https://m.youtube.com/live/dQw4w9WgXcQ',
      'https://youtube-nocookie.com/embed/dQw4w9WgXcQ',
      'https://example.com/watch?v=dQw4w9WgXcQ',
      'short',
      '',
    ];
    for (const s of samples) {
      let sandboxOut: string | null;
      try {
        sandboxOut = videoIdOf(s);
      } catch {
        sandboxOut = null;
      }
      assert.equal(parseVideoId(s), sandboxOut, `mismatch for ${JSON.stringify(s)}`);
    }
  });

  it('renderExecution caps strings without exceeding byte budget or splitting surrogate pairs', () => {
    const cases = [
      'a'.repeat(5_000),
      'quote " and \\ slash \n newline \t tab \x01 ctrl '.repeat(400),
      '😀🔥🚀'.repeat(2_000),
      `prefix\uD83D${'x'.repeat(4_000)}`, // lone high surrogate
    ];
    for (const text of cases) {
      const out = { truncated: false };
      const rendered = renderExecution(
        {
          ok: true,
          value: { text },
          lines: [],
          logs_truncated: false,
          outcome_uncertain: false,
          calls: 1,
          rate_limit: null,
          api_build: null,
        },
        { logsKey: 'lines', out },
      );
      const parsed = JSON.parse(rendered) as { value: { text: string }; truncated?: boolean; lines: unknown[] };
      assert.equal(out.truncated, true);
      assert.equal(parsed.truncated, true);
      assert.ok(Array.isArray(parsed.lines));
      // Verify the truncated string is valid UTF-16 (no newly introduced lone high surrogate at cut point).
      const beforeEllipsis = parsed.value.text.replace(/\.\.\.$/, '');
      const lastCode = beforeEllipsis.charCodeAt(beforeEllipsis.length - 1);
      assert.ok(!(lastCode >= 0xd800 && lastCode <= 0xdbff), 'must not leave a split high surrogate at the cut boundary');
    }
  });

  it('checkCredential bounds its cache size across >2,000 unique keys', async () => {
    let authCalls = 0;
    await withFetch(
      async (url) => {
        if (url.pathname === '/v1/me') {
          authCalls += 1;
          return Response.json({ account: { id: `acc_${authCalls}` } });
        }
        throw new Error(`unexpected ${url.pathname}`);
      },
      async () => {
        // Fill past MAX_CACHED_KEYS (2,000) so the first key is evicted.
        const firstKey = 'arc_sk_evict_first_0';
        const first = await checkCredential(firstKey, { ARCMIRA_API_BASE: 'https://api.arcmira.com' });
        assert.equal(first.failure, null);
        assert.equal(authCalls, 1);
        // Immediate repeat hits cache.
        const repeat = await checkCredential(firstKey, { ARCMIRA_API_BASE: 'https://api.arcmira.com' });
        assert.deepEqual(repeat.owner, first.owner);
        assert.equal(authCalls, 1);
        for (let i = 1; i <= 2_050; i++) {
          const res = await checkCredential(`arc_sk_evict_${i}`, { ARCMIRA_API_BASE: 'https://api.arcmira.com' });
          assert.equal(res.failure, null);
        }
        const beforeRecheck = authCalls;
        await checkCredential(firstKey, { ARCMIRA_API_BASE: 'https://api.arcmira.com' });
        assert.equal(authCalls, beforeRecheck + 1, 'oldest key must have been evicted once cache exceeded bound');
      },
    );
  });
});

describe('browser preflight at the Worker boundary', () => {
  const headers = {
    origin: 'http://localhost:3000',
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'authorization,content-type',
  };

  for (const path of [MCP_PATH, APPS_PATH]) {
    it(`${path} allows preflight without credentials and still challenges the POST with CORS headers`, async () => {
      const url = `https://mcp.arcmira.com${path}`;
      const preflight = await worker.fetch(new Request(url, { method: 'OPTIONS', headers }), {}, EMPTY_CTX);
      assert.equal(preflight.status, 200);
      assert.equal(await preflight.text(), '');
      assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
      assert.equal(preflight.headers.get('vary'), 'Origin');
      assert.match(preflight.headers.get('access-control-allow-methods')!, /\bPOST\b/);
      const allowed = preflight.headers.get('access-control-allow-headers')!.toLowerCase().split(/,\s*/);
      assert.ok(allowed.includes('authorization') && allowed.includes('content-type'));
      const post = await worker.fetch(legacyRequest(path, {}, { origin: headers.origin }).make(), {}, EMPTY_CTX);
      assert.equal(post.status, 401);
      assert.ok(post.headers.has('www-authenticate'));
      assert.equal(post.headers.get('access-control-allow-origin'), '*');
      assert.equal(post.headers.get('access-control-expose-headers'), 'WWW-Authenticate');
    });
  }

  it('rejects a foreign origin or mismatched local host before accepting preflight', async () => {
    for (const override of [{ origin: 'https://foreign.example', host: 'localhost' }, { host: 'foreign.example' }]) {
      const request = new Request('http://localhost/mcp', { method: 'OPTIONS', headers: { ...headers, ...override } });
      const res = await worker.fetch(request, {}, EMPTY_CTX);
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('vary'), 'Origin');
    }
  });

  it('serves CORS headers and OPTIONS preflight on OAuth and server-card discovery routes without calling upstream', async () => {
    let upstreamCalls = 0;
    await withFetch(
      () => {
        upstreamCalls += 1;
        return Response.json({ issuer: 'https://api.arcmira.com' });
      },
      async () => {
        for (const path of [
          '/.well-known/oauth-protected-resource',
          '/.well-known/oauth-protected-resource/mcp',
          '/.well-known/oauth-protected-resource/mcp/apps',
          '/.well-known/oauth-authorization-server',
          '/.well-known/mcp/server-card.json',
          '/.well-known/mcp-server-card',
        ]) {
          const preflight = await worker.fetch(
            new Request(`https://mcp.arcmira.com${path}`, {
              method: 'OPTIONS',
              headers: {
                origin: 'http://localhost:3000',
                'access-control-request-method': 'GET',
                'access-control-request-headers': 'mcp-protocol-version',
              },
            }),
            {},
            EMPTY_CTX,
          );
          assert.equal(preflight.status, 204, `OPTIONS ${path}`);
          assert.equal(preflight.headers.get('access-control-allow-origin'), '*', `OPTIONS ACAO ${path}`);
          assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /MCP-Protocol-Version/i, `OPTIONS ACAH ${path}`);
        }
        assert.equal(upstreamCalls, 0, 'discovery preflight never proxies upstream');

        for (const path of [
          '/.well-known/oauth-protected-resource',
          '/.well-known/oauth-protected-resource/mcp',
          '/.well-known/oauth-protected-resource/mcp/apps',
          '/.well-known/oauth-authorization-server',
        ]) {
          const res = await worker.fetch(new Request(`https://mcp.arcmira.com${path}`), {}, EMPTY_CTX);
          assert.equal(res.status, 200, `GET ${path}`);
          assert.equal(res.headers.get('access-control-allow-origin'), '*', `GET ACAO ${path}`);
        }
      },
    );
  });

  it('includes Access-Control-Allow-Origin on pre-handler 413, 429 and 503 responses', async () => {
    const oversized = await withFetch(
      () => Response.json({ id: 'caller' }),
      () =>
        worker.fetch(
          new Request('https://mcp.arcmira.com/mcp', {
            method: 'POST',
            headers: { authorization: 'Bearer arc_sk_cors_413', 'content-length': String(2 * 1024 * 1024) },
          }),
          {},
          EMPTY_CTX,
        ),
    );
    assert.equal(oversized.status, 413);
    assert.equal(oversized.headers.get('access-control-allow-origin'), '*');

    const limited = await withFetch(
      () => new Response(null, { status: 429, headers: { 'retry-after': '12' } }),
      () =>
        worker.fetch(
          new Request('https://mcp.arcmira.com/mcp', {
            method: 'POST',
            headers: { authorization: 'Bearer arc_sk_cors_429', 'content-type': 'application/json' },
            body: '{}',
          }),
          {},
          EMPTY_CTX,
        ),
    );
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('access-control-allow-origin'), '*');
    assert.equal(limited.headers.get('access-control-expose-headers'), 'Retry-After');
  });
});

it('retired calls require a valid JSON-RPC version and request id, while id 0 and batches stay valid', async () => {
  const params = { name: 'describe', arguments: {} };
  await withFetch(() => Response.json({ id: 'account' }), async () => {
    for (const envelope of [{ jsonrpc: '1.0', id: 1 }, { jsonrpc: '2.0' }, { jsonrpc: '2.0', id: null }, { jsonrpc: 2, id: 1 }]) {
      const request = legacyRequest(MCP_PATH, { ...envelope, method: 'tools/call', params }, { authorization: 'Bearer arc_sk_protocol' });
      const response = await worker.fetch(request.make(), {}, EMPTY_CTX);
      assert.equal(response.status, 400);
      const rpc = await response.json() as { error: { code: number }; result?: unknown };
      assert.equal(rpc.error.code, -32600);
      assert.equal(rpc.result, undefined);
    }
    const zero = legacyRequest(MCP_PATH, { jsonrpc: '2.0', id: 0, method: 'tools/call', params }, { authorization: 'Bearer arc_sk_protocol' });
    const zeroRes = await worker.fetch(zero.make(), {}, EMPTY_CTX);
    assert.equal(zeroRes.status, 200);
    const zeroRpc = (await zeroRes.json()) as { id: number; result: { structuredContent: { error: { code: string } } } };
    assert.equal(zeroRpc.id, 0);
    assert.equal(zeroRpc.result.structuredContent.error.code, 'tool_retired');
  });
});

it('matches the SDK on 2026-07-28 batch rejection and malformed legacy initialize params', async () => {
  const batchReq = () =>
    new Request('https://mcp.arcmira.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': '2026-07-28',
      },
      body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: MODERN_META } }]),
    });
  const sdkBatch = await runSdk(batchReq(), MCP_SURFACE, true, null);
  const authBatch = batchReq();
  authBatch.headers.set('authorization', 'Bearer arc_sk_batch_2026');
  const liveBatch = await withFetch(
    () => Response.json({ id: 'caller' }),
    async () => {
      const res = await worker.fetch(authBatch, {}, EMPTY_CTX);
      return { status: res.status, body: parseWire(await res.text()) };
    },
  );
  assert.equal(liveBatch.status, sdkBatch.status);
  assert.deepEqual(liveBatch.body, sdkBatch.body);

  for (const badInit of [
    { protocolVersion: '2025-11-25', capabilities: [], clientInfo: { name: 'c', version: '1' } },
    { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: {} },
  ]) {
    const initReq = legacyRequest(MCP_PATH, { jsonrpc: '2.0', id: 1, method: 'initialize', params: badInit }, { authorization: 'Bearer arc_sk_bad_init' });
    const res = await withFetch(() => Response.json({ id: 'caller' }), () => worker.fetch(initReq.make(), {}, EMPTY_CTX));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { error?: { code: number }; result?: unknown };
    assert.equal(body.error?.code, -32602);
    assert.equal(body.result, undefined);
  }
});
