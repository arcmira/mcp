import { z } from 'zod';
import { ProtocolError, ProtocolErrorCode, ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
import bundleJson from './generated/mcp-skills.json' with { type: 'json' };
import type { BundledFile, BundledSkill } from './skill-bundle.ts';

export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills';
export const SKILL_SCHEME = 'skill://';

/** The skills never change inside a deployment, and a changed file changes its digest. */
const CACHE = { ttlMs: 3_600_000, cacheScope: 'public' } as const;

const BundleSchema = z.array(
  z.object({
    name: z.string(),
    frontmatter: z.record(z.string(), z.unknown()),
    files: z.array(z.object({ path: z.string(), text: z.string(), digest: z.string(), size: z.number() })).min(1),
  }),
);

export interface SkillEntry {
  uri: string;
  frontmatter: Record<string, unknown>;
  resources: Array<{ uri: string; digest: string; size: number }>;
}

export const skillUri = (name: string, path: string): string => `${SKILL_SCHEME}${name}/${path}`;

export function entryOf(skill: BundledSkill): SkillEntry {
  return {
    uri: skillUri(skill.name, 'SKILL.md'),
    frontmatter: skill.frontmatter,
    resources: skill.files.map(({ path, digest, size }) => ({ uri: skillUri(skill.name, path), digest, size })),
  };
}

export const SKILLS: readonly BundledSkill[] = BundleSchema.parse(bundleJson);
const ENTRIES: readonly SkillEntry[] = SKILLS.map(entryOf);
const ENTRY_BY_URI = new Map(ENTRIES.map((entry) => [entry.uri, entry]));
const FILE_BY_URI = new Map<string, BundledFile>(SKILLS.flatMap((skill) => skill.files.map((file): [string, BundledFile] => [skillUri(skill.name, file.path), file])));

/** Whether the skills server answers this message with a result, not an error: the host-load log counts only those. */
export function servesSkillRequest(method: string, params: unknown): boolean {
  if (method === 'skills/list') return true;
  const uri = typeof params === 'object' && params !== null ? (params as { uri?: unknown }).uri : undefined;
  if (typeof uri !== 'string') return false;
  return method === 'skills/get' ? ENTRY_BY_URI.has(uri) : method === 'resources/read' && FILE_BY_URI.has(uri);
}

const invalid = (message: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);

/** Serves the plugin's skills as `skill://<name>/...` resources, found through `skills/list` and `skills/get` (the MCP skills extension). */
export function registerSkills(server: McpServer): void {
  server.server.registerCapabilities({ resources: {}, extensions: { [SKILLS_EXTENSION]: {} } });
  server.server.setRequestHandler('skills/list', { params: z.object({ cursor: z.string().optional() }).passthrough() }, () => ({ skills: ENTRIES, ...CACHE }));
  server.server.setRequestHandler('skills/get', { params: z.object({ uri: z.string() }).passthrough() }, ({ uri }) => {
    const skill = ENTRY_BY_URI.get(uri);
    if (!skill) throw invalid(`Unknown skill ${uri}`);
    return { skill, ...CACHE };
  });
  // No list callback: the files are found through skills/list and stay out of resources/list.
  server.registerResource(
    'skills',
    new ResourceTemplate(`${SKILL_SCHEME}{skill}/{+path}`, { list: undefined }),
    { mimeType: 'text/markdown', cacheHint: CACHE },
    (uri) => {
      const file = FILE_BY_URI.get(uri.href);
      if (!file) throw invalid(`Unknown skill file ${uri.href}`);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: file.text }] };
    },
  );
}
