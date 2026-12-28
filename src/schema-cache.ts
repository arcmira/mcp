import * as z from 'zod/v4';

type StandardSchema = {
  '~standard': {
    version: 1;
    vendor: string;
    validate: (value: unknown) => unknown;
    jsonSchema: {
      input: (options: { target: string }) => Record<string, unknown>;
      output: (options: { target: string }) => Record<string, unknown>;
    };
  };
};

const jsonSchemaCache = new WeakMap<object, Map<string, Record<string, unknown>>>();

/**
 * Returns the draft-2020-12 input JSON Schema for a Zod schema, computed once and cached.
 * Matches `@modelcontextprotocol/server`'s `standardSchemaToJsonSchema(schema, 'input')`.
 */
export function inputJsonSchema(schema: z.ZodType, target = 'draft-2020-12'): Record<string, unknown> {
  let byTarget = jsonSchemaCache.get(schema);
  if (byTarget === undefined) {
    byTarget = new Map();
    jsonSchemaCache.set(schema, byTarget);
  }
  let cached = byTarget.get(target);
  if (cached === undefined) {
    const std = (schema as unknown as StandardSchema)['~standard'];
    const raw = std?.jsonSchema ? std.jsonSchema.input({ target }) : (z.toJSONSchema(schema, { target: target as never, io: 'input' }) as Record<string, unknown>);
    cached = raw.type === undefined ? { type: 'object', ...raw } : raw;
    byTarget.set(target, cached);
  }
  return cached;
}

/**
 * Wraps a static Zod object schema so `@modelcontextprotocol/server` reuses its cached JSON Schema
 * across `registerTool`, `registerPrompt`, and `tools/list` instead of running `z.toJSONSchema` on every request.
 */
export function memoizedStandardSchema<Schema extends z.ZodObject<z.ZodRawShape>>(schema: Schema): Schema {
  const std = (schema as unknown as StandardSchema)['~standard'];
  return {
    '~standard': {
      version: std.version,
      vendor: std.vendor,
      validate: std.validate,
      jsonSchema: {
        input(options: { target: string }) {
          return inputJsonSchema(schema, options.target);
        },
        output(options: { target: string }) {
          return std.jsonSchema.output(options);
        },
      },
    },
  } as unknown as Schema;
}
