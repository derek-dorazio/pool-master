/**
 * #3161 — `access` is required on every route of the API: a route without it does not compile.
 *
 * Merged into Fastify's own route options for the API's compiler only (`tsconfig.json` includes
 * this file). The tests program also compiles the fake contest feed's server and test stand-in
 * servers, which are not the API and have no access to declare, so it takes `access` as optional
 * (`tests/types/route-access.d.ts`); the auth guard still refuses to start an app on a route
 * without it (`plugins/route-access.ts` `declaredAccess`).
 */
import type {
  ContextConfigDefault,
  FastifyBaseLogger,
  FastifySchema,
  FastifyTypeProvider,
  FastifyTypeProviderDefault,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerBase,
  RawServerDefault,
  RouteGenericInterface,
} from 'fastify';
import type { NoScreen, RouteAccess } from '../src/plugins/route-access';

declare module 'fastify' {
  interface RouteShorthandOptions<
    RawServer extends RawServerBase = RawServerDefault,
    RawRequest extends RawRequestDefaultExpression<RawServer> = RawRequestDefaultExpression<RawServer>,
    RawReply extends RawReplyDefaultExpression<RawServer> = RawReplyDefaultExpression<RawServer>,
    RouteGeneric extends RouteGenericInterface = RouteGenericInterface,
    ContextConfig = ContextConfigDefault,
    SchemaCompiler extends FastifySchema = FastifySchema,
    TypeProvider extends FastifyTypeProvider = FastifyTypeProviderDefault,
    Logger extends FastifyBaseLogger = FastifyBaseLogger,
  > {
    /** Who may call the route (#3161). Required on every route of the API. */
    access: RouteAccess;
    /** Set on a route kept on purpose although no screen calls it (#3261). */
    noScreen?: NoScreen;
  }
}
