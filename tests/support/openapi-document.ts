import { RequestLimitProfile } from '../../packages/core-api/src/plugins/route-access';
import { readFileSync } from 'fs';
import { AccessRole } from '../../packages/core-api/src/plugins/route-access';
import { join } from 'path';
import { z } from 'zod';

/**
 * The generated OpenAPI document, parsed rather than cast (#2935): the route table, the path id
 * checks and the contract shape tests walk it, and `JSON.parse(...) as Spec` let a test read a
 * field the document does not have. Only the parts those tests read are kept; other keys are
 * dropped by the parse.
 */

/** A JSON Schema node, as far as the tests walk one. */
export interface JsonSchema {
  $ref?: string;
  type?: string | string[];
  enum?: readonly unknown[];
  const?: unknown;
  format?: string;
  pattern?: string;
  minLength?: number;
  minimum?: number;
  minItems?: number;
  items?: JsonSchema;
  properties?: Record<string, JsonSchema>;
  required?: readonly string[];
  anyOf?: readonly JsonSchema[];
  oneOf?: readonly JsonSchema[];
  allOf?: readonly JsonSchema[];
}

const JsonSchemaSchema: z.ZodType<JsonSchema> = z.lazy(() => z.object({
  $ref: z.string().optional(),
  type: z.union([z.string(), z.array(z.string())]).optional(),
  enum: z.array(z.unknown()).optional(),
  const: z.unknown().optional(),
  format: z.string().optional(),
  pattern: z.string().optional(),
  minLength: z.number().optional(),
  minimum: z.number().optional(),
  minItems: z.number().optional(),
  items: JsonSchemaSchema.optional(),
  properties: z.record(z.string(), JsonSchemaSchema).optional(),
  required: z.array(z.string()).optional(),
  anyOf: z.array(JsonSchemaSchema).optional(),
  oneOf: z.array(JsonSchemaSchema).optional(),
  allOf: z.array(JsonSchemaSchema).optional(),
}));

const ContentSchema = z.record(z.string(), z.object({ schema: JsonSchemaSchema.optional() }));

const ParameterSchema = z.object({
  in: z.string(),
  name: z.string(),
  required: z.boolean().optional(),
  schema: JsonSchemaSchema.optional(),
});
export type OpenApiParameter = z.infer<typeof ParameterSchema>;

const OperationSchema = z.object({
  // `/health` names none.
  operationId: z.string().optional(),
  // #4017 — the refusals a route states in words (its championship year is closing or settled).
  description: z.string().optional(),
  parameters: z.array(ParameterSchema).optional(),
  requestBody: z.object({ content: ContentSchema.optional() }).optional(),
  responses: z.record(z.string(), z.object({ content: ContentSchema.optional() })).optional(),
  security: z.array(z.record(z.string(), z.array(z.string()))).optional(),
  // #3161 — every role that may call the operation, as the auth guard documents it.
  'x-roles': z.array(z.enum(AccessRole)),
  // #3227 — the request limit the operation's route was given, as the request-limit plugin documents it.
  'x-rate-limit': z.object({ profile: z.enum(RequestLimitProfile), per: z.enum(['user', 'address']) }),
  // #3274 — set on a POST its route declares changes nothing: the route table counts it as a read.
  'x-changes-nothing': z.literal(true).optional(),
});
export type OpenApiOperation = z.infer<typeof OperationSchema>;

export const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

const PathItemSchema = z.object({
  get: OperationSchema.optional(),
  post: OperationSchema.optional(),
  put: OperationSchema.optional(),
  patch: OperationSchema.optional(),
  delete: OperationSchema.optional(),
});

const OpenApiDocumentSchema = z.object({
  paths: z.record(z.string(), PathItemSchema),
  components: z.object({ schemas: z.record(z.string(), JsonSchemaSchema) }),
});
export type OpenApiDocument = z.infer<typeof OpenApiDocumentSchema>;

/** The generated document's text, for a test that compares it as written. */
export function readOpenApiText(): string {
  return readFileSync(join(__dirname, '../../packages/contract/generated/openapi.json'), 'utf8');
}

/** The generated OpenAPI document, parsed. */
export function readOpenApiDocument(): OpenApiDocument {
  return OpenApiDocumentSchema.parse(JSON.parse(readOpenApiText()));
}
