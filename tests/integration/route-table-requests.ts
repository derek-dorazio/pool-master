/**
 * #2817 — the route table: every operation in the generated OpenAPI spec, and a request for each
 * built from its own schemas. The ids a request names come from the route table's world
 * (`route-table-fixture.ts`); every other value is made valid by the schema, so a refusal is about
 * scope, never validation.
 *
 * Scaffolding only: no assertions here.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ID_ALIASES, idNameOf, LEAGUE_SCOPED_IDS, NEUTRAL_IDS, type LeagueScopedId, type RouteTableId } from './route-table-fixture';

type JsonSchema = {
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
};

interface Parameter { in: string; name: string; required?: boolean; schema?: JsonSchema }

interface Operation {
  operationId: string;
  parameters?: readonly Parameter[];
  requestBody?: { content?: Record<string, { schema?: JsonSchema }> };
  responses?: Record<string, unknown>;
  security?: readonly unknown[];
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;
type HttpMethod = typeof HTTP_METHODS[number];

/** The routes that live in one league: everything under them is the league's. */
const LEAGUE_ROUTE_PREFIXES = ['/api/v1/leagues/{id}', '/api/v1/contests/{contestId}', '/api/v1/selections/{contestId}'];

/** Ids that name a league's row wherever a route names them (a body's `contestId`, a query's `leagueId`). */
const ROW_IDS: readonly LeagueScopedId[] = ['contestId', 'entryId', 'squadId', 'cupId'];

/** One operation of the spec. */
export interface Route {
  operationId: string;
  method: Uppercase<HttpMethod>;
  path: string;
  /** The HTTP statuses the operation documents. */
  documented: readonly number[];
  /** The league-scoped ids the request names, wherever it names them (path, query or body). */
  scopedIds: readonly LeagueScopedId[];
  operation: Operation;
}

interface OpenApiSpec {
  components: { schemas: Partial<Record<string, JsonSchema>> };
  paths: Record<string, Partial<Record<HttpMethod, Operation>>>;
}

const spec = JSON.parse(readFileSync(join(__dirname, '../../packages/shared/generated/openapi.json'), 'utf8')) as OpenApiSpec;
const { schemas } = spec.components;
const { paths } = spec;

function resolve(schema: JsonSchema): JsonSchema {
  if (schema.$ref === undefined) return schema;
  const name = schema.$ref.split('/').pop() ?? '';
  const target = schemas[name];
  if (target === undefined) throw new Error(`route table: no schema ${schema.$ref}`);
  return resolve(target);
}

/** The table name of an id a field or parameter holds, or undefined when it holds none. */
function idKeyOf(path: string, name: string): RouteTableId | undefined {
  const named = idNameOf(path, ID_ALIASES[name] ?? name);
  return [...LEAGUE_SCOPED_IDS, ...NEUTRAL_IDS].find((key) => key === named);
}

function bodySchemaOf(operation: Operation): JsonSchema | undefined {
  const schema = operation.requestBody?.content?.['application/json']?.schema;
  return schema === undefined ? undefined : resolve(schema);
}

/** The id fields a body schema names, through nested objects and arrays. */
function bodyIdFields(path: string, schema: JsonSchema | undefined, seen = new Set<JsonSchema>()): RouteTableId[] {
  if (schema === undefined) return [];
  const resolved = resolve(schema);
  if (seen.has(resolved)) return [];
  seen.add(resolved);
  const variant = resolved.anyOf?.[0] ?? resolved.oneOf?.[0];
  if (variant !== undefined) return bodyIdFields(path, variant, seen);
  if (resolved.items !== undefined) return bodyIdFields(path, resolved.items, seen);
  return Object.entries(resolved.properties ?? {}).flatMap(([name, property]) => {
    const key = idKeyOf(path, name);
    return key === undefined ? bodyIdFields(path, property, seen) : [key];
  });
}

function isLeagueScoped(key: RouteTableId): key is LeagueScopedId {
  return (LEAGUE_SCOPED_IDS as readonly string[]).includes(key);
}

