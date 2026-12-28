/**
 * Zero-dependency MCP protocol constants and HTTP header validators matching
 * `@modelcontextprotocol/server`, keeping the stateless Worker hot path free of
 * eager SDK evaluation on cold startup.
 */

export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
] as const;

export const PROTOCOL_VERSION_META_KEY = 'io.modelcontextprotocol/protocolVersion';
export const CLIENT_CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities';
export const CLIENT_INFO_META_KEY = 'io.modelcontextprotocol/clientInfo';
export const LOG_LEVEL_META_KEY = 'io.modelcontextprotocol/logLevel';
export const SERVER_INFO_META_KEY = 'io.modelcontextprotocol/serverInfo';

export const LOCALHOST_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'] as const;

export function isJsonContentType(header: string | null): boolean {
  if (!header) return false;
  if (header === 'application/json') return true;
  const semi = header.indexOf(';');
  const essence = (semi >= 0 ? header.slice(0, semi) : header).trim().toLowerCase();
  if (essence !== 'application/json') return false;
  if (semi >= 0 && header.indexOf(',', semi) >= 0) return false;
  return true;
}

export function hostHeaderValidationResponse(request: Request, allowedHostnames: readonly string[]): Response | undefined {
  const hostHeader = request.headers.get('host');
  let message: string | null = null;
  if (!hostHeader) {
    message = 'Missing Host header';
  } else {
    let hostname = '';
    try {
      hostname = new URL(`http://${hostHeader}`).hostname;
    } catch {
      message = `Invalid Host header: ${hostHeader}`;
    }
    if (message === null && !allowedHostnames.includes(hostname)) {
      message = `Invalid Host: ${hostname}`;
    }
  }
  if (message === null) return undefined;
  return Response.json(
    { jsonrpc: '2.0', error: { code: -32000, message }, id: null },
    { status: 403, headers: { 'Content-Type': 'application/json' } },
  );
}

export function originValidationResponse(request: Request, allowedOriginHostnames: readonly string[]): Response | undefined {
  const originHeader = request.headers.get('origin');
  if (originHeader === null || originHeader === '') return undefined;
  let message: string | null = null;
  let hostname = '';
  try {
    hostname = new URL(originHeader).hostname;
    if (hostname === '') message = `Invalid Origin header: ${originHeader}`;
  } catch {
    message = `Invalid Origin header: ${originHeader}`;
  }
  if (message === null && !allowedOriginHostnames.includes(hostname)) {
    message = `Invalid Origin: ${hostname}`;
  }
  if (message === null) return undefined;
  return Response.json(
    { jsonrpc: '2.0', error: { code: -32000, message }, id: null },
    { status: 403, headers: { 'Content-Type': 'application/json' } },
  );
}
