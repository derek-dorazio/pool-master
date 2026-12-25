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
import type { QueryCeiling } from '../src/core/request-query-usage';
import type { ReadsWhole } from '../src/core/reads-whole';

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
    /**
     * Set on a POST that changes nothing (#3274): it is a POST only because what it reads is a
     * body. It runs with no unit of work, so a write in it throws, and the API document says so
     * (`x-changes-nothing`), which makes the web client's generator give it query options.
     */
    changesNothing?: true;
    /**
     * Set on a write route whose honest cost is over the per-request query budget (#3830): its
     * measured ceiling and what the queries over the budget buy. Absent means the budget. A read
     * route's ceiling stops the app from starting, and the API document carries it
     * (`x-query-ceiling`), which the query scaling check reads to require the route's scaling case.
     */
    queryCeiling?: QueryCeiling;
    /**
     * Set on a root admin GET that answers with every row of a table on purpose (#2825), citing the
     * decision. Any other route's declaration stops the app from starting; the API document carries
     * it (`x-reads-whole`), and the integration index check excuses that table's whole read only in
     * this route's statements.
     */
    readsWhole?: ReadsWhole;
  }
}
