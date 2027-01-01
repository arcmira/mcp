import { assert, choice, reply, test } from '@anomaly/tear/mbt';
import { post, response, system, telemetryPath } from './edge.ts';
export { edge } from './edge.ts';

const metadataPath = '/.well-known/oauth-authorization-server';
const rpc = (method: string, params = {}) => ({ jsonrpc: '2.0', id: 3, method, params });
const key = (seed: bigint) => `arc_sk_transport_${seed}`;

function requests(token: string) {
  const headers = { authorization: `Bearer ${token}` };
  return {
    initialize: post(token, rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'client', version: '1' } })),
    initialized: post(token, { jsonrpc: '2.0', method: 'notifications/initialized' }),
    tools: post(token, rpc('tools/list'), { 'mcp-session-id': 'unknown' }),
    appsTools: { ...post(token, rpc('tools/list')), path: '/mcp/apps' },
    execute: post(token, rpc('tools/call', { name: 'arcmira_execute_read', arguments: { code: 'return 1;' } })),
    truncated: post(token, '{'),
    invalid: post(token, { ...rpc('ping'), jsonrpc: '1.0' }),
    get: { path: '/mcp', headers: { ...headers, accept: 'text/event-stream' } },
    remove: { path: '/mcp', method: 'DELETE', headers },
    noauth: { path: '/mcp', method: 'POST', body: rpc('ping') },
    health: { path: '/health' },
    discovery: { path: '/.well-known/oauth-protected-resource/mcp' },
    appsDiscovery: { path: '/.well-known/oauth-protected-resource/mcp/apps' },
    metadata: { path: metadataPath },
    obsolete: { path: '/sse' },
  };
}

type Scenario = keyof ReturnType<typeof requests>;
const scenarios = Object.keys(requests('')) as Scenario[];
const statuses: Partial<Record<Scenario, number>> = {
  initialized: 202, truncated: 400, invalid: 400, get: 405, remove: 405, noauth: 401, obsolete: 404,
};

export default test({
  ...system,
  id: 'transport',
  maxSteps: 3,
  cover: Object.fromEntries(scenarios.map(name => [name, 1])),
  state: () => ({ name: null as Scenario | null, done: false }),
  choices({ state, calls }) {
    if (!state.name) return scenarios.map(worker => choice({ worker }));
    return calls.map(call => choice({ api: call.id }));
  },
  act(w, action: { worker: Scenario } | { api: string }) {
    if ('worker' in action) {
      w.state.name = action.worker;
      w.hosts.worker.send(requests(key(w.seed))[action.worker]);
      return;
    }
    const call = w.calls[0];
    if (w.state.name === 'metadata') {
      assert(call.path === metadataPath && !call.headers.authorization, 'public-metadata');
      w.services.api.reply(call.id, reply.json(200, { issuer: 'test' }));
    } else {
      assert(call.path === '/v1/me' || (w.state.name === 'execute' && call.path === telemetryPath), 'expected-route', call.path);
      assert(call.headers.authorization === `Bearer ${key(w.seed)}`, 'bearer');
      if (call.path === telemetryPath) assert(call.headers['x-arcmira-read-only'] === '1', 'read-only-telemetry');
      w.services.api.reply(call.id, reply.json(200, { id: 'user' }));
    }
  },
  reply({ state }, sent, value) {
    const name = state.name!;
    const body = response(value, statuses[name] ?? 200, name);
    if (name === 'initialized') assert(body === '', 'empty-notification');
    if (name === 'truncated' || name === 'invalid') {
      const rpc = body as { error: { code: number } };
      assert(rpc.error.code === (name === 'truncated' ? -32700 : -32600), 'rpc-error');
    }
    if (name === 'noauth') assert((body as { error: { data: { reason: string } } }).error.data.reason === 'no_credential', 'missing');
    if (name === 'health') assert((body as { transport: string }).transport === 'streamable-http', 'landing');
    if (name === 'metadata') assert((body as { issuer: string }).issuer === 'test', 'metadata-proxy');
    if (name === 'discovery' || name === 'appsDiscovery') {
      const doc = body as { resource: string; authorization_servers: string[]; scopes_supported: string[] };
      const suffix = name === 'appsDiscovery' ? '/mcp/apps' : '/mcp';
      assert(doc.resource.endsWith(suffix) && new URL(doc.authorization_servers[0]).hostname === 'api.tear.test', 'discovery');
      assert(doc.scopes_supported.includes('offline_access'), 'discovery-scopes');
    }
    if (name === 'initialize' || name === 'tools' || name === 'appsTools' || name === 'execute') {
      const rpc = body as { id: number; result: Record<string, unknown> };
      assert(rpc.id === 3, 'rpc-id');
      if (name === 'initialize') assert((rpc.result.serverInfo as { name: string }).name === 'arcmira', 'server-name');
      if (name === 'tools') {
        const tools = rpc.result.tools as { name: string }[];
        assert(tools.some(tool => tool.name === 'arcmira_feedback') && !tools.some(tool => tool.name === 'describe'), 'current-tools');
      }
      if (name === 'appsTools') {
        const tools = rpc.result.tools as { name: string }[];
        assert(tools.length === 12 && tools.some(tool => tool.name === 'arcmira_entity_mentions') && !tools.some(tool => tool.name === 'arcmira_execute_read'), 'apps-tools');
      }
      if (name === 'execute') {
        const out = rpc.result.structuredContent as { error: { code: string } };
        assert(rpc.result.isError && out.error.code === 'sandbox_unavailable', 'missing-loader');
      }
    }
    state.done = true;
  },
  check(w) {
    if (w.state.done && !w.calls.length) w.collect(w.state.name!);
  },
});
