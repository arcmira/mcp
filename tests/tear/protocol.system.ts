import { assert, choice, reply, test } from '@anomaly/tear/mbt';
import { post, response, system } from './edge.ts';
export { edge } from './edge.ts';

const preflightHeaders = {
  origin: 'http://localhost:3000',
  'access-control-request-method': 'POST',
  'access-control-request-headers': 'authorization,content-type',
};

const scenarios = [
  'preflight',
  'appsPreflight',
  'badOriginPreflight',
  'discoveryPreflight',
  'invalid',
  'retiredNullId',
  'retiredZeroId',
  'retiredBadArgs',
  'retiredOnApps',
  'batch2026',
] as const;

type Scenario = (typeof scenarios)[number];
const noAuthScenarios = new Set<Scenario>(['preflight', 'appsPreflight', 'badOriginPreflight', 'discoveryPreflight']);

function requestFor(scenario: Scenario, token: string) {
  const retiredCall = (envelope: Record<string, unknown>, args: unknown = {}) => ({
    ...envelope,
    method: 'tools/call',
    params: { name: 'describe', arguments: args },
  });
  switch (scenario) {
    case 'preflight':
      return { method: 'OPTIONS', path: '/mcp', headers: preflightHeaders };
    case 'appsPreflight':
      return { method: 'OPTIONS', path: '/mcp/apps', headers: preflightHeaders };
    case 'badOriginPreflight':
      return { method: 'OPTIONS', path: '/mcp', headers: { ...preflightHeaders, origin: 'https://foreign.example' } };
    case 'discoveryPreflight':
      return {
        method: 'OPTIONS',
        path: '/.well-known/oauth-authorization-server',
        headers: {
          origin: 'http://localhost:3000',
          'access-control-request-method': 'GET',
          'access-control-request-headers': 'mcp-protocol-version',
        },
      };
    case 'invalid':
      return post(token, retiredCall({ jsonrpc: '1.0', id: 1 }));
    case 'retiredNullId':
      return post(token, retiredCall({ jsonrpc: '2.0', id: null }));
    case 'retiredZeroId':
      return post(token, retiredCall({ jsonrpc: '2.0', id: 0 }));
    case 'retiredBadArgs':
      return post(token, retiredCall({ jsonrpc: '2.0', id: 1 }, null));
    case 'retiredOnApps':
      return { ...post(token, retiredCall({ jsonrpc: '2.0', id: 1 })), path: '/mcp/apps' };
    case 'batch2026':
      return post(
        token,
        [{ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }],
        { 'mcp-protocol-version': '2026-07-28' },
      );
  }
}

export default test({
  ...system,
  id: 'protocol',
  maxSteps: 2,
  cover: Object.fromEntries(scenarios.map(name => [name, 1])),
  state: () => ({ scenario: '' as Scenario | '' }),
  choices(w) {
    if (w.step === 1) return scenarios.map(scenario => choice({ worker: scenario }));
    return w.calls.map(call => choice({ api: call.id }));
  },
  act(w, action: { worker: Scenario } | { api: string }) {
    if ('api' in action) {
      assert(!noAuthScenarios.has(w.state.scenario as Scenario) && w.calls[0].path === '/v1/me', 'only-key-checks', `${w.state.scenario}:${w.calls[0].path}`);
      w.services.api.reply(action.api, reply.json(200, { id: 'account' }));
      return;
    }
    w.state.scenario = action.worker;
    w.hosts.worker.send(requestFor(action.worker, `arc_sk_protocol_${w.seed}`));
  },
  reply(w, sent, value) {
    const scenario = w.state.scenario as Scenario;
    if (scenario === 'preflight' || scenario === 'appsPreflight') {
      assert(response(value, 200, 'allowed-preflight') === '', 'empty-preflight');
    } else if (scenario === 'badOriginPreflight') {
      const rpc = response(value, 403, 'reject-foreign-origin') as { error: { code: number } };
      assert(rpc.error.code === -32000, 'origin-error');
    } else if (scenario === 'discoveryPreflight') {
      assert(response(value, 204, 'discovery-preflight') === '', 'empty-discovery-preflight');
    } else if (scenario === 'invalid' || scenario === 'retiredNullId' || scenario === 'batch2026') {
      const rpc = response(value, 400, `reject-${scenario}`) as { error: { code: number }; result?: unknown };
      assert(rpc.error.code === -32600 && !rpc.result, 'invalid-request', JSON.stringify(rpc));
    } else if (scenario === 'retiredBadArgs' || scenario === 'retiredOnApps') {
      const rpc = response(value, 200, `params-${scenario}`) as { id: number; error?: { code: number }; result?: unknown };
      assert(rpc.id === 1 && rpc.error?.code === -32602 && !rpc.result, 'invalid-params-not-retired', JSON.stringify(rpc));
    } else {
      const rpc = response(value, 200, 'retired-zero-id') as { id: number; result: { structuredContent: { error: { code: string } } } };
      assert(rpc.id === 0 && rpc.result.structuredContent.error.code === 'tool_retired', 'migration-hint');
    }
  },
  check(w) {
    if (w.step && !w.calls.length) w.collect(w.state.scenario);
  },
});
