import { assert, choice, reply, test } from '@anomaly/tear/mbt';
import { post, response, sessionPath, system } from './edge.ts';
export { edge } from './edge.ts';

const lifetimes = { key: 300_000, shortSession: 1_400, longSession: 600_000 };
type Kind = keyof typeof lifetimes;
type Action = { worker: Kind | 'ping' | number } | { api: string };

export default test({
  ...system,
  id: 'cache',
  maxSteps: 9,
  cover: { key: 1, shortSession: 1, longSession: 1 },
  state: () => ({ kind: '' as Kind | '', key: '', elapsed: 0, checks: 0, replies: 0 }),
  choices({ state: s, calls }) {
    if (!s.kind) return (Object.keys(lifetimes) as Kind[]).map(start => choice({ worker: start }));
    if (calls.length) return calls.map(call => choice({ api: call.id }));
    const ttl = Math.min(300_000, lifetimes[s.kind]);
    if (s.replies === 1 && s.elapsed === 0) return [choice({ worker: ttl - 1 })];
    if (s.replies === 2 && s.elapsed < ttl) return [choice({ worker: 1 })];
    return s.replies === 4 ? [] : [choice({ worker: 'ping' })];
  },
  act(w, action: Action) {
    const s = w.state;
    if ('worker' in action && typeof action.worker === 'string' && action.worker !== 'ping') {
      s.kind = action.worker;
      s.key = `${s.kind === 'key' ? 'arc_sk' : 'session'}_cache_${w.seed}`;
    } else if ('worker' in action && typeof action.worker === 'number') {
      s.elapsed += action.worker;
      w.env.advance(action.worker);
      return;
    } else if ('api' in action) {
      const call = w.calls[0];
      assert(s.kind && call.headers.authorization === `Bearer ${s.key}`, 'credential');
      assert(call.method === 'GET' && call.path === (s.kind === 'key' ? '/v1/me' : sessionPath), 'route-by-key');
      assert(s.replies !== 1, 'warm-hit');
      s.checks++;
      const expires = Number(w.nowNs / 1_000_000n) + lifetimes[s.kind];
      w.services.api.reply(action.api, s.replies === 2
        ? reply.json(401, { error: { reason: 'revoked' } })
        : reply.json(200, { id: 'test', accessTokenExpiresAt: expires }));
      return;
    }
    w.hosts.worker.send(post(s.key, { jsonrpc: '2.0', method: 'ping', id: s.replies + 1 }));
  },
  reply({ state: s }, sent, value) {
    s.replies++;
    assert(s.checks === [1, 1, 2, 3][s.replies - 1], 'cold-warm-expired-retry', JSON.stringify(s));
    if (s.replies === 3) {
      const rpc = response(value, 401) as { error: { data: { reason: string } } };
      assert(rpc.error.data.reason === (s.kind === 'key' ? 'revoked' : 'invalid'), 'challenge-reason');
    } else {
      const rpc = response(value, 200) as { id: number };
      assert(rpc.id === s.replies, 'ping-id');
    }
  },
  check(w) {
    if (w.state.replies === 4) w.collect(w.state.kind);
  },
});
