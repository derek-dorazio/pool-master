import fp from 'fastify-plugin';
import type { FastifyInstance, RouteOptions } from 'fastify';
import { REQUEST_QUERY_BUDGET, RequestQueryUsage, queryLimitOf, runWithQueryUsage, type QueryCeiling } from '../core/request-query-usage';
import { REQUEST_LOGGING_CONTEXT } from './request-logging-context';

declare module 'fastify' {
  interface FastifyRequest {
    /** The Prisma queries this request made so far (#1244). */
    queryUsage?: RequestQueryUsage;
  }
  interface FastifyContextConfig {
    /** The route's declared `queryCeiling`, copied at boot for each request's usage to read (#3830). */
    queryCeiling?: QueryCeiling;
  }
}

/** Methods that only read, which can declare no query ceiling: a slow read is fixed (#3830). */
const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The route's declared query ceiling, or undefined when it declares none (#3830). A ceiling on a
 * route that only reads, one at or under the budget, or one with no reason stops the app from
 * starting. Fastify's shorthand route options are one type for every method, so a read route's
 * ceiling compiles; this refusal is what holds it.
 */
function declaredQueryCeiling(routeOptions: RouteOptions): QueryCeiling | undefined {
  const ceiling = (routeOptions as { queryCeiling?: QueryCeiling }).queryCeiling;
  if (ceiling === undefined) return undefined;
  const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method];
  const label = `${methods.join(',')} ${routeOptions.url}`;
  if (methods.some((method) => READ_METHODS.has(method))) {
    throw new Error(`${label} declares a query ceiling, but it reads: fix the read instead (#3830).`);
  }
  if (!Number.isInteger(ceiling.statements) || ceiling.statements <= REQUEST_QUERY_BUDGET) {
    throw new Error(`${label} declares a query ceiling of ${ceiling.statements}: a ceiling is a whole number over the budget of ${REQUEST_QUERY_BUDGET}, or none (#3830).`);
  }
  if (ceiling.why.trim() === '') {
    throw new Error(`${label} declares a query ceiling with no reason: say what the queries over the budget buy (#3830).`);
  }
  return ceiling;
}

/**
 * Counts each request's Prisma queries (#1244). The request log line carries the count and the
 * time spent on them (the `res` serializer in core/logger.ts), and a request over its route's
 * limit (its declared `queryCeiling`, else `REQUEST_QUERY_BUDGET`, #3830) is logged as a warning
 * with its route.
 *
 * Callback style on purpose, as in request-read-memo: `runWithQueryUsage(usage, done)` makes
 * every later hook and the handler run inside the request's scope.
 */
function requestQueryUsagePlugin(fastify: FastifyInstance): void {
  fastify.decorateRequest('queryUsage', undefined);

  // Registered before any route, so every route's ceiling is checked and kept in its config.
  fastify.addHook('onRoute', (routeOptions) => {
    const queryCeiling = declaredQueryCeiling(routeOptions);
    if (queryCeiling !== undefined) routeOptions.config = { ...routeOptions.config, queryCeiling };
  });

  fastify.addHook('onRequest', (request, _reply, done) => {
    const usage = new RequestQueryUsage(undefined, queryLimitOf(request.routeOptions.config.queryCeiling));
    request.queryUsage = usage;
    runWithQueryUsage(usage, done);
  });

  fastify.addHook('onResponse', (request, _reply, done) => {
    const usage = request.queryUsage;
    if (usage?.overBudget === true) {
      request.contextLogger.warn({
        action: 'request.queryBudget.exceeded',
        data: { queryCount: usage.queryCount, dbMs: usage.dbMs, budget: usage.limit },
      }, 'Request ran more queries than its budget');
    }
    done();
  });
}

export const requestQueryUsage = fp(requestQueryUsagePlugin, {
  name: 'request-query-usage',
  fastify: '5.x',
  // Its hooks log on the request's context logger, which has no fallback (#3313).
  dependencies: [REQUEST_LOGGING_CONTEXT],
});
