import type { Owner } from './auth.ts';
import { clientLabel } from './result.ts';

/**
 * The requests a host sends before it can call a tool, and the ones that load a skill. A tool call has its own record;
 * these have none, so a host that connects, reads the tool list and never calls leaves no trace without them.
 */
const LOAD_EVENTS = { initialize: 'mcp_host_initialize', 'server/discover': 'mcp_host_discover', 'tools/list': 'mcp_host_tools_list' } as const;

/** Logged only for a request the server serves, so a refused one never counts as a skill load. */
const SKILL_EVENTS = { 'skills/list': 'mcp_host_skills_list', 'skills/get': 'mcp_host_skills_get', 'resources/read': 'mcp_host_skill_read' } as const;

/** Whether this request's server serves the skill request in a message. */
export type ServesSkill = (method: string, params: unknown) => boolean;

/** One log line: who loaded the server, with which host, on which release. */
export interface HostLoadLine extends Owner {
  event: (typeof LOAD_EVENTS)[keyof typeof LOAD_EVENTS] | (typeof SKILL_EVENTS)[keyof typeof SKILL_EVENTS];
  /** The host as `name/version`: its clientInfo on initialize or in a 2026-07-28 request's `_meta`, else the x-arcmira-client header. */
  client: string | null;
  /** The first product token of the request's user agent. Both lines of one host carry the same one. */
  agent: string | null;
  release: string;
  deploy: string | null;
  path: string;
  /** The source tag on the address the host connected to. */
  listing: string | null;
  /** The `skill://` address a skill read asked for. Absent on every other line. */
  uri?: string;
}

export type HostLoadContext = Omit<HostLoadLine, 'event' | 'uri'>;

/** The host's name and a skill address are the caller's own text, so a line keeps this much of each. */
const CLIENT_MAX = 120;

/** A 2026-07-28 request carries the host in its `_meta`; an initialize carries it in `clientInfo`. */
function clientOf(params: unknown): string | null {
  const { clientInfo, _meta } = typeof params === 'object' && params !== null ? (params as { clientInfo?: unknown; _meta?: Record<string, unknown> }) : {};
  const info = clientInfo ?? (typeof _meta === 'object' && _meta !== null ? _meta['io.modelcontextprotocol/clientInfo'] : null);
  if (typeof info !== 'object' || info === null) return null;
  const { name, version } = info as { name?: unknown; version?: unknown };
  if (typeof name !== 'string' || name === '') return null;
  return clientLabel({ name, ...(typeof version === 'string' ? { version } : {}) });
}

/** A line for each message in a request body that loads the server, or a skill the server serves, a JSON-RPC batch included. None for any other body. */
export function hostLoadLines(body: unknown, context: HostLoadContext, servesSkill: ServesSkill = () => false): HostLoadLine[] {
  const lines: HostLoadLine[] = [];
  for (const message of Array.isArray(body) ? body : [body]) {
    if (typeof message !== 'object' || message === null) continue;
    const { method, params } = message as { method?: unknown; params?: unknown };
    if (typeof method !== 'string') continue;
    const client = (clientOf(params) ?? context.client)?.slice(0, CLIENT_MAX) ?? null;
    if (Object.hasOwn(LOAD_EVENTS, method)) lines.push({ event: LOAD_EVENTS[method as keyof typeof LOAD_EVENTS], ...context, client });
    else if (Object.hasOwn(SKILL_EVENTS, method) && servesSkill(method, params)) {
      const event = SKILL_EVENTS[method as keyof typeof SKILL_EVENTS];
      const uri = (params as { uri?: string }).uri;
      lines.push({ event, ...context, client, ...(method === 'resources/read' && uri ? { uri: uri.slice(0, CLIENT_MAX) } : {}) });
    }
  }
  return lines;
}
