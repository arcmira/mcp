import { assert, choice, reply, test } from '@anomaly/tear/mbt';
import { post, response, sessionPath, system } from './edge.ts';
export { edge } from './edge.ts';

const lifetimes = { key: 300_000, shortSession: 1_400, longSession: 600_000 };
type TtlKind = keyof typeof lifetimes;
type RaceKind = 'keyRace' | 'sessionRace';
type Kind = TtlKind | RaceKind;
const kinds: Kind[] = ['key', 'shortSession', 'longSession', 'keyRace', 'sessionRace'];
const isRace = (kind: Kind | ''): kind is RaceKind => kind === 'keyRace' || kind === 'sessionRace';
const isAccountKey = (kind: Kind | '') => kind === 'key' || kind === 'keyRace';
type Action = { worker: Kind | 'ping' | number } | { api: string };

export default test({
  ...system,
  id: 'cache',
  maxSteps: 9,
  cover: {
    key: 1,
    shortSession: 1,
    longSession: 1,
    'keyRace-200-first': 1,
    'keyRace-401-first': 1,
    'sessionRace-200-first': 1,
    'sessionRace-401-first': 1,
  },
  state: () => ({
    kind: '' as Kind | '',
    key: '',
    elapsed: 0,
    checks: 0,
    replies: 0,
    okCall: '',
    firstOrder: '' as '' | '200-first' | '401-first',
  }),
  choices({ state: s, calls }) {
    if (!s.kind) return kinds.map(start => choice({ worker: start }));
    if (calls.length) return calls.map(call => choice({ api: call.id }));
    if (isRace(s.kind)) return s.replies === 2 ? [choice({ worker: 'ping' })] : [];
    const ttl = Math.min(300_000, lifetimes[s.kind]);
    if (s.replies === 1 && s.elapsed === 0) return [choice({ worker: ttl - 1 })];
    if (s.replies === 2 && s.elapsed < ttl) return [choice({ worker: 1 })];
    return s.replies === 4 ? [] : [choice({ worker: 'ping' })];
  },
  act(w, action: Action) {
    const s = w.state;
    if ('worker' in action && typeof action.worker === 'string' && action.worker !== 'ping') {
      s.kind = action.worker;
      s.key = `${isAccountKey(s.kind) ? 'arc_sk' : 'session'}_cache_${w.seed}`;
      if (isRace(s.kind)) {
        w.hosts.worker.send(post(s.key, { jsonrpc: '2.0', method: 'ping', id: 1 }));
        w.hosts.worker.send(post(s.key, { jsonrpc: '2.0', method: 'ping', id: 2 }));
        return;
      }
    } else if ('worker' in action && typeof action.worker === 'number') {
      s.elapsed += action.worker;
      w.env.advance(action.worker);
      return;
    } else if ('api' in action) {
      const call = w.calls.find(c => c.id === action.api)!;
      assert(s.kind && call.headers.authorization === `Bearer ${s.key}`, 'credential');
      assert(call.method === 'GET' && call.path === (isAccountKey(s.kind) ? '/v1/me' : sessionPath), 'route-by-key');
      if (isRace(s.kind)) {
        if (!s.okCall) s.okCall = w.calls[0].id;
        s.checks++;
        if (s.checks <= 2) {
          const allow = call.id === s.okCall;
          if (!s.firstOrder) s.firstOrder = allow ? '200-first' : '401-first';
          const expires = Number(w.nowNs / 1_000_000n) + 300_000;
          w.services.api.reply(
            action.api,
            allow
              ? reply.json(200, { id: 'test', accessTokenExpiresAt: expires })
              : reply.json(401, { error: { reason: 'revoked' } }),
          );
          return;
        }
        w.services.api.reply(action.api, reply.json(401, { error: { reason: 'revoked' } }));
        return;
      }
      assert(s.replies !== 1, 'warm-hit');
      s.checks++;
      const expires = Number(w.nowNs / 1_000_000n) + lifetimes[s.kind];
      w.services.api.reply(
        action.api,
        s.replies === 2
          ? reply.json(401, { error: { reason: 'revoked' } })
          : reply.json(200, { id: 'test', accessTokenExpiresAt: expires }),
      );
      return;
    }
    w.hosts.worker.send(post(s.key, { jsonrpc: '2.0', method: 'ping', id: s.replies + 1 }));
  },
  reply({ state: s }, sent, value) {
    s.replies++;
    if (isRace(s.kind)) {
      if (s.replies <= 2) {
        const res = value as { status: number };
        assert(res.status === 200 || res.status === 401, 'race-status', String(res.status));
        return;
      }
      assert(s.checks === 3, 'race-invalidated-cache', JSON.stringify(s));
      const rpc = response(value, 401, 'race-followup-401') as { error: { data: { reason: string } } };
      assert(rpc.error.data.reason === (isAccountKey(s.kind) ? 'revoked' : 'invalid'), 'race-reason');
      return;
    }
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
    const s = w.state;
    if (isRace(s.kind)) {
      if (s.replies === 3 && !w.calls.length) w.collect(`${s.kind}-${s.firstOrder}`);
      return;
    }
    if (s.replies === 4) w.collect(s.kind);
  },
});
