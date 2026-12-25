/**
 * #3161 — `access` on a route, as the tests program types it: optional.
 *
 * The API's compiler requires it (`packages/core-api/types/route-access.d.ts`). This program also
 * compiles the fake contest feed's server and test stand-in servers, which are not the API and
 * have no access to declare, so here it is optional; a test app that registers the auth guard
 * still refuses to start on a route without it (`declaredAccess`).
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
import type { NoScreen, RouteAccess } from '../../packages/core-api/src/plugins/route-access';
import type { QueryCeiling } from '../../packages/core-api/src/core/request-query-usage';
import type { ReadsWhole } from '../../packages/core-api/src/core/reads-whole';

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
    /** Who may call the route (#3161). Required on every route of the API (`packages/core-api/types/route-access.d.ts`); optional here. */
    access?: RouteAccess;
    /** Set on a route kept on purpose although no screen calls it (#3261). */
    noScreen?: NoScreen;
    /**
     * Set on a POST that changes nothing (#3274): it is a POST only because what it reads is a
     * body. It runs with no unit of work, so a write in it throws, and the API document says so
     * (`x-changes-nothing`), which makes the web client's generator give it query options.
     */
    changesNothing?: true;
    /** A write route's declared query ceiling (#3830; `packages/core-api/types/route-access.d.ts`). */
    queryCeiling?: QueryCeiling;
    /** A root admin GET's declared whole read (#2825). */
    readsWhole?: ReadsWhole;
  }
}
