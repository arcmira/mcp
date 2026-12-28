import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RESULT_CAP, renderExecution, runProgram } from '../src/sandbox.ts';
import { fakeLoader, fakeOutbound } from './fake-loader.ts';

const TBPN = 'UC-DRzaGnL_vtBUpCFH5M0tg';

function host(answers: Parameters<typeof fakeOutbound>[0]) {
  const outbound = fakeOutbound(answers);
  return {
    host: {
      loader: fakeLoader(),
      outbound,
      apiBase: 'https://api.arcmira.com',
      access: 'read' as const,
    },
    outbound,
  };
}

describe('the sandbox program', () => {
  it('runs the code as an async function body with arcmira in scope and returns lines, value and the meter', async () => {
    const { host: h, outbound } = host({
      '/v1/entities/ent_14/momentum': () =>
        Response.json(
          { verdict: 'flat' },
          {
            headers: {
              'ratelimit-limit': '20',
              'ratelimit-remaining': '19',
              'ratelimit-reset': '5',
            },
          },
        ),
    });
    const run = await runProgram(h, 'console.log("start", 1); const m = await arcmira.momentum("ent_14"); return { v: m.verdict };');
    assert.deepEqual(run, {
      ok: true,
      value: { v: 'flat' },
      lines: ['start 1'],
      calls: 1,
      calls_started: 1,
      in_flight: 0,
      rate_limit: { limit: 20, remaining: 19, reset: 5 },
      api_build: null,
      logs_truncated: false,
      truncated: false,
      outcome_uncertain: false,
      routes: ['GET /v1/entities/ent_14/momentum'],
    });
    assert.equal(outbound.urls[0]?.pathname, '/v1/entities/ent_14/momentum');
    assert.deepEqual(JSON.parse(renderExecution(run)).value, { v: 'flat' });
  });

  it('reports an id_required throw as ERROR with the code and structured preflight fields, before any call', async () => {
    const { host: h, outbound } = host({});
    const run = await runProgram(h, `return await arcmira.sponsors("TBPN");`);
    assert.equal(run.ok, false);
    if (run.ok) return;
    assert.equal(run.error.code, 'id_required');
    assert.equal(run.error.param, 'channelId');
    assert.equal(run.error.received, 'TBPN');
    assert.equal(run.error.retryable, false);
    assert.equal(typeof run.error.allowed, 'string');
    assert.equal(typeof run.error.example, 'string');
    assert.match(run.error.message, /arcmira\.resolve/);
    assert.equal(outbound.urls.length, 0);
    const rendered = JSON.parse(renderExecution(run));
    assert.equal(rendered.error.code, 'id_required');
    assert.equal(rendered.error.param, 'channelId');
    assert.equal(rendered.error.received, 'TBPN');
    assert.equal(rendered.error.retryable, false);
    assert.equal(rendered.error.details.code, 'id_required');
  });

  it('preserves structured preflight fields for search and transcript range errors with zero upstream calls', async () => {
    const { host: h, outbound } = host({});
    const badLimit = await runProgram(h, 'return await arcmira.search({ query: "AI agents", limit: 50 });');
    assert.equal(badLimit.ok, false);
    if (!badLimit.ok) {
      assert.equal(badLimit.calls, 0);
      assert.equal(badLimit.error.code, 'invalid_request');
      assert.equal(badLimit.error.param, 'limit');
      assert.equal(badLimit.error.received, 50);
      assert.equal(badLimit.error.allowed, '1..20');
      assert.equal(badLimit.error.retryable, false);
    }
    const badRange = await runProgram(h, 'return await arcmira.transcript("dQw4w9WgXcQ", { start: 120, end: 60 });');
    assert.equal(badRange.ok, false);
    if (!badRange.ok) {
      assert.equal(badRange.calls, 0);
      assert.equal(badRange.error.code, 'invalid_request');
      assert.equal(badRange.error.param, 'end');
      assert.equal(badRange.error.retryable, false);
    }
    assert.equal(outbound.urls.length, 0);
  });

  it('forwards a gate with its unlock', async () => {
    const { host: h } = host({
      [`/v1/channels/${TBPN}/sponsors`]: () =>
        Response.json(
          {
            error: {
              code: 'filter_requires_paid',
              message: 'Pro+',
              unlock: { tier: 'pro_plus', url: 'https://arcmira.com/pricing' },
            },
          },
          { status: 403 },
        ),
    });
    const run = await runProgram(h, `return await arcmira.sponsors("${TBPN}", { status: "active" });`);
    assert.equal(run.ok, false);
    if (run.ok) return;
    assert.equal(run.error.code, 'filter_requires_paid');
    assert.deepEqual(run.error.unlock, {
      tier: 'pro_plus',
      url: 'https://arcmira.com/pricing',
    });
  });

  it('names a syntax error and the function-body rule', async () => {
    const { host: h } = host({});
    const run = await runProgram(h, 'const = ;');
    assert.equal(run.ok, false);
    if (run.ok) return;
    assert.equal(run.error.code, 'syntax_error');
    assert.match(run.error.message, /Write statements directly without wrapping in async function/);
  });

  it('unwraps complete async function and async arrow submissions, but leaves helper declarations followed by statements intact', async () => {
    const { host: h } = host({});
    for (const wrapped of [
      'async function (arcmira, ArcmiraError, console) { return 7; };',
      'async function run(arcmira, ArcmiraError, console) { const text = "}"; return text.length; }',
      'async (arcmira, ArcmiraError, console) => { return 9; };',
    ]) {
      const run = await runProgram(h, wrapped);
      assert.equal(run.ok, true);
      if (run.ok) assert.ok([7, 9, 1].includes(run.value as number));
    }
    const helper = await runProgram(h, 'async function helper() { return 3; } return 11;');
    assert.equal(helper.ok, true);
    if (helper.ok) assert.equal(helper.value, 11);
  });

  it('a thrown Error is program_error with its message; undefined return renders as no output', async () => {
    const { host: h } = host({});
    const thrown = await runProgram(h, 'throw new Error("boom")');
    assert.equal(thrown.ok, false);
    if (!thrown.ok) assert.deepEqual([thrown.error.code, thrown.error.message], ['program_error', 'boom']);
    const silent = await runProgram(h, 'const x = 1;');
    assert.equal(JSON.parse(renderExecution(silent)).value, null);
  });

  it('appends an episodes shape hint on TypeError after calling episodes() without changing the wire contract', async () => {
    const { host: h } = host({
      [`/v1/channels/${TBPN}/videos`]: () => Response.json({ episodes: [{ video_id: 'dQw4w9WgXcQ', title: 'Latest' }], has_more: false, next_cursor: null }),
    });
    const okRun = await runProgram(h, `return await arcmira.episodes("${TBPN}", { limit: 1 });`);
    assert.equal(okRun.ok, true);
    if (okRun.ok) {
      assert.deepEqual(Object.keys(okRun.value as Record<string, unknown>).sort(), ['episodes', 'has_more', 'next_cursor']);
      assert.equal('videos' in (okRun.value as Record<string, unknown>), false);
    }
    const crashed = await runProgram(h, `const ep = await arcmira.episodes("${TBPN}", { limit: 1 }); return ep.videos.map(v => v.video_id);`);
    assert.equal(crashed.ok, false);
    if (!crashed.ok) {
      assert.equal(crashed.error.code, 'program_error');
      assert.equal(crashed.error.name, 'TypeError');
      assert.match(crashed.error.message, /read \.episodes, not \.videos/);
    }
  });

  it('surfaces soft transcript batching warnings through api_notes when fetching 4+ videos in one program', async () => {
    const { host: h } = host({
      '/v1/transcripts': () => Response.json({ state: 'ready', lines: [{ start: 0, text: 'hello' }] }),
    });
    const run = await runProgram(
      h,
      `const out = []; for (const id of ["vid00000001","vid00000002","vid00000003","vid00000004"]) { const t = await arcmira.transcript(id); out.push(t.lines.length); } return out;`,
    );
    assert.equal(run.ok, true);
    const rendered = JSON.parse(renderExecution(run));
    assert.deepEqual(rendered.value, [1, 1, 1, 1]);
    assert.ok(Array.isArray(rendered.api_notes));
    assert.match(rendered.api_notes[0].note, /<=2-3 videos per call/);
  });

  it('caps the rendered output and says how to shrink it', async () => {
    const { host: h } = host({});
    const run = await runProgram(h, `return "x".repeat(${RESULT_CAP + 500});`);
    const text = renderExecution(run);
    assert.ok(text.length < RESULT_CAP + 200);
    assert.equal(JSON.parse(text).truncated, true);
  });
});

