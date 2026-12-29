/**
 * The typed form of a module's route declarations (#4085): `typedRoutes(fastify).get(path, options)`
 * in place of `fastify.get(path, options)`, with the same options.
 *
 * What it holds: a route whose operation id starts with `list` accepts as its 200 only the
 * reference `listResponseRef` makes from an envelope `listResponse` built
 * (`@poolmaster/shared/dto/summary-detail`). So every list of the file answers one list of Summary
 * (or one-shape) rows, and a list of Details, a second list beside the first or a hand-built
 * envelope does not compile. To see that, every route's operation id must be a literal: a schema
 * held in a plain constant, or a route given an explicit type argument (which stops the schema
 * being inferred), is refused. Request types go on the handler's own parameter. A list route's description is written here from the envelope's typed
 * doc (`Purpose:`, `Returns:`, `Detail:`, `Don't use for:`, `Loads:`); what the route gives as
 * `description` follows it: the order, the filters and who may call it.
 *
 * A route file moves onto this form as a whole: every route of it is declared through it, with no
 * route left on `fastify.get` and nothing that relaxes the hold. A new route file starts on it.
 *
 * Don't use for: holding what a by-id read or a write answers. Writes return details too, so
 * that side is held by review.
 */
import type {
  ContextConfigDefault,
  FastifyInstance,
  FastifySchema,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
  RouteGenericInterface,
  RouteShorthandOptionsWithHandler,
} from 'fastify';
import { LIST_ROUTE_DESCRIPTION, type ListResponseRef } from '@poolmaster/shared/dto/summary-detail';

/** A route's schema that the typed form refuses, named by why. Nothing is assignable to it. */
interface Refused<Why extends string> {
  readonly refused: Why;
}

/**
 * What a schema must also be. Its operation id is a literal, written in the route's own options
 * or in an `as const` schema: a plain `string` would hide a `list...` id from the hold. And when
 * the operation is a list, its 200 is a `listResponse` envelope.
 */
type ListHeld<Schema extends FastifySchema> = string extends Schema['operationId']
  ? { readonly operationId: Refused<'the operation id must be a literal: write the schema in the route\'s own options, or as an `as const` constant, and give the request types on the handler, not as a type argument'> }
  : Schema extends { readonly operationId: `list${string}` }
    ? { readonly response: { readonly 200: ListResponseRef } }
    : unknown;

type TypedRouteOptions<RouteGeneric extends RouteGenericInterface, Schema extends FastifySchema> =
  RouteShorthandOptionsWithHandler<RawServerDefault, RawRequestDefaultExpression, RawReplyDefaultExpression, RouteGeneric, ContextConfigDefault, Schema>
  & { readonly schema: Schema & ListHeld<Schema> };

type TypedRoute = <RouteGeneric extends RouteGenericInterface = RouteGenericInterface, const Schema extends FastifySchema = FastifySchema>(
  path: string,
  options: TypedRouteOptions<RouteGeneric, Schema>,
) => void;

/** A module's routes, declared in the typed form. */
export interface TypedRoutes {
  readonly get: TypedRoute;
  readonly post: TypedRoute;
  readonly put: TypedRoute;
  readonly patch: TypedRoute;
  readonly delete: TypedRoute;
}

function isListResponseRef(answer: unknown): answer is ListResponseRef {
  return typeof answer === 'object' && answer !== null && LIST_ROUTE_DESCRIPTION in answer;
}

/** The schema with a list route's description written from its envelope; any other schema as given. */
function described<Schema extends FastifySchema>(schema: Schema): Schema {
  const answer: unknown = (schema.response as { 200?: unknown } | undefined)?.[200];
  if (!isListResponseRef(answer)) return schema;
  const after = schema.description === undefined ? '' : ` ${schema.description}`;
  return { ...schema, description: `${answer[LIST_ROUTE_DESCRIPTION]}${after}` };
}

/**
 * The typed route declarations of one Fastify instance.
 * Don't use for: a route file still on `fastify.get`: a file moves as a whole.
 */
export function typedRoutes(fastify: FastifyInstance): TypedRoutes {
  return {
    get: (path, options) => { fastify.get(path, { ...options, schema: described(options.schema) }); },
    post: (path, options) => { fastify.post(path, { ...options, schema: described(options.schema) }); },
    put: (path, options) => { fastify.put(path, { ...options, schema: described(options.schema) }); },
    patch: (path, options) => { fastify.patch(path, { ...options, schema: described(options.schema) }); },
    delete: (path, options) => { fastify.delete(path, { ...options, schema: described(options.schema) }); },
  };
}
