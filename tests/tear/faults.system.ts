import { assert, choice, reply, streamHead, test, type ServicePart } from '@anomaly/tear/mbt';
import { feedback, feedbackPath, post, response, sessionPath, system, telemetryPath, type FeedbackReply } from './edge.ts';
export { edge } from './edge.ts';

const faults = ['auth502', 'auth429', 'authCut', 'authTimeout', 'tool502', 'tool429', 'toolCut', 'toolTimeout', 'toolReset', 'authTruncated', 'toolTruncated'];
const errors: Record<string, string> = {
  toolTruncated: 'upstream_unreadable',
  toolCut: 'upstream_unreadable',
  toolReset: 'upstream_unavailable',
  toolTimeout: 'upstream_unavailable',
  tool429: 'rate_limited',
  tool502: 'gateway',
};

export default test({
  ...system,
  id: 'faults',
  maxSteps: 10,
  cover: Object.fromEntries(faults.map(fault => [fault, 1])),
  state: () => ({ fault: '', replies: 0, partial: '', keys: [] as string[], traces: 0, checks: 0 }),
  choices({ calls, state }) {
    if (!state.fault) return faults.map(fault => choice({ worker: fault }));
    if (state.partial) return [choice({ api: state.partial })];
    if (calls.length) return calls.map(call => choice({ api: call.id }));
    return state.replies === 2 ? [] : [choice({ worker: 'retry' })];
  },
  act(w, action: { worker: string } | { api: string }) {
    const s = w.state;
    const key = `oauth-fault-${w.seed}`;
    if ('worker' in action) {
      if (action.worker === 'retry') assert(s.replies === 1, 'first-request-completed');
      else s.fault = action.worker;
      // One-item batches use the SSE transport. The second invocation is an explicit new write.
      w.hosts.worker.send(post(key, [feedback(s.replies + 1, 'sample')], { 'mcp-session-id': 'scope' }));
      return;
    }
    const call = w.calls.find(c => c.id === action.api)!;
    const answer = (part: ServicePart) => w.services.api.reply(call.id, part);
    assert(call.headers.authorization === `Bearer ${key}`, 'credential');
    if (call.path === telemetryPath) {
      assert((call.body as { trace_id: string }).trace_id === 'scope', 'session-trace');
      s.traces++;
      answer(reply.json(502, {}));
      return;
    }
    const auth = call.path === sessionPath;
    assert(auth || call.path === feedbackPath, 'route', call.path);
    if (s.partial === call.id) {
      s.partial = '';
      answer(reply.cut());
      return;
    }
    if (auth) s.checks++;
    else {
      const id = call.headers['idempotency-key'];
      assert(typeof id === 'string' && id.length === 36 && !s.keys.includes(id), 'distinct-write-keys');
      s.keys.push(id);
    }
    if (s.replies === 0 && s.fault.startsWith(auth ? 'auth' : 'tool')) {
      if (s.fault.endsWith('Cut')) {
        // The adapter exposes a null body at the streaming head. Cut before the first chunk.
        answer({ kind: 'send', text: streamHead(200, { 'Content-Type': 'application/json' }) });
        s.partial = call.id;
      } else if (s.fault.endsWith('Truncated')) {
        answer({ status: 200, text: '{"id":', headers: { 'Content-Type': 'application/json' } });
      } else if (s.fault === 'toolReset') {
        answer(reply.cut());
      } else if (s.fault.endsWith('Timeout')) {
        w.env.advance(auth ? 10_001 : 30_001);
      } else if (s.fault.endsWith('429')) {
        answer({ status: 429, json: { error: { code: 'rate_limited' } }, headers: { 'Retry-After': '7' } });
      } else {
        answer(reply.json(502, { error: { code: 'gateway' } }));
      }
      return;
    }
    if (auth) answer(reply.json(200, { id: 'session' }));
    else answer({ status: 201, json: { feedback_id: 42 }, headers: { 'RateLimit-Limit': '10', 'RateLimit-Remaining': '4', 'RateLimit-Reset': '123' } });
  },
  reply({ state }, sent, value) {
    const id = ++state.replies;
    if (id === 1 && state.fault.startsWith('auth')) {
      const limited = state.fault === 'auth429';
      const rpc = response(value, limited ? 429 : 503) as { error: { data: { code: string } } };
      assert(rpc.error.data.code === (limited ? 'rate_limited' : 'auth_upstream_unavailable'), 'transient-auth');
      return;
    }
    const body = response(value, 200);
    assert(typeof body === 'string', 'batch-stream');
    const lines = body.split('\n').filter(line => line.startsWith('data:'));
    assert(lines.length === 1, 'one-sse-result');
    const rpc = JSON.parse(lines[0].slice(5)) as FeedbackReply;
    assert(rpc.id === id && rpc.jsonrpc === '2.0', 'rpc-correlation');
    const out = rpc.result.structuredContent;
    if (id === 1) {
      assert(rpc.result.isError && out.error?.code === errors[state.fault] && !out.recorded, 'tool-error', JSON.stringify(out));
      if (state.fault === 'tool429') assert(out.error.retry_after === '7', 'retry-after');
    } else {
      assert(out.recorded && out.feedback_id === 42 && rpc.result._meta['arcmira.com/rate_limit']?.remaining === 4, 'recovery');
    }
  },
  check(w) {
    const s = w.state;
    if (s.replies === 2 && !w.calls.length) {
      const count = s.fault.startsWith('auth') ? 1 : 2;
      assert(s.traces === count && s.keys.length === count && s.checks === 3 - count, 'accounting', JSON.stringify(s));
      w.collect(s.fault);
    }
  },
});
