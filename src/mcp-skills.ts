import * as z from 'zod/v4';
import { ProtocolError, ProtocolErrorCode, ResourceTemplate, type McpServer } from '@modelcontextprotocol/server';
import {
  SKILLS_CACHE,
  SKILLS_EXTENSION,
  SKILL_SCHEME,
  skillEntries,
  skillEntryByUri,
  skillFileByUri,
} from './mcp-skills-data.ts';

export {
  SKILLS,
  SKILLS_CACHE,
  SKILLS_EXTENSION,
  SKILL_SCHEME,
  entryOf,
  servesSkillRequest,
  skillEntries,
  skillEntryByUri,
  skillFileByUri,
  skillUri,
  type SkillEntry,
} from './mcp-skills-data.ts';

function makeListParams() {
  return { params: z.object({ cursor: z.string().optional() }).passthrough() };
}
function makeGetParams() {
  return { params: z.object({ uri: z.string() }).passthrough() };
}

let skillsListParams: ReturnType<typeof makeListParams> | null = null;
let skillsGetParams: ReturnType<typeof makeGetParams> | null = null;
let skillResourceTemplate: ResourceTemplate | null = null;
let skillsListResponse: { skills: ReturnType<typeof skillEntries>; ttlMs: number; cacheScope: 'public' } | null = null;
const SKILL_RESOURCE_META = { mimeType: 'text/markdown', cacheHint: SKILLS_CACHE } as const;

const invalid = (message: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);

/** Serves the plugin's skills as `skill://<name>/...` resources, found through `skills/list` and `skills/get` (the MCP skills extension). */
export function registerSkills(server: McpServer): void {
  server.server.registerCapabilities({ resources: {}, extensions: { [SKILLS_EXTENSION]: {} } });
  const listParams = (skillsListParams ??= makeListParams());
  const getParams = (skillsGetParams ??= makeGetParams());
  const listResp = (skillsListResponse ??= { skills: skillEntries(), ...SKILLS_CACHE });
  const template = (skillResourceTemplate ??= new ResourceTemplate(`${SKILL_SCHEME}{skill}/{+path}`, { list: undefined }));
  server.server.setRequestHandler('skills/list', listParams, () => listResp);
  server.server.setRequestHandler('skills/get', getParams, ({ uri }) => {
    const skill = skillEntryByUri().get(uri);
    if (!skill) throw invalid(`Unknown skill ${uri}`);
    return { skill, ...SKILLS_CACHE };
  });
  // No list callback: the files are found through skills/list and stay out of resources/list.
  server.registerResource(
    'skills',
    template,
    SKILL_RESOURCE_META,
    (uri) => {
      const file = skillFileByUri().get(uri.href);
      if (!file) throw invalid(`Unknown skill file ${uri.href}`);
      return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: file.text }] };
    },
  );
}
