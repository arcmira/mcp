import { McpServer } from '@modelcontextprotocol/server';
import pkg from '../package.json' with { type: 'json' };
import { noKeyError, type ApiCall, type ApiClient, type ClientInfo } from './api.ts';
import { clientLabel, errorResult, withBuild, withRateLimit, type ToolResult } from './result.ts';
import type { Access, SandboxHost } from './sandbox.ts';
import { inputJsonSchema, memoizedStandardSchema } from './schema-cache.ts';
import { callId, inputState, outline, type Recorder } from './telemetry.ts';
import { APPS_TOOLS, RETIRED_TOOLS, SERVER_INSTRUCTIONS, TOOLS, retiredToolResult, type AnyToolSpec } from './tools.ts';
import { registerWeeklyJobs } from './prompts.ts';
import { registerSkills } from './mcp-skills.ts';

export const MCP_PATH = '/mcp';
export const APPS_PATH = '/mcp/apps';

export interface CompiledTool {
  readonly spec: AnyToolSpec;
  readonly config: {
    readonly title: string;
    readonly description: string;
    readonly inputSchema: AnyToolSpec['inputSchema'];
    readonly annotations: AnyToolSpec['annotations'] & { readonly title: string };
    readonly _meta: AnyToolSpec['_meta'];
  };
}

/** What one MCP path serves. `/mcp/apps` has no instructions: the approved ones name the program tools it leaves out. */
export interface Surface {
  path: string;
  tools: readonly AnyToolSpec[];
  readonly compiledTools: readonly CompiledTool[];
  readonly toolByName: ReadonlyMap<string, AnyToolSpec>;
  instructions?: string;
}

function compileSurface(path: string, tools: readonly AnyToolSpec[], instructions?: string): Surface {
  const compiledTools: CompiledTool[] = tools.map((spec) => ({
    spec,
    config: {
      title: spec.title,
      description: spec.description,
      inputSchema: memoizedStandardSchema(spec.inputSchema),
      annotations: { ...spec.annotations, title: spec.title },
      _meta: spec._meta,
    },
  }));
  return {
    path,
    tools,
    compiledTools,
    toolByName: new Map(tools.map((spec) => [spec.name, spec])),
    ...(instructions ? { instructions } : {}),
  };
}

export const SURFACES: ReadonlyMap<string, Surface> = new Map([
  [MCP_PATH, compileSurface(MCP_PATH, TOOLS, SERVER_INSTRUCTIONS)],
  [APPS_PATH, compileSurface(APPS_PATH, APPS_TOOLS)],
]);

/** Tool list entries for a surface, matching `@modelcontextprotocol/server`'s `tools/list` wire shape. */
export function listedToolsOf(surface: Surface): Array<Record<string, unknown>> {
  return surface.compiledTools.map(({ spec, config }) => ({
    name: spec.name,
    title: config.title,
    description: config.description,
    inputSchema: inputJsonSchema(spec.inputSchema),
    annotations: config.annotations,
    ...(config._meta ? { _meta: config._meta } : {}),
  }));
}

export interface Caller {
  /** A v1 client bound to one tool call, for the plain tools and the rate-limit meta. Null with no credential. */
  api: ((call: ApiCall) => ApiClient) | null;
  /**
   * The sandbox one tool call's program runs in; its outbound tags every upstream request with the
   * call and refuses every route outside the access allowlist. The access comes from the tool's
   * annotation: read for a tool annotated read-only, write for any other. Null under a deployment
   * without a Worker Loader binding.
   */
  sandbox: ((call: CallTag, access: Access) => SandboxHost) | null;
  /** Takes each finished call's record, with the call so its post carries the call's mark. Never awaited, and a throw is ignored. */
  record?: Recorder;
}

/** The tool call an upstream request belongs to, and the host that made it. */
export interface CallTag {
  id: string;
  tool: string;
  client: string | null;
}

/**
 * The header the Claude Code plugin sends with every request: its host already loads the same skills from the plugin's
 * files, so serving them over MCP too would list each one twice.
 */
export const FILE_SKILLS_HEADER = 'x-arcmira-skills';

function executionApiBuild(result: ToolResult): { has: true; value: string | null } | { has: false } {
  const exec = result._meta?.['arcmira.com/execution'];
  if (typeof exec !== 'object' || exec === null) return { has: false };
  const apiBuild = (exec as { api_build?: unknown }).api_build;
  if (apiBuild === null || typeof apiBuild === 'string') return { has: true, value: apiBuild };
  return { has: false };
}

/** Shared execution pipeline for one validated tool call, used by both `createServer` and the stateless HTTP fast path. */
export async function executeToolCall(
  tool: AnyToolSpec,
  validatedArgs: Record<string, unknown>,
  caller: Caller,
  deploy: string | null,
  clientVersion: ClientInfo | undefined,
): Promise<ToolResult> {
  const { intent, ...input } = validatedArgs;
  const started = Date.now();
  const client = clientLabel(clientVersion);
  const call: ApiCall = { id: callId(), tool: tool.name, client, readOnly: tool.annotations.readOnlyHint };
  const api = caller.api?.(call) ?? null;
  const sandbox = caller.sandbox;
  const raw =
    api === null
      ? errorResult(noKeyError())
      : withRateLimit(await tool.run(input, { call, api, sandbox: sandbox ? () => sandbox(call, call.readOnly ? 'read' : 'write') : null }), api.rateLimit());
  const execBuild = executionApiBuild(raw);
  const result = withBuild(raw, {
    server: pkg.version,
    deploy,
    api: execBuild.has ? execBuild.value : (api?.upstreamBuild() ?? null),
    client,
  });
  try {
    const execution = result._meta?.['arcmira.com/execution'] as { routes?: string[] } | undefined;
    caller.record?.(
      {
        call_id: call.id,
        tool: tool.name,
        intent: typeof intent === 'string' && intent.trim() ? intent.trim() : null,
        input: inputState(input),
        outline: outline(result),
        api_calls: [...(api?.routes() ?? []), ...(execution?.routes ?? [])],
        latency_ms: Date.now() - started,
        client: call.client,
        server_version: pkg.version,
        deploy,
      },
      call,
    );
  } catch {
    // Telemetry never changes what the host gets.
  }
  return result;
}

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

export function isRetiredTool(name: string): boolean {
  return Object.hasOwn(RETIRED_TOOLS, name);
}

export { retiredToolResult };