it('a timeout reports unknown calls after an in-flight read and clears its timer, and only a write program may have started an Arcmira transcription or monitor change', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const messages: Record<string, string> = {};
  for (const access of ['read', 'write'] as const) {
    let readStarted = false;
    const loader = {
      load: () => ({
        getEntrypoint: () => ({
          fetch: async () => {
            readStarted = true;
            return new Promise<Response>(() => {});
          },
        }),
      }),
    } as unknown as WorkerLoader;
    const { host: h } = host({});
    const pending = runProgram({ ...h, loader, access }, 'return await arcmira.status({});');
    assert.equal(readStarted, true);
    t.mock.timers.tick(30001);
    const outcome = await pending;
    assert.equal(outcome.ok, false);
    assert.equal(outcome.calls, null);
    assert.equal(outcome.outcome_uncertain, true);
    const rendered = JSON.parse(renderExecution(outcome));
    messages[access] = rendered.error.message;
    assert.equal(rendered.error.code, 'timeout');
    assert.equal(rendered.error.retryable, true);
    assert.equal(rendered.error.details.timeout_ms, 30_000);
    assert.equal(rendered.error.details.recommended_max_videos, 3);
    assert.match(rendered.error.details.pagination_hint, /max_chars.*next_start/);
    assert.match(messages[access]!, /Hit the 30s Code Mode limit/);
    assert.match(messages[access]!, /<=2-3 videos per call/);
    assert.match(messages[access]!, /may still finish/);
  }
  assert.doesNotMatch(messages.read!, /Arcmira transcription|monitor/);
  assert.match(messages.write!, /an Arcmira transcription or monitor change it started may have gone through/);
  assert.match(messages.read!, /cap sequential transcript fetches to 3 videos per program/);
  assert.match(messages.write!, /arcmira\.search and transcript max_chars pagination/);
});

