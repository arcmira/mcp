import { ApiOutbound } from '../../src/index.ts';

// Stand in for the loader binding, keeping the real entrypoint and fetch path.
export default {
  async fetch(request, env) {
    const { owner, access, method, path, size } = await request.json();
    const proxy = new ApiOutbound({ props: { access, key: owner, client: null } }, env);
    const body = JSON.stringify({ owner, data: '' });
    const padding = size - body.length;
    const data = 'é'.repeat(Math.floor(padding / 2)) + 'x'.repeat(padding % 2);
    return proxy.fetch(new Request(new URL(path, env.ARCMIRA_API_BASE), {
      method,
      headers: { 'idempotency-key': 'receipt-' + owner, authorization: 'Bearer untrusted' },
      body: JSON.stringify({ owner, data }),
    }));
  },
};
