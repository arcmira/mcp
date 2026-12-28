import { z } from 'zod';
import { ProtocolError, ProtocolErrorCode, ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
import bundleJson from './generated/mcp-skills.json' with { type: 'json' };
import type { BundledFile, BundledSkill } from './skill-bundle.ts';

export const SKILLS_EXTENSION = 'io.modelcontextprotocol/skills';
export const SKILL_SCHEME = 'skill://';

/** The skills never change inside a deployment, and a changed file changes its digest. */
export const SKILLS_CACHE = { ttlMs: 3_600_000, cacheScope: 'public' } as const;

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

// Generated at build time by scripts/build-skill.ts and verified by skill:check + tests/mcp-skills.test.ts.
export const SKILLS: readonly BundledSkill[] = bundleJson as unknown as readonly BundledSkill[];
export const SKILL_ENTRIES: readonly SkillEntry[] = SKILLS.map(entryOf);
export const SKILL_ENTRY_BY_URI = new Map(SKILL_ENTRIES.map((entry) => [entry.uri, entry]));
export const SKILL_FILE_BY_URI = new Map<string, BundledFile>(
  SKILLS.flatMap((skill) => skill.files.map((file): [string, BundledFile] => [skillUri(skill.name, file.path), file])),
);

const SKILLS_LIST_PARAMS = { params: z.object({ cursor: z.string().optional() }).passthrough() };
const SKILLS_GET_PARAMS = { params: z.object({ uri: z.string() }).passthrough() };
const SKILL_RESOURCE_TEMPLATE = new ResourceTemplate(`${SKILL_SCHEME}{skill}/{+path}`, { list: undefined });
const SKILL_RESOURCE_META = { mimeType: 'text/markdown', cacheHint: SKILLS_CACHE } as const;
const SKILLS_LIST_RESPONSE = { skills: SKILL_ENTRIES, ...SKILLS_CACHE };

/** Whether the skills server answers this message with a result, not an error: the host-load log counts only those. */
export function servesSkillRequest(method: string, params: unknown): boolean {
  if (method === 'skills/list') return true;
  const uri = typeof params === 'object' && params !== null ? (params as { uri?: unknown }).uri : undefined;
  if (typeof uri !== 'string') return false;
  return method === 'skills/get' ? SKILL_ENTRY_BY_URI.has(uri) : method === 'resources/read' && SKILL_FILE_BY_URI.has(uri);
}

const invalid = (message: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);

/** Serves the plugin's skills as `skill://<name>/...` resources, found through `skills/list` and `skills/get` (the MCP skills extension). */
export function registerSkills(server: McpServer): void {
  server.server.registerCapabilities({ resources: {}, extensions: { [SKILLS_EXTENSION]: {} } });
  server.server.setRequestHandler('skills/list', SKILLS_LIST_PARAMS, () => SKILLS_LIST_RESPONSE);
  server.server.setRequestHandler('skills/get', SKILLS_GET_PARAMS, ({ uri }) => {
    const skill = SKILL_ENTRY_BY_URI.get(uri);
    if (!skill) throw invalid(`Unknown skill ${uri}`);
    return { skill, ...SKILLS_CACHE };
  });
  // No list callback: the files are found through skills/list and stay out of resources/list.
  server.registerResource(
    'skills',
    SKILL_RESOURCE_TEMPLATE,
    SKILL_RESOURCE_META,
    (uri) => {
      const file = SKILL_FILE_BY_URI.get(uri.href);
      if (!file) throw invalid(`Unknown skill file ${uri.href}`);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: file.text }] };
    },
  );
}