it('module-level injected code cannot capture unmetered fetch', async () => {
  const { host: h, outbound } = host({ '/v1/me': () => Response.json({ id: 'caller' }) });
  const run = await runProgram(
    h,
    `
return await Promise.all(Array.from({length:41},()=>unmetered('https://api.arcmira.com/v1/me')));
};
const unmetered = globalThis.fetch.bind(globalThis);
const unused = () => {
`,
  );
  assert.equal(outbound.urls.length, 40);
  assert.equal(run.calls, 40);
  assert.equal(run.ok, false);
  if (!run.ok) assert.equal(run.error.code, 'call_budget');
});

it('bounds a computed large result before it crosses the sandbox boundary', async () => {
  const { host: h } = host({});
  const run = await runProgram(
    h,
    'return { state: "pending", next_cursor: "opaque-next", text: "x".repeat(5_000_000) };',
  );
  assert.ok(JSON.stringify(run).length < RESULT_CAP);
  assert.equal(run.truncated, true);
  if (run.ok) assert.deepEqual(run.value, { state: 'pending', next_cursor: 'opaque-next', text: 'x'.repeat(3000) });
});

it('large non-JSON primitive conversion is bounded inside the isolate', async () => {
  const { host: h } = host({});
  const run = await runProgram(h, 'return Symbol("x".repeat(21000));');
  assert.ok(JSON.stringify(run).length < RESULT_CAP);
  assert.equal(run.truncated, true);
});

it('a page cut by the output budget recovers every row by rerunning with fewer fields, then paginating', async () => {
  const ids = Array.from({ length: 200 }, (_, i) => `row-${i + 1}`);
  const pages: Record<string, { data: Array<{ id: string; description: string }>; has_more: boolean; next_cursor: string | null }> = {
    first: { data: ids.slice(0, 100).map((id) => ({ id, description: 'A'.repeat(600) })), has_more: true, next_cursor: 'after-row-100' },
    'after-row-100': { data: ids.slice(100).map((id) => ({ id, description: 'A'.repeat(600) })), has_more: false, next_cursor: null },
  };
  const { host: h, outbound } = host({ '/v1/mentions': (url) => Response.json(pages[url.searchParams.get('cursor') ?? 'first']) });

  const whole = JSON.parse(renderExecution(await runProgram(h, 'return await arcmira.mentions({ entityId: "ent_14", limit: 100 });')));
  assert.equal(whole.truncated, true);
  assert.ok(whole.value.data.length < 100);
  assert.deepEqual(whole.truncated_arrays, [{ path: 'value.data', returned: whole.value.data.length, total: 100 }]);
  assert.doesNotMatch(whole.recovery, /continue with the returned next_cursor/i);
  assert.match(whole.recovery, /same call/i);
  assert.match(whole.recovery, /fewer fields/i);
  assert.match(whole.recovery, /restart pagination/i);

  const collected: string[] = [];
  let cursor: string | null = null;
  do {
    const args = JSON.stringify({ entityId: 'ent_14', limit: 100, ...(cursor ? { cursor } : {}) });
    const page = JSON.parse(
      renderExecution(await runProgram(h, `const p = await arcmira.mentions(${args}); return { ids: p.data.map(r => r.id), has_more: p.has_more, next_cursor: p.next_cursor };`)),
    );
    assert.equal(page.truncated, false);
    assert.equal(page.recovery, undefined);
    collected.push(...page.value.ids);
    cursor = page.value.has_more ? page.value.next_cursor : null;
  } while (cursor !== null);
  assert.deepEqual(collected, ids);
  assert.deepEqual(outbound.urls.map((u) => u.searchParams.get('cursor')), [null, null, 'after-row-100']);
});