/** Every operation in the generated spec, in spec order. */
export function routeTable(): Route[] {
  return Object.entries(paths).flatMap(([path, operations]) => HTTP_METHODS.flatMap((method) => {
    const operation = operations[method];
    if (operation === undefined) return [];
    const parameterIds = (operation.parameters ?? []).filter((parameter) => parameter.in === 'path' || parameter.in === 'query').map((parameter) => idKeyOf(path, parameter.name));
    const ids = [...parameterIds, ...bodyIdFields(path, bodySchemaOf(operation))].filter((key): key is RouteTableId => key !== undefined);
    const inLeague = LEAGUE_ROUTE_PREFIXES.some((prefix) => path.startsWith(prefix));
    // Outside a league's routes `{id}`, `{userId}` and `{code}` are other things' (a sport event, an account, a profile).
    const scopedIds = [...new Set(ids.filter(isLeagueScoped))].filter((key) => inLeague || ROW_IDS.includes(key));
    return [{
      operationId: operation.operationId,
      method: method.toUpperCase() as Uppercase<HttpMethod>,
      path,
      documented: Object.keys(operation.responses ?? {}).map(Number),
      scopedIds,
      operation,
    }];
  }));
}

/** Where a request takes each id: the table key a path, query or body name stands for. */
export type IdValues = Readonly<Record<RouteTableId, string>>;

let sampleNumber = 0;

/** A value valid by `schema`, naming the table's ids where a field holds one. */
function sample(path: string, schema: JsonSchema, ids: IdValues, name: string | undefined, values: SampleValues): unknown {
  const resolved = resolve(schema);
  const key = name === undefined ? undefined : idKeyOf(path, name);
  if (resolved.const !== undefined) return resolved.const;
  const variant = resolved.anyOf?.[0] ?? resolved.oneOf?.[0];
  if (variant !== undefined) return sample(path, variant, ids, name, values);
  if (resolved.allOf !== undefined) return Object.assign({}, ...resolved.allOf.map((part) => sample(path, part, ids, name, values)));
  const type = Array.isArray(resolved.type) ? resolved.type.find((each) => each !== 'null') : resolved.type;
  if (type === 'array') {
    const item = resolved.items ?? {};
    const count = Math.max(resolved.minItems ?? 0, 1);
    return Array.from({ length: count }, () => sample(path, item, ids, key === undefined ? undefined : name, values));
  }
  if (type === 'object' || resolved.properties !== undefined) {
    // The required fields and the ids: an optional field is left out, as one of two exclusive options
    // often is. An object with no required field sends its first, as a patch needs at least one.
    const required = new Set(resolved.required ?? Object.keys(resolved.properties ?? {}).slice(0, 1));
    return Object.fromEntries(Object.entries(resolved.properties ?? {})
      .filter(([property]) => required.has(property) || idKeyOf(path, property) !== undefined)
      .map(([property, propertySchema]) => [property, sample(path, propertySchema, ids, property, values)]));
  }
  if (key !== undefined) return ids[key];
  if (resolved.enum !== undefined) return resolved.enum[0];
  if (type === 'integer' || type === 'number') return values.number(name) ?? Math.max(resolved.minimum ?? 1, 1);
  if (type === 'boolean') return false;
  sampleNumber += 1;
  if (resolved.format === 'email' || /email/i.test(name ?? '')) return `route-table-${String(sampleNumber)}@integration.test`;
  if (resolved.format === 'uuid') return '00000000-0000-4000-8000-000000000000';
  if (resolved.format === 'date-time') return new Date().toISOString();
  if (resolved.format === 'date') return new Date().toISOString().slice(0, 10);
  return values.string(name) ?? 'x'.repeat(Math.max(resolved.minLength ?? 1, 1));
}

/** Values a request takes that are neither an id nor made up: the league's code, the year. */
export interface SampleValues {
  string(name: string | undefined): string | undefined;
  number(name: string | undefined): number | undefined;
}

/** A request for `route`, every id it names taken from `ids`. */
export function requestFor(route: Route, ids: IdValues, values: SampleValues): { url: string; payload?: unknown } {
  const parameters = route.operation.parameters ?? [];
  const valueOf = (parameter: Parameter): string => {
    const key = idKeyOf(route.path, parameter.name);
    if (key !== undefined) return ids[key];
    return String(sample(route.path, parameter.schema ?? { type: 'string' }, ids, parameter.name, values));
  };
  let url = route.path;
  for (const parameter of parameters.filter((each) => each.in === 'path')) {
    url = url.replace(`{${parameter.name}}`, encodeURIComponent(valueOf(parameter)));
  }
  // Every required query parameter, and every optional one that names an id, so a swapped id is sent.
  const query = parameters.filter((each) => each.in === 'query' && (each.required === true || idKeyOf(route.path, each.name) !== undefined)).map((parameter) => `${parameter.name}=${encodeURIComponent(valueOf(parameter))}`);
  if (query.length > 0) url = `${url}?${query.join('&')}`;
  const body = bodySchemaOf(route.operation);
  return body === undefined ? { url } : { url, payload: sample(route.path, body, ids, undefined, values) };
}
