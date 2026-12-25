import { createServer } from 'node:http';
import { z } from 'zod';
import { REQUEST_QUERY_BUDGET } from '../../packages/core-api/src/core/request-query-usage';

/**
 * A request the functional suite fails on (#1244): its route ran more queries than its limit, which
 * is the route's declared `queryCeiling` or else the budget (#3830).
 */
export const QueryBudgetViolationSchema = z.object({
  /** Method and route pattern, such as `GET /api/v1/leagues/:id`. */
  route: z.string(),
  queryCount: z.number(),
  /** The most the route may run: its declared ceiling, or `REQUEST_QUERY_BUDGET`. */
  limit: z.number(),
});
export type QueryBudgetViolation = z.infer<typeof QueryBudgetViolationSchema>;

/** The violation `route` makes with `queryCount` queries against its `limit`, or null when it is within it. */
export function queryBudgetViolation(route: string, queryCount: number, limit: number): QueryBudgetViolation | null {
  return queryCount <= limit ? null : { route, queryCount, limit };
}

/** The failure message for `violations`, one route per line. */
export function describeQueryBudgetViolations(violations: readonly QueryBudgetViolation[]): string {
  const lines = violations.map(({ route, queryCount, limit }) => `  ${route} ran ${queryCount} queries; its limit is ${limit}`);
  return [
    `Over the per-request query limit (rules/testing-rules.md, the query budget; ${REQUEST_QUERY_BUDGET} unless the route declares a queryCeiling):`,
    ...lines,
    'Batch the reads. A write route whose honest cost is over the budget declares queryCeiling at its measured number, with its why and a 2-against-20 scaling case.',
  ].join('\n');
}

/** A route's declared query ceiling that the run never saw needed: its route never went over the budget. */
export const UnneededCeilingSchema = z.object({
  route: z.string(),
  statements: z.number(),
  /** The most queries the route ran in the run, or null when no test called it. */
  mostQueries: z.number().nullable(),
});
export type UnneededCeiling = z.infer<typeof UnneededCeilingSchema>;

/** The declared ceilings whose route never went over the budget in a run, given the most each ran. */
export function unneededCeilings(
  declared: ReadonlyMap<string, number>,
  mostQueriesSeen: ReadonlyMap<string, number>,
): UnneededCeiling[] {
  return [...declared]
    .map(([route, statements]) => ({ route, statements, mostQueries: mostQueriesSeen.get(route) ?? null }))
    .filter(({ mostQueries }) => mostQueries === null || mostQueries <= REQUEST_QUERY_BUDGET);
}

/** What the recorder answers at `GET /unneeded`: the run's unneeded ceilings and their failure message. */
export const UnneededCeilingsAnswerSchema = z.object({ unneeded: z.array(UnneededCeilingSchema), message: z.string() });

/**
 * The ceilings no shard of a sharded run needed (#3830), from each shard's recorder answer: a
 * ceiling one shard needed is needed. The recorder decides what each shard needed; this only
 * combines them, keeping the most queries any shard saw the route run.
 */
export function unneededInEveryShard(shards: ReadonlyArray<readonly UnneededCeiling[]>): UnneededCeiling[] {
  const [first = [], ...rest] = shards;
  return first
    .filter(({ route }) => rest.every((shard) => shard.some((each) => each.route === route)))
    .map((ceiling) => {
      const seen = shards.flatMap((shard) => shard.filter((each) => each.route === ceiling.route && each.mostQueries !== null).map((each) => each.mostQueries ?? 0));
      return { ...ceiling, mostQueries: seen.length === 0 ? null : Math.max(...seen) };
    });
}

/** The failure message for `unneeded` ceilings, one route per line. */
export function describeUnneededCeilings(unneeded: readonly UnneededCeiling[]): string {
  const lines = unneeded.map(({ route, statements, mostQueries }) => (mostQueries === null
    ? `  ${route} (ceiling ${statements}) was not called`
    : `  ${route} (ceiling ${statements}) ran at most ${mostQueries} queries`));
  return [
    `Declared query ceilings no request of their route went over the budget of ${REQUEST_QUERY_BUDGET} for in this run:`,
    ...lines,
    'Take the queryCeiling off the route, or lower it to what the route now runs.',
  ].join('\n');
}

/** What a functional server saw of the query budget, served for the suite to read. */
export interface QueryBudgetRecorder {
  url: string;
  /** Notes a route's declared ceiling, as the server adds the route. */
  declare(route: string, statements: number): void;
  /** Notes one request: a violation when it ran more than its route's `limit`. */
  observe(route: string, queryCount: number, limit: number): void;
  close(): Promise<void>;
}

/**
 * Holds what the server saw in memory, the way the mail inbox serves captured mail (#442).
 * `POST /take` hands over the violations recorded since the last take and clears them;
 * `GET /unneeded` lists the declared ceilings no request of their route has gone over the budget
 * for, with the message the suite's teardown fails with (#3830).
 */
export async function startQueryBudgetRecorder(): Promise<QueryBudgetRecorder> {
  let recorded: QueryBudgetViolation[] = [];
  const declared = new Map<string, number>();
  const mostQueriesSeen = new Map<string, number>();
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/take') {
      const taken = recorded;
      recorded = [];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(taken));
      return;
    }
    if (request.method === 'GET' && request.url === '/unneeded') {
      const unneeded = unneededCeilings(declared, mostQueriesSeen);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ unneeded, message: describeUnneededCeilings(unneeded) }));
      return;
    }
    response.writeHead(404).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Query budget recorder did not bind to a TCP port.');
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    declare: (route, statements) => {
      declared.set(route, statements);
    },
    observe: (route, queryCount, limit) => {
      if (declared.has(route)) {
        mostQueriesSeen.set(route, Math.max(queryCount, mostQueriesSeen.get(route) ?? 0));
      }
      const violation = queryBudgetViolation(route, queryCount, limit);
      if (violation !== null) {
        recorded.push(violation);
      }
    },
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err);
        else resolve();
      });
    }),
  };
}
