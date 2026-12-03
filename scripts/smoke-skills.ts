/**
 * The skills over MCP, as a deployed server serves them.
 *
 *   ARCMIRA_KEY=arc_sk_... node --experimental-strip-types scripts/smoke-skills.ts [mcp-url]
 *
 * Run it after a deploy. It fails when the server does not serve exactly the skills in this checkout, when a file's
 * digest or size is wrong, when an unknown skill or file is not an invalid-params error, when the Claude Code plugin's
 * header or `/mcp/apps` gets skills, or when a client on an older protocol sees other tools than this checkout's. It
 * makes no API call that costs anything, prints one line per check, and never prints the key. Exit 1 on any failure.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import pkg from '../package.json' with { type: 'json' };
import { SKILLS, SKILLS_EXTENSION, entryOf } from '../src/mcp-skills.ts';
import { APPS_PATH, FILE_SKILLS_HEADER } from '../src/server.ts';
import { TOOLS } from '../src/tools.ts';

const url = new URL(process.argv[2] ?? 'https://mcp.arcmira.com/mcp');
const key = process.env.ARCMIRA_KEY ?? '';
if (!key) {
  console.error('Set ARCMIRA_KEY to an Arcmira account key.');
  process.exit(2);
}

const INVALID_PARAMS = -32602;
const Entry = z.object({ uri: z.string(), frontmatter: z.record(z.string(), z.unknown()), resources: z.array(z.object({ uri: z.string(), digest: z.string(), size: z.number() })) });
const List = z.object({ skills: z.array(Entry), ttlMs: z.number(), cacheScope: z.string() });
const Get = z.object({ skill: Entry });

let failed = false;
function check(label: string, ok: boolean, detail = ''): void {
  if (!ok) failed = true;
  console.log(`${(ok ? 'ok' : 'FAIL').padEnd(5)} ${label}${detail ? `  ${detail}` : ''}`);
}

async function connect(path: string, headers: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: 'arcmira-skills-smoke', version: pkg.version }, { versionNegotiation: { mode: 'auto' } });
  const target = new URL(path, url);
  await client.connect(new StreamableHTTPClientTransport(target, { requestInit: { headers: { authorization: `Bearer ${key}`, ...headers } } }));
  return client;
}

async function errorCodeOf(attempt: Promise<unknown>): Promise<number | null> {
  try {
    await attempt;
    return null;
  } catch (error) {
    return (error as { code?: number }).code ?? null;
  }
}

const sha256 = (text: string) => `sha256:${createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')}`;
const extensionsOf = (client: Client) => (client.getServerCapabilities() as { extensions?: Record<string, unknown>; resources?: unknown } | undefined) ?? {};

// The skills a 2026-07-28 host gets.
const client = await connect(url.pathname);
check('declares the skills extension', extensionsOf(client).extensions?.[SKILLS_EXTENSION] !== undefined, `protocol ${client.getNegotiatedProtocolVersion?.() ?? '?'}`);
const list = await client.request({ method: 'skills/list', params: {} }, List);
const expected = SKILLS.map(entryOf).sort((a, b) => a.uri.localeCompare(b.uri));
const served = [...list.skills].sort((a, b) => a.uri.localeCompare(b.uri));
check('skills/list matches this checkout', JSON.stringify(served) === JSON.stringify(expected), `${served.length} served, ${expected.length} here`);
check('skills/list is cacheable for an hour', list.ttlMs === 3_600_000 && list.cacheScope === 'public', `ttlMs ${list.ttlMs}, ${list.cacheScope}`);

let files = 0;
let bad: string[] = [];
for (const entry of served) {
  for (const resource of entry.resources) {
    files += 1;
    const content = (await client.readResource({ uri: resource.uri })).contents[0] as { text?: string; mimeType?: string } | undefined;
    const text = content?.text;
    if (text === undefined || content?.mimeType !== 'text/markdown' || sha256(text) !== resource.digest || Buffer.byteLength(text, 'utf8') !== resource.size) bad.push(resource.uri);
  }
}
check('every file reads back as its digest and size', bad.length === 0, bad.length ? bad.join(', ') : `${files} files`);

bad = [];
for (const entry of served) {
  const got = await client.request({ method: 'skills/get', params: { uri: entry.uri } }, Get);
  if (JSON.stringify(got.skill) !== JSON.stringify(entry)) bad.push(entry.uri);
}
check('skills/get returns each listed entry', bad.length === 0, bad.join(', '));
check('an unknown skill is invalid params', (await errorCodeOf(client.request({ method: 'skills/get', params: { uri: 'skill://no-such-skill/SKILL.md' } }, Get))) === INVALID_PARAMS);
check('an unknown file is invalid params', (await errorCodeOf(client.readResource({ uri: `${expected[0]!.uri.replace('SKILL.md', '')}references/no-such-file.md` }))) === INVALID_PARAMS);
const { resources } = await client.listResources();
check('resources/list names no skill file', !resources.some((resource) => resource.uri.startsWith('skill://')));
const toolNames = (await client.listTools()).tools.map((tool) => tool.name).sort();
const expectedTools = TOOLS.map((tool) => tool.name).sort();
check('tools/list is this checkout\'s tools', toolNames.join() === expectedTools.join(), toolNames.join(', '));
await client.close();

// The Claude Code plugin loads the same skills from its files, so its header gets tools only.
const plugin = await connect(url.pathname, { [FILE_SKILLS_HEADER]: 'files' });
const pluginCapabilities = extensionsOf(plugin);
check('the plugin header gets no skills', pluginCapabilities.extensions?.[SKILLS_EXTENSION] === undefined && pluginCapabilities.resources === undefined);
check('the plugin header gets the same tools', (await plugin.listTools()).tools.map((tool) => tool.name).sort().join() === expectedTools.join());
await plugin.close();

// The apps surface serves no skills.
const apps = await connect(APPS_PATH);
check('/mcp/apps declares no skills', extensionsOf(apps).extensions?.[SKILLS_EXTENSION] === undefined && extensionsOf(apps).resources === undefined);
await apps.close();

// A host on an older protocol (most hosts today) gets the same tools. It also sees the extension in its capabilities,
// a key an older client ignores.
for (const version of ['2025-06-18', '2025-11-25']) {
  const post = async (method: string, params: Record<string, unknown>) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}`, 'mcp-protocol-version': version },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const text = await response.text();
    const data = text.split('\n').filter((line) => line.startsWith('data:')).at(-1);
    return JSON.parse(data ? data.slice(5) : text) as { result?: { protocolVersion?: string; tools?: Array<{ name: string }> } };
  };
  const init = await post('initialize', { protocolVersion: version, capabilities: {}, clientInfo: { name: 'arcmira-skills-smoke', version: pkg.version } });
  const tools = (await post('tools/list', {})).result?.tools?.map((tool) => tool.name).sort() ?? [];
  check(`${version} host: same tools`, init.result?.protocolVersion === version && tools.join() === expectedTools.join(), tools.join(', '));
}

process.exit(failed ? 1 : 0);
