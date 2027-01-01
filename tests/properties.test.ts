import assert from 'node:assert/strict';
import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/node';
import { apiKeyOf, rateLimitOf } from '../src/api.ts';
import { withRateLimit } from '../src/result.ts';
import { FEEDBACK_CATEGORIES, feedbackBody } from '../src/tools.ts';

const config = { seed: 42, maxRuns: 200 };
const number = gen.int({ min: 0, max: 9999 });

propTest('Bearer credentials take precedence over a different key', config, property(
  number, gen.constantFrom('bearer', 'Bearer', 'BEARER'), gen.constantFrom(' ', '  ', '\t'),
  (id, scheme, gap) => {
    const key = `session-${id}`;
    const headers = { authorization: scheme + gap + key, 'x-api-key': 'arc_sk_other' };
    assert.equal(apiKeyOf(new Request('https://worker.invalid', { headers })), key);
  },
));

propTest('only complete rate budgets reach metadata, including zero balances', config, property(
  number, number, number, (limit, remaining, reset) => {
    const headers = new Headers({ 'RateLimit-Limit': String(limit), 'RateLimit-Remaining': String(remaining), 'RateLimit-Reset': String(reset) });
    const result = { content: [], _meta: { tag: 'caller' } };
    assert.deepEqual(withRateLimit(result, rateLimitOf(headers))._meta, {
      tag: 'caller', 'arcmira.com/rate_limit': { limit, remaining, reset },
    });
    for (const field of headers.keys()) {
      const partial = new Headers(headers);
      partial.delete(field);
      assert.equal(withRateLimit(result, rateLimitOf(partial)), result);
    }
  },
));

propTest('feedback preserves notes and maps optional references', config, property(
  gen.constantFrom(...FEEDBACK_CATEGORIES), gen.string({ minLength: 1, maxLength: 80 }), gen.bool(), gen.bool(),
  (category, note, hasRequest, hasCall) => {
    const call = 'mcpc_' + 'a'.repeat(32);
    const body = feedbackBody({ category, note, request_id: hasRequest ? 'req' : undefined, call_id: hasCall ? call : undefined });
    assert.deepEqual(body, {
      type: 'experience', category, notes: note,
      ...(hasRequest ? { request_id: 'req' } : {}),
      ...(hasCall ? { mcp_call_id: call } : {}),
    });
  },
));
