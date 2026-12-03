import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import worker from '../src/index.ts';
import { FILE_SKILLS_HEADER } from '../src/server.ts';
import pkg from '../package.json' with { type: 'json' };
import { withFetch } from './handler.ts';

const SKILLS_DIR = join(import.meta.dirname, '../plugins/arcmira/skills');
const EXTENSION = 'io.modelcontextprotocol/skills';
const INVALID_PARAMS = -32602;
const METHOD_NOT_FOUND = -32601;

const EntrySchema = z.object({
  uri: z.string(),
  frontmatter: z.record(z.string(), z.unknown()),
  resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })),
});
const ListSchema = z.object({ skills: z.array(EntrySchema), ttlMs: z.number(), cacheScope: z.string() });
const GetSchema = z.object({ skill: EntrySchema, ttlMs: z.number(), cacheScope: z.string() });

/** A 2026-07-28 client talking to the Worker's fetch, with the key check answered the way tests/handler.ts does. */
async function withClient<T>(path: string, body: (client: Client) => Promise<T>, headers: Record<string, string> = {}): Promise<T> {
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const viaWorker: typeof fetch = (input, init) => {
    const request = new Request(input, init);
    request.headers.set('authorization', 'Bearer arc_sk_fixture');
    for (const [name, value] of Object.entries(headers)) request.headers.set(name, value);
    return worker.fetch(request, {}, ctx);
  };
  const client = new Client({ name: 'skills-test', version: '1' }, { versionNegotiation: { mode: 'auto' } });
  return withFetch(
    () => Response.json({ id: 'caller' }),
    async () => {
      await client.connect(new StreamableHTTPClientTransport(new URL(`https://mcp.arcmira.com${path}`), { fetch: viaWorker }));
      try {
        return await body(client);
      } finally {
        await client.close();
      }
    },
  );
}

