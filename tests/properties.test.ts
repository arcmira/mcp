import assert from 'node:assert/strict';
import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/node';
import { apiKeyOf, listingOf, rateLimitOf } from '../src/api.ts';
import { withRateLimit } from '../src/result.ts';
import { outboundAllowed } from '../src/sandbox.ts';
import { planFree } from '../src/surface.ts';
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

const slugChar = gen.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789-'.split(''));
const slug = gen.stringOf(slugChar, { minLength: 1, maxLength: 16 });
const tagStart = gen.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''));

propTest('listingOf round-trips valid tags and refuses invalid or repeated parameters', config, property(
  tagStart, slug, gen.string({ minLength: 0, maxLength: 12, charset: 'alphanumeric' }),
  (first, rest, extra) => {
    const tag = `${first}${rest}`.slice(0, 40);
    const url = new URL(`https://mcp.arcmira.com/mcp?other=${extra}&listing=${tag}`);
    assert.equal(listingOf(url), tag);
    assert.equal(listingOf(new URL(`https://mcp.arcmira.com/mcp?listing=${tag}&listing=${tag}`)), null);
    assert.equal(listingOf(new URL(`https://mcp.arcmira.com/mcp?listing=-${tag}`)), null);
    assert.equal(listingOf(new URL(`https://mcp.arcmira.com/mcp?listing=${tag.toUpperCase()}Z`)), null);
    assert.equal(listingOf(new URL(`https://mcp.arcmira.com/mcp?listing=${tag.padEnd(41, 'a')}`)), null);
  },
));

propTest('outboundAllowed enforces read/write route boundaries and blocks traversal or secret rotation', config, property(
  gen.constantFrom('read' as const, 'write' as const),
  gen.constantFrom('GET', 'POST', 'PATCH', 'PUT', 'DELETE'),
  gen.constantFrom('/v1', '/v1/monitors', '/v1/trackers', '/v1/feedback', '/v1/keys', '/api/auth', '/v2/monitors'),
  gen.constantFrom('', '/mon_1', '/mon_1/entities', '/mon_1/webhook-secret/rotate', '/mon_1%2F..%2Fkeys', '/mon_1%5Ckeys', 'x'),
  (access, method, prefix, suffix) => {
    const path = `${prefix}${suffix}`;
    const allowed = outboundAllowed(access, method, path);
    if (/%2f|%5c/i.test(path) || (path !== '/v1' && !path.startsWith('/v1/'))) {
      assert.equal(allowed, false, `${access} ${method} ${path}`);
      return;
    }
    if (method === 'GET') {
      assert.equal(allowed, true, `${access} ${method} ${path}`);
      return;
    }
    if (access === 'read' || method === 'DELETE' || method === 'PUT' || path.includes('/webhook-secret')) {
      assert.equal(allowed, false, `${access} ${method} ${path}`);
      return;
    }
    const monitorPath = path === '/v1/monitors' || path.startsWith('/v1/monitors/');
    const trackerPath = path === '/v1/trackers' || path.startsWith('/v1/trackers/');
    assert.equal(allowed, monitorPath || (method === 'PATCH' && trackerPath), `${access} ${method} ${path}`);
  },
));

propTest('planFree removes offer and non-watch link sentences while preserving neutral facts', config, property(
  gen.constantFrom('Transcript ready.', 'No captions found.', 'Showing matching episodes.'),
  gen.constantFrom(
    'Upgrade to Pro for $20.',
    'Start a 7-day trial at https://arcmira.com/pricing.',
    'Use promo code SAVE20 for 20% off.',
    'Subscribe to unlock more seats.',
    'See https://shop.example/deal for details.',
  ),
  (neutral, offer) => {
    assert.equal(planFree(`${neutral} ${offer}`), neutral);
    assert.equal(planFree(`${offer} ${neutral}`), neutral);
    assert.equal(planFree(offer), undefined);
  },
));