/** Wraps a loader so the program's response streams in 16 KB chunks and counts the bytes the parent pulls. */
function countingLoader(inner: WorkerLoader, pulled: { bytes: number }): WorkerLoader {
  return {
    load(code: WorkerLoaderWorkerCode) {
      const stub = inner.load(code);
      return {
        getEntrypoint: () => ({
          async fetch(input: string) {
            const response = await stub.getEntrypoint().fetch(input);
            const reader = response.body!.getReader();
            let pending: Uint8Array = new Uint8Array(0);
            const body = new ReadableStream<Uint8Array>(
              {
                async pull(controller) {
                  while (pending.byteLength === 0) {
                    const { done, value } = await reader.read();
                    if (done) return controller.close();
                    pending = value;
                  }
                  const chunk = pending.subarray(0, 16_384);
                  pending = pending.subarray(chunk.byteLength);
                  pulled.bytes += chunk.byteLength;
                  controller.enqueue(chunk);
                },
                cancel: (reason) => reader.cancel(reason),
              },
              { highWaterMark: 0 },
            );
            return new Response(body, { headers: response.headers });
          },
        }),
      };
    },
  } as unknown as WorkerLoader;
}

it('caps the parent read when user code defeats the in-isolate bound', async () => {
  const pulled = { bytes: 0 };
  const { host: h } = host({});
  const slice = String.prototype.slice;
  let run;
  try {
    run = await runProgram(
      { ...h, loader: countingLoader(h.loader, pulled) },
      'String.prototype.slice = function () { return String(this); }; return "x".repeat(60_000_000);',
    );
  } finally {
    String.prototype.slice = slice;
  }
  assert.equal(run.ok, false);
  if (!run.ok) assert.equal(run.error.code, 'sandbox_error');
  assert.equal(run.calls, 0);
  assert.ok(pulled.bytes <= 65_536 + 16_384, `parent pulled ${pulled.bytes} bytes`);
  assert.ok(renderExecution(run).length < RESULT_CAP);
});

it('refuses a sandbox response whose declared length is over the cap without reading it', async () => {
  let read = false;
  const body = new ReadableStream({ pull() { read = true; } }, { highWaterMark: 0 });
  const headers = { 'content-length': '70000', 'x-execution-calls': '1', 'x-execution-completed': '1' };
  const loader = { load: () => ({ getEntrypoint: () => ({ fetch: async () => new Response(body, { headers }) }) }) } as unknown as WorkerLoader;
  const { host: h } = host({});
  const run = await runProgram({ ...h, loader }, 'return 1;');
  assert.equal(run.ok, false);
  if (!run.ok) assert.equal(run.error.code, 'sandbox_error');
  assert.equal(run.calls, 1);
  assert.equal(read, false);
});

it('an honest result at the render cap in three-byte characters fits under the parent read cap', async () => {
  const { host: h } = host({});
  const run = await runProgram(h, 'return { ["€".repeat(110)]: 1, rows: Array.from({ length: 100 }, () => "€".repeat(3000)) };');
  assert.equal(run.ok, true);
  assert.equal(run.truncated, true);
});