/** One bare JSON-RPC message through the Worker's fetch, for a method the client refuses to send to a server that did not declare it. */
async function rawRpc(path: string, method: string, params: Record<string, unknown> = {}) {
  const request = new Request(`https://mcp.arcmira.com${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer arc_sk_fixture' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
  const text = await withFetch(() => Response.json({ id: 'caller' }), async () => (await worker.fetch(request, {}, ctx)).text());
  const data = text.split('\n').find((line) => line.startsWith('data:'));
  return JSON.parse(data ? data.slice(5) : text) as { result?: Record<string, unknown>; error?: { code: number } };
}

const listSkills = (client: Client) => client.request({ method: 'skills/list', params: {} }, ListSchema);

/** The frontmatter block of a SKILL.md: one `key: value` per line, a value starting with a quote read as JSON. */
function frontmatterOf(text: string): Record<string, unknown> {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  assert.ok(block, 'SKILL.md opens with a frontmatter block');
  return Object.fromEntries(
    block.split('\n').map((line) => {
      const [, key, value] = /^([\w-]+): (.*)$/.exec(line)!;
      return [key, value!.startsWith('"') ? JSON.parse(value!) : value];
    }),
  );
}

const sha256 = (text: string) => `sha256:${createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')}`;
const directories = readdirSync(SKILLS_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();

async function errorCodeOf(attempt: Promise<unknown>): Promise<number> {
  try {
    await attempt;
  } catch (error) {
    return (error as { code: number }).code;
  }
  assert.fail('the request succeeded');
}

describe('skills over MCP', () => {
  it('/mcp declares the skills extension and resources, and /mcp/apps neither', async () => {
    await withClient('/mcp', async (client) => {
      const capabilities = client.getServerCapabilities() as { resources?: unknown; extensions?: Record<string, unknown> };
      assert.ok(capabilities.resources, JSON.stringify(capabilities));
      assert.deepEqual(capabilities.extensions?.[EXTENSION], {});
    });
    await withClient('/mcp/apps', async (client) => {
      const capabilities = client.getServerCapabilities() as { resources?: unknown; extensions?: Record<string, unknown> };
      assert.equal(capabilities.resources, undefined);
      assert.equal(capabilities.extensions?.[EXTENSION], undefined);
    });
    assert.equal((await rawRpc('/mcp/apps', 'skills/list')).error?.code, METHOD_NOT_FOUND);
    assert.equal((await rawRpc('/mcp', 'skills/list')).error, undefined);
  });

  it('skills/list has one entry for each skill directory, with the frontmatter name the directory name', async () => {
    const list = await withClient('/mcp', listSkills);
    assert.ok(directories.length >= 11, directories.join(', '));
    assert.deepEqual(list.skills.map((entry) => entry.uri).sort(), directories.map((name) => `skill://${name}/SKILL.md`));
    for (const entry of list.skills) assert.equal(entry.frontmatter.name, entry.uri.slice('skill://'.length).split('/')[0], entry.uri);
    assert.deepEqual([list.ttlMs, list.cacheScope], [3_600_000, 'public']);
  });

  it('every manifest file reads back as the digest, the size and the file on disk', async () => {
    await withClient('/mcp', async (client) => {
      const { skills } = await listSkills(client);
      const seen: string[] = [];
      for (const entry of skills) {
        assert.equal(entry.resources[0]!.uri, entry.uri, 'SKILL.md comes first');
        for (const resource of entry.resources) {
          const { contents } = await client.readResource({ uri: resource.uri });
          assert.equal(contents.length, 1, resource.uri);
          const content = contents[0]!;
          assert.ok('text' in content, resource.uri);
          assert.equal(content.mimeType, 'text/markdown', resource.uri);
          assert.equal(sha256(content.text), resource.digest, resource.uri);
          assert.equal(Buffer.byteLength(content.text, 'utf8'), resource.size, resource.uri);
          assert.equal(content.text, readFileSync(join(SKILLS_DIR, resource.uri.slice('skill://'.length)), 'utf8'), resource.uri);
          seen.push(resource.uri.slice('skill://'.length));
        }
      }
      const onDisk = readdirSync(SKILLS_DIR, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.md'));
      assert.deepEqual(seen.sort(), onDisk.sort(), 'the manifests list every file under the skills directory');
    });
  });

  it('a file read is cacheable for an hour by any cache', async () => {
    const read = await withClient('/mcp', (client) =>
      client.request({ method: 'resources/read', params: { uri: 'skill://find-quotes/SKILL.md' } }, z.object({ ttlMs: z.number(), cacheScope: z.string() }).passthrough()),
    );
    assert.deepEqual([read.ttlMs, read.cacheScope], [3_600_000, 'public']);
  });

  it('an entry carries the frontmatter its served SKILL.md opens with', async () => {
    await withClient('/mcp', async (client) => {
      for (const entry of (await listSkills(client)).skills) {
        const { contents } = await client.readResource({ uri: entry.uri });
        assert.deepEqual(entry.frontmatter, frontmatterOf((contents[0] as { text: string }).text), entry.uri);
      }
    });
  });

  it('skills/get returns the listed entry, and -32602 for an unknown skill or file', async () => {
    await withClient('/mcp', async (client) => {
      const { skills } = await listSkills(client);
      const entry = skills.find((skill) => skill.uri === 'skill://find-quotes/SKILL.md')!;
      const got = await client.request({ method: 'skills/get', params: { uri: entry.uri } }, GetSchema);
      assert.deepEqual(got.skill, entry);
      assert.deepEqual([got.ttlMs, got.cacheScope], [3_600_000, 'public']);
      assert.equal(await errorCodeOf(client.request({ method: 'skills/get', params: { uri: 'skill://nope/SKILL.md' } }, GetSchema)), INVALID_PARAMS);
      assert.equal(await errorCodeOf(client.readResource({ uri: 'skill://find-quotes/references/nope.md' })), INVALID_PARAMS);
    });
  });

  it('resources/list names no skill file', async () => {
    await withClient('/mcp', async (client) => {
      const { resources } = await client.listResources();
      assert.deepEqual(resources.filter((resource) => resource.uri.startsWith('skill://')), []);
    });
  });

  it('no skill file holds the package version, so a release does not change a digest', async () => {
    await withClient('/mcp', async (client) => {
      for (const entry of (await listSkills(client)).skills) {
        for (const resource of entry.resources) {
          const { contents } = await client.readResource({ uri: resource.uri });
          assert.ok(!(contents[0] as { text: string }).text.includes(pkg.version), resource.uri);
        }
      }
    });
  });

  it('the Claude Code plugin, which loads the same skills from files, gets the tools and no skills', async () => {
    await withClient(
      '/mcp',
      async (client) => {
        const capabilities = client.getServerCapabilities() as { resources?: unknown; extensions?: Record<string, unknown> };
        assert.equal(capabilities.extensions?.[EXTENSION], undefined);
        assert.equal(capabilities.resources, undefined);
        assert.equal((await client.listTools()).tools.length, 6);
      },
      { [FILE_SKILLS_HEADER]: 'files' },
    );
  });

  it('the Claude Code plugin manifest replaces the plugin server with the same address plus the header', () => {
    const read = (file: string) => JSON.parse(readFileSync(join(import.meta.dirname, '../plugins/arcmira', file), 'utf8')) as { mcpServers: Record<string, { url: string; headers?: Record<string, string> }> };
    const shared = read('.mcp.json').mcpServers.arcmira!;
    const claude = read('.claude-plugin/plugin.json').mcpServers.arcmira!;
    assert.equal(claude.url, shared.url);
    assert.deepEqual(claude.headers, { [FILE_SKILLS_HEADER]: 'files' });
    assert.equal(shared.headers, undefined);
  });
});
