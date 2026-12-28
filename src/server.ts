import { McpServer } from '@modelcontextprotocol/server';
import pkg from '../package.json' with { type: 'json' };
import { registerSkills } from './mcp-skills.ts';
import { registerWeeklyJobs } from './prompts.ts';
import { MCP_PATH, SURFACES, executeToolCall, type Caller, type Surface } from './surface-runtime.ts';

export {
  APPS_PATH,
  FILE_SKILLS_HEADER,
  MCP_PATH,
  SURFACES,
  executeToolCall,
  isRetiredTool,
  listedToolsOf,
  retiredToolResult,
  type CallTag,
  type Caller,
  type CompiledTool,
  type Surface,
} from './surface-runtime.ts';

const SERVER_INFO = { name: 'arcmira', version: pkg.version } as const;

/**
 * One server per request. Tools close over the caller's credential, so nothing about a caller
 * outlives its request. `deploy` is this Worker's version id, null under local dev.
 */
export function createServer(caller: Caller, deploy: string | null = null, surface: Surface = SURFACES.get(MCP_PATH)!, serveSkills = true): McpServer {
  const server = new McpServer(SERVER_INFO, surface.instructions ? { instructions: surface.instructions } : {});
  for (const { spec, config } of surface.compiledTools) {
    server.registerTool(spec.name, config, (args) => executeToolCall(spec, args, caller, deploy, server.server.getClientVersion()));
  }
  if (surface.path === MCP_PATH) {
    registerWeeklyJobs(server);
    if (serveSkills) registerSkills(server);
  }
  return server;
}
