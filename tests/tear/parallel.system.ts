import { assert, choice, reply, test } from '@anomaly/tear/mbt';
import { feedback, feedbackPath, post, response, sessionPath, system, telemetryPath, type FeedbackReply } from './edge.ts';
export { edge } from './edge.ts';

const owners = ['account', 'session'];
const bearer = (owner: string, seed: bigint) => `${owner === 'account' ? 'arc_sk' : 'oauth'}_parallel_${seed}`;
const recordId = (owner: string) => owner === 'account' ? 11 : 22;

export default test({
  ...system,
  id: 'parallel',
  maxSteps: 7,
  cover: { overlap: 100, 'both-writes': 1, complete: 100 },
  state: () => ({
    sent: false, auth: [] as string[], keys: [] as string[], ids: {} as Record<string, string>,
    telemetry: [] as string[], completed: [] as string[],
  }),
  choices({ state, calls }) {
    if (!state.sent) return [owners, [...owners].reverse()].map(worker => choice({ worker }));
    return calls.map(call => choice({ api: call.id }));
  },
  act(w, action: { worker: string[] } | { api: string }) {
    const s = w.state;
    if ('worker' in action) {
      s.sent = true;
      // Identical session and RPC ids must never join two callers' credentials or results.
      for (const owner of action.worker) {
        w.hosts.worker.send(post(bearer(owner, w.seed), feedback(7, owner), { 'mcp-session-id': 'shared' }));
      }
      return;
    }
    const call = w.calls.find(c => c.id === action.api)!;
    const owner = owners.find(name => call.headers.authorization === `Bearer ${bearer(name, w.seed)}`);
    assert(owner, 'known-credential');
    if (call.path === (owner === 'account' ? '/v1/me' : sessionPath)) {
      assert(call.method === 'GET' && !s.auth.includes(owner), 'single-auth');
      s.auth.push(owner);
      w.services.api.reply(call.id, reply.json(200, { id: owner }));
    } else if (call.path === feedbackPath) {
      assert(call.method === 'POST' && (call.body as { notes: string }).notes === owner && s.auth.includes(owner), 'write-owner');
      assert(!call.headers['x-arcmira-read-only'], 'write-not-read-only');
      const key = call.headers['idempotency-key'];
      const id = call.headers['x-arcmira-mcp-call'];
      assert(typeof key === 'string' && !s.keys.includes(key) && !s.ids[owner], 'distinct-writes');
      assert(typeof id === 'string' && !Object.values(s.ids).includes(id) && call.headers['x-arcmira-mcp-tool'] === 'arcmira_feedback', 'call-tags');
      s.keys.push(key);
      s.ids[owner] = id;
      w.services.api.reply(call.id, reply.json(201, { feedback_id: recordId(owner) }));
    } else {
      const trace = call.body as { input: { note: string }; trace_id: string; call_id: string };
      assert(call.path === telemetryPath && call.method === 'POST' && !s.telemetry.includes(owner), 'single-trace');
      assert(!call.headers['x-arcmira-read-only'], 'write-trace-not-read-only');
      assert(trace.input.note === owner && trace.trace_id === 'shared' && trace.call_id === s.ids[owner], 'trace-owner');
      s.telemetry.push(owner);
      w.services.api.reply(call.id, reply.json(202, {}));
    }
  },
  reply(w, sent, value) {
    const owner = (sent.action as { body: ReturnType<typeof feedback> }).body.params.arguments.note;
    const rpc = response(value, 200) as FeedbackReply;
    assert(rpc.id === 7 && rpc.result.structuredContent.feedback_id === recordId(owner), 'reply-owner');
    w.state.completed.push(owner);
  },
  check(w) {
    if (w.calls.length === 2) w.collect('overlap');
    if (w.calls.filter(c => c.path === feedbackPath).length === 2) w.collect('both-writes');
    if (w.state.sent && !w.calls.length) {
      assert(new Set(w.state.completed).size === 2 && w.state.telemetry.length === 2 && w.state.keys.length === 2, 'both-accounted');
      w.collect('complete');
    }
  },
});
