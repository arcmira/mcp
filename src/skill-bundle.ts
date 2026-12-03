import { createHash } from 'node:crypto';

/** One file of a skill, as `resources/read` returns it: `digest` and `size` are of the UTF-8 bytes of `text`. */
export interface BundledFile {
  /** Relative to the skill directory, such as `SKILL.md` or `references/monitor.md`. */
  path: string;
  text: string;
  digest: string;
  size: number;
}

export interface BundledSkill {
  name: string;
  frontmatter: Record<string, unknown>;
  /** SKILL.md first, then its reference files. */
  files: BundledFile[];
}

export function bundledFile(path: string, text: string): BundledFile {
  const bytes = Buffer.from(text, 'utf8');
  return { path, text, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`, size: bytes.length };
}
