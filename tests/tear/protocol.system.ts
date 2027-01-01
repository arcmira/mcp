import { assert, choice, reply, test } from '@anomaly/tear/mbt';
import { post, response, system } from './edge.ts';
export { edge } from './edge.ts';

const preflight = {
  method: 'OPTIONS',
  path: '/mcp',
  headers: {
    origin: 'http://localhost:3000',
    'access-control-request-method': 'POST',
    'access-control-request-headers': 'authorization,content-type',
  },
};

export default test({
  ...system,
  id: 'protocol',
  maxSteps: 2,
  cover: { preflight: 1, invalid: 1, retired: 1 },
  state: () => ({ scenario: '' }),
  choices(w) {
    if (w.step === 1) return ['preflight', 'invalid', 'retired'].map(scenario => choice({ worker: scenario }));
    return w.calls.map(call => choice({ api: call.id }));
  },
  act(w, action: { worker: string } | { api: string }) {
    if ('api' in action) {
      assert(w.state.scenario !== 'preflight' && w.calls[0].path === '/v1/me', 'only-key-checks');
      w.services.api.reply(action.api, reply.json(200, { id: 'account' }));
      return;
    }
    w.state.scenario = action.worker;
    const jsonrpc = action.worker === 'invalid' ? '1.0' : '2.0';
    const request = post(`arc_sk_protocol_${w.seed}`, { jsonrpc, id: 1, method: 'tools/call', params: { name: 'describe', arguments: {} } });
    w.hosts.worker.send(action.worker === 'preflight' ? preflight : request);
  },
  reply(w, sent, value) {
    if (w.state.scenario === 'preflight') {
      assert(response(value, 200, 'allowed-preflight') === '', 'empty-preflight');
    } else if (w.state.scenario === 'invalid') {
      const rpc = response(value, 400, 'reject-invalid-version') as { error: { code: number }; result?: unknown };
      assert(rpc.error.code === -32600 && !rpc.result, 'invalid-request');
    } else {
      const rpc = response(value, 200) as { id: number; result: { structuredContent: { error: { code: string } } } };
      assert(rpc.id === 1 && rpc.result.structuredContent.error.code === 'tool_retired', 'migration-hint');
    }
  },
  check(w) {
    if (w.step && !w.calls.length) w.collect(w.state.scenario);
  },
});
