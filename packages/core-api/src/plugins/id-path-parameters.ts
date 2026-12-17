/**
 * Every id in a route path is a UUID, checked before the route runs (#2863).
 *
 * A path parameter named `id` or `…Id` names a row by its primary key, and every row's key is a
 * UUID (the Prisma schema's `@db.Uuid` ids). A route that left the parameter untyped let any
 * string reach Prisma, which threw "Error creating UUID" and the route answered 500. This plugin's
 * route hook gives each such parameter `format: uuid` in the route's params schema, so Fastify
 * answers 400 FST_ERR_VALIDATION, naming the parameter, before any hook or query, and the
 * published API says what the route takes.
 *
 * A route that declares the parameter with a shape of its own (a `format`, `pattern` or `enum`,
 * such as `userId`, which also takes `me`) keeps it, and a params schema given by reference is
 * left as it is. `scripts/check-openapi-id-path-parameters.mjs` holds the published API to the
 * rule, so such a shape is listed there with its reason.
 *
 * Registered once at the root, before every module, so its route hook sees every route.
 */
import fp from 'fastify-plugin';
import type { FastifyInstance, RouteOptions } from 'fastify';

/**
 * The one id path parameter that takes something besides a UUID: the user routes' `:userId` is
 * `me` (the caller) or a user id. The users module declares it and the OpenAPI check lists it,
 * both from here, so the two cannot drift.
 */
export const ME_OR_USER_ID_PATTERN = '^(me|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$';

/** Whether a path parameter of this name is a row's id, and so a UUID. */
export function isIdPathParameter(name: string): boolean {
  return name === 'id' || name.endsWith('Id');
}

/** The parameter names in a Fastify route path: `/leagues/:id/squads/:squadId` → `id`, `squadId`. */
function pathParameterNames(url: string): string[] {
  return [...url.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].flatMap(([, name]) => (name === undefined ? [] : [name]));
}

/** The parts of a JSON schema this hook reads; the rest is kept as given. */
type JsonSchema = {
  type?: unknown;
  format?: unknown;
  pattern?: unknown;
  enum?: unknown;
  const?: unknown;
  $ref?: unknown;
  properties?: Partial<Record<string, JsonSchema>>;
  required?: string[];
  [keyword: string]: unknown;
};

const UUID = { type: 'string', format: 'uuid' } as const;

/** A parameter schema that already says what the value looks like. */
function hasOwnShape(schema: JsonSchema): boolean {
  return schema.format !== undefined || schema.pattern !== undefined || schema.enum !== undefined || schema.const !== undefined;
}

/**
 * The params schema with every id parameter a UUID, or `undefined` when nothing changes. A new
 * object, never a write into the old one: modules share params schemas between routes.
 */
function withUuidIdParameters(params: JsonSchema | undefined, names: readonly string[]): JsonSchema | undefined {
  const ids = names.filter(isIdPathParameter);
  if (ids.length === 0) return undefined;
  if (params !== undefined && (params.$ref !== undefined || (params.type !== undefined && params.type !== 'object'))) return undefined;
  const properties = params?.properties ?? {};
  const added = ids.filter((name) => { const declared = properties[name]; return declared === undefined || !hasOwnShape(declared); });
  if (added.length === 0) return undefined;
  // Every path parameter stays in the schema: one the route left undeclared is a plain string,
  // as the published API inferred it from the path before the schema named any of them.
  // Declared parameters keep their order, and the rest follow in path order.
  const ordered = [...Object.keys(properties), ...names.filter((name) => properties[name] === undefined)];
  const required = new Set([...(params?.required ?? []), ...names]);
  return {
    ...(params ?? {}),
    type: 'object',
    properties: Object.fromEntries(ordered.map((name) => [
      name,
      added.includes(name) ? { ...(properties[name] ?? {}), ...UUID } : properties[name] ?? { type: 'string' },
    ])),
    required: [...required],
  };
}

export const idPathParametersPlugin = fp((fastify: FastifyInstance, _options, done) => {
  fastify.addHook('onRoute', (routeOptions: RouteOptions) => {
    const params = withUuidIdParameters(
      routeOptions.schema?.params as JsonSchema | undefined,
      pathParameterNames(routeOptions.url),
    );
    if (params === undefined) return;
    routeOptions.schema = { ...(routeOptions.schema ?? {}), params };
  });
  done();
}, { name: 'id-path-parameters' });
