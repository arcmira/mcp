/** The largest POST body an MCP endpoint accepts, in bytes. */
export const BODY_LIMIT = 1024 * 1024;

/** The answer to a POST whose body is over the limit, in the shape of the server's other refusals. */
export function tooLarge(): Response {
  return Response.json(
    {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32000,
        message: `The request body is over the limit of ${BODY_LIMIT} bytes.`,
        data: { code: 'request_too_large', limit_bytes: BODY_LIMIT },
      },
    },
    { status: 413, headers: { 'Access-Control-Allow-Origin': '*' } },
  );
}

/** True when the request states a body length over the limit. Such a request is refused before any of its body is read. */
export function declaresTooLarge(request: Request): boolean {
  const declared = request.headers.get('content-length');
  return declared !== null && Number(declared) > BODY_LIMIT;
}

export interface Counted {
  /** The same request, with its body behind the counter. */
  request: Request;
  /** True once the body has passed the limit. */
  over: () => boolean;
}

/**
 * The request with its body behind a byte counter, for a body that states no length or a wrong one. Past the limit the
 * counter ends the body with an error and stops reading the caller, so no reader of this request or of a copy of it is
 * handed more than the limit. The counter itself takes the one piece that passes the limit, whatever its size.
 */
export function counted(request: Request): Counted {
  if (request.body === null) return { request, over: () => false };
  let seen = 0;
  let over = false;
  const body = request.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > BODY_LIMIT) {
          over = true;
          controller.error(new Error('The request body is over the limit.'));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  // Node needs duplex for a stream body. workerd takes the stream as it is.
  const init: RequestInit & { duplex: 'half' } = { body, duplex: 'half' };
  return { request: new Request(request, init), over: () => over };
}

const UTF8 = new TextDecoder();

export type BoundedBody = { over: true } | { over: false; text: string };

/**
 * Reads a request body once up to the specified byte limit without a TransformStream or Request clone.
 * Cancels the underlying reader as soon as a chunk pushes the byte total past the limit.
 */
export async function readBodyBounded(request: Request, limit = BODY_LIMIT): Promise<BoundedBody> {
  const body = request.body;
  if (body === null) return { over: false, text: '' };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let seen = 0;
  for (;;) {
    const next = await reader.read();
    if (next.done) break;
    const chunk = next.value;
    seen += chunk.byteLength;
    if (seen > limit) {
      await reader.cancel().catch(() => undefined);
      return { over: true };
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return { over: false, text: '' };
  if (chunks.length === 1) return { over: false, text: UTF8.decode(chunks[0]!) };
  const bytes = new Uint8Array(seen);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { over: false, text: UTF8.decode(bytes) };
}
