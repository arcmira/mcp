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

let cachedEntries: readonly SkillEntry[] | null = null;
let cachedEntryByUri: Map<string, SkillEntry> | null = null;
let cachedFileByUri: Map<string, BundledFile> | null = null;

export function skillEntries(): readonly SkillEntry[] {
  return (cachedEntries ??= SKILLS.map(entryOf));
}

export function skillEntryByUri(): ReadonlyMap<string, SkillEntry> {
  if (cachedEntryByUri === null) {
    const map = new Map<string, SkillEntry>();
    for (const entry of skillEntries()) map.set(entry.uri, entry);
    cachedEntryByUri = map;
  }
  return cachedEntryByUri;
}

export function skillFileByUri(): ReadonlyMap<string, BundledFile> {
  if (cachedFileByUri === null) {
    const map = new Map<string, BundledFile>();
    for (const skill of SKILLS) {
      for (const file of skill.files) map.set(skillUri(skill.name, file.path), file);
    }
    cachedFileByUri = map;
  }
  return cachedFileByUri;
}

/** Whether the skills server answers this message with a result, not an error: the host-load log counts only those. */
export function servesSkillRequest(method: string, params: unknown): boolean {
  if (method === 'skills/list') return true;
  const uri = typeof params === 'object' && params !== null ? (params as { uri?: unknown }).uri : undefined;
  if (typeof uri !== 'string') return false;
  return method === 'skills/get' ? skillEntryByUri().has(uri) : method === 'resources/read' && skillFileByUri().has(uri);
}
