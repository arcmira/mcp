import { resetCredentialCache } from './shim.mjs';
import { cloudflare } from '@anomaly/tear-cloudflare';
import { assert } from '@anomaly/tear/mbt';

export const edge = cloudflare({
  main: new URL('../../src/index.ts', import.meta.url),
  env: ({ urls }) => {
    if (!urls.api) throw new Error('Missing simulated API');
    // Reset module-level auth caches on each trial and shrink attempt so repeated seeds stay cold.
    resetCredentialCache();
    return { ARCMIRA_API_BASE: urls.api };
  },
});

export const system = { hosts: { worker: edge }, links: { worker: ['api'] }, services: ['api'], horizonMs: 0 };

export function post(key: string, body: unknown, headers: Record<string, string> = {}) {
  return {
    method: 'POST',
    path: '/mcp',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body,
  };
}

export function feedback(id: number, note: string) {
  return { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'arcmira_feedback', arguments: { category: 'other', note } } };
}

export function response(value: unknown, status: number, label = 'http-status') {
  const res = value as { status: number; body: unknown };
  assert(res.status === status, label, `Expected ${status}, received ${res.status}`);
  return res.body;
}

export const sessionPath = '/api/auth/mcp/get-session';
export const feedbackPath = '/v1/feedback?src=mcp-tool';
export const telemetryPath = '/api/auth/mcp/tool-calls';

export interface FeedbackReply {
  jsonrpc: string;
  id: number;
  result: {
    isError?: boolean;
    structuredContent: { recorded?: boolean; feedback_id?: number; error?: { code: string; retry_after?: string } };
    _meta: { 'arcmira.com/rate_limit'?: { remaining: number } };
  };
}
