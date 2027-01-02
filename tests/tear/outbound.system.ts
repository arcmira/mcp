import './shim.mjs';
import { cloudflare } from '@anomaly/tear-cloudflare';
import { assert, choice, reply, test } from '@anomaly/tear/mbt';
import { response } from './edge.ts';

export const outbound = cloudflare({
  main: new URL('./outbound-worker.mjs', import.meta.url),
  env: ({ urls }) => ({ ARCMIRA_API_BASE: urls.api }),
});

const limit = 16_384;
const cases = {
  monitor: ['write', 'POST', '/v1/monitors', limit, 201],
  tracker: ['write', 'PATCH', '/v1/trackers/one', 128, 201],
  oversize: ['write', 'POST', '/v1/monitors', limit + 1, 403],
  readOnly: ['read', 'POST', '/v1/monitors', 128, 403],
  secret: ['write', 'POST', '/v1/monitors/one/webhook-secret', 128, 403],
  createTracker: ['write', 'POST', '/v1/trackers', 128, 403],
  remove: ['write', 'DELETE', '/v1/monitors/one', 128, 403],
} as const;
type Owner = keyof typeof cases;
const owners = Object.keys(cases) as Owner[];

export default test({
  id: 'outbound',
  hosts: { worker: outbound },
  services: ['api'],
  links: { worker: ['api'] },
  maxSteps: 3,
  cover: { complete: 100 },
  state: () => ({ started: false, writes: [] as Owner[], replies: [] as Owner[] }),
  choices({ state, calls }) {
    if (!state.started) return [owners, [...owners].reverse()].map(order => choice({ worker: order }));
    return calls.map(call => choice({ api: call.id }));
  },
  act(w, action: { worker: Owner[] } | { api: string }) {
    if ('worker' in action) {
      w.state.started = true;
      for (const owner of action.worker) {
        const [access, method, path, size] = cases[owner];
        w.hosts.worker.send({ path: '/', method: 'POST', body: { owner, access, method, path, size } });
      }
      return;
    }
    const call = w.calls.find(c => c.id === action.api)!;
    const owner = (call.body as { owner: Owner }).owner;
    const [, method, path, size, status] = cases[owner];
    assert(status === 201 && !w.state.writes.includes(owner), 'allowed-once', owner);
    assert(call.method === method && call.path === path + '?src=mcp-tool', 'write-route');
    assert(Buffer.byteLength(JSON.stringify(call.body)) === size, 'utf8-bytes');
    assert(call.headers.authorization === 'Bearer ' + owner, 'credential-isolation');
    assert(call.headers['idempotency-key'] === 'receipt-' + owner, 'receipt-isolation');
    w.state.writes.push(owner);
    w.services.api.reply(call.id, reply.json(201, { owner }));
  },
  reply(w, sent, value) {
    const { owner } = (sent.action as { body: { owner: Owner } }).body;
    const status = cases[owner][4];
    const body = response(value, status, owner) as { owner?: Owner; error?: { code: string } };
    if (status === 403) assert(body.error?.code === 'outbound_refused', 'refused');
    else assert(body.owner === owner, 'write-reply');
    w.state.replies.push(owner);
  },
  check(w) {
    if (w.state.started && !w.calls.length) {
      assert(new Set(w.state.replies).size === owners.length && w.state.writes.length === 2, 'accounted');
      w.collect('complete');
    }
  },
});