describe('api_notes', () => {
  const SEARCH = {
    note: 'A monitor can follow Ramp (ent_14); suggested_monitor holds the create call.',
    suggested_monitor: { entity: { id: 'ent_14', name: 'Ramp', type: 'organization' } },
    chunks: [{ text: 'Ramp cards.', video_id: 'dQw4w9WgXcQ' }],
  };

  it('carries the note and suggested_monitor of a search whose program returns only chunks', async () => {
    const { host: h } = host({ '/v1/search': () => Response.json(SEARCH) });
    const result = JSON.parse(renderExecution(await runProgram(h, 'return (await arcmira.search({ query: "corporate cards", about: ["ent_14"] })).chunks;')));
    assert.deepEqual(result.value, SEARCH.chunks);
    assert.deepEqual(result.api_notes, [{ path: '/v1/search', note: SEARCH.note, suggested_monitor: SEARCH.suggested_monitor }]);
    assert.deepEqual(Object.keys(result).slice(0, 3), ['ok', 'value', 'api_notes']);
  });

  it('carries the note of an error body, beside the message the program error keeps', async () => {
    const { host: h } = host({
      '/v1/entities/ent_999999/momentum': () => Response.json({ error: { code: 'entity_not_found', message: 'Entity not found.', note: 'An index request can be sent with arcmira_feedback.' } }, { status: 404 }),
    });
    const result = JSON.parse(renderExecution(await runProgram(h, 'return await arcmira.momentum("ent_999999");')));
    assert.equal(result.ok, false);
    assert.deepEqual(result.api_notes, [{ path: '/v1/entities/ent_999999/momentum', note: 'An index request can be sent with arcmira_feedback.' }]);
  });

  it('keeps distinct notes only, the latest three, each at most 600 characters of JSON, and adds nothing when the API said nothing', async () => {
    let n = 0;
    const { host: h } = host({ '/v1/search': () => Response.json({ chunks: [], note: n++ < 2 ? 'Same note.' : `Note ${n} ${'\u0001'.repeat(900)}` }) });
    const run = await runProgram(h, 'for (let i = 0; i < 6; i++) await arcmira.search({ query: "q" + i }); return 1;');
    const notes = JSON.parse(renderExecution(run)).api_notes as Array<{ note: string }>;
    assert.deepEqual(notes.map((n) => n.note.slice(0, 6)), ['Note 4', 'Note 5', 'Note 6']);
    assert.ok(notes.every((n) => JSON.stringify(n.note).length <= 602));
    const quiet = host({ '/v1/search': () => Response.json({ chunks: [] }) });
    assert.equal(JSON.parse(renderExecution(await runProgram(quiet.host, 'return await arcmira.search({ query: "cards" });'))).api_notes, undefined);
  });

  it('keeps a search\'s suggested_monitor over earlier notes, and joins one that comes with a repeated note', async () => {
    let n = 0;
    const { host: h } = host({
      '/v1/entities/resolve': (url) => Response.json({ confidence: 'exact', best: { id: 'ent_1' }, note: `best is ${url.searchParams.get('q')}` }),
      '/v1/search': () => Response.json(n++ === 0 ? { chunks: [], note: SEARCH.note } : SEARCH),
    });
    const run = await runProgram(h, 'await arcmira.search({ query: "cards" }); for (const q of ["Ramp", "Brex", "Mercury", "Plaid"]) await arcmira.resolve(q); return (await arcmira.search({ query: "cards", about: ["ent_14"] })).chunks;');
    const notes = JSON.parse(renderExecution(run)).api_notes as Array<{ path: string; note: string; suggested_monitor?: unknown }>;
    assert.deepEqual(notes.map((n) => n.note), [SEARCH.note, 'best is Mercury', 'best is Plaid']);
    assert.deepEqual(notes[0]!.suggested_monitor, SEARCH.suggested_monitor);
  });

  it('survives a value the output budget and the result cap cut, and the result stays within RESULT_CAP', async () => {
    const worst = { note: '\u0001'.repeat(5_000), suggested_monitor: { pad: 'y'.repeat(1_400) } };
    let n = 0;
    const { host: h } = host({ '/v1/search': () => Response.json({ ...worst, note: `${n++}${worst.note}` }) });
    const run = await runProgram(h, 'for (let i = 0; i < 5; i++) await arcmira.search({ query: "cards" + i }); return Array.from({ length: 100 }, (_, i) => "\\u0001".repeat(2_900) + i);');
    const text = renderExecution(run, { callId: 'mcpc_' + '0'.repeat(32) });
    const result = JSON.parse(text);
    assert.equal(result.truncated, true);
    assert.equal(result.api_notes.length, 3);
    assert.ok(result.api_notes.every((n: { suggested_monitor?: unknown }) => n.suggested_monitor));
    assert.ok(text.length <= RESULT_CAP, `${text.length}`);
  });

  it('the parent\'s render caps an oversized api_notes list, whatever the isolate hands back', () => {
    const big = Array.from({ length: 10 }, (_, i) => ({ path: '/v1/search', note: `n${i}`.repeat(500), suggested_monitor: { pad: 'y'.repeat(3_000) } }));
    const result = JSON.parse(renderExecution({ ok: true, value: null, api_notes: big, lines: [], logs_truncated: false, outcome_uncertain: false, calls: 1, rate_limit: null, api_build: null }));
    assert.equal(result.api_notes.length, 3);
    assert.equal(result.api_notes[0].suggested_monitor, undefined);
    assert.equal(result.api_notes[0].note.length, 600);
  });
});
