import { AsyncLocalStorage } from 'node:async_hooks';
import type { PrismaClient } from '@prisma/client';

/**
 * The most Prisma queries one request should make (#1244). A request over it is logged as a
 * warning, and the functional suite fails on one. Most of what the perf audit (#1158) found was
 * too many queries per request, not slow ones: a route that reads in a loop shows up here first.
 * 26 since #3580: every write route with a signed-in actor holds the actor's row first, one query.
 */
export const REQUEST_QUERY_BUDGET = 26;

/**
 * A write route's own query ceiling (#3830), declared on the route beside its access: the measured
 * number of Prisma queries its costliest honest case makes, where that is over
 * `REQUEST_QUERY_BUDGET`. It is the number, not a round one with headroom, and `why` says what the
 * statements over the budget buy. A read route cannot declare one (a slow read is fixed), and the
 * route has a 2-against-20 scaling case (rules/testing-rules.md §9B), so a ceiling holds a fixed
 * cost and never a read per row.
 */
export interface QueryCeiling {
  /** The most Prisma queries one request of the route may make: more than the budget. */
  readonly statements: number;
  /** What the queries over the budget buy, as one sentence that reads on its own in the API document. */
  readonly why: string;
}

/** The most Prisma queries a request of a route may make: its declared ceiling, or the budget. */
export function queryLimitOf(ceiling: QueryCeiling | undefined): number {
  return ceiling?.statements ?? REQUEST_QUERY_BUDGET;
}

/** The sentence a route with a query ceiling adds to its description, generated from its declaration (#3830). */
export function queryCeilingSentence({ statements, why }: QueryCeiling): string {
  return `It may make up to ${statements} database queries, over the per-request budget of ${REQUEST_QUERY_BUDGET}: ${why}`;
}

/** The Prisma queries one request made, and the time spent waiting on them. */
export class RequestQueryUsage {
  private count = 0;
  private waitedMs = 0;

  /**
   * `within`: the usage open around this one, which each query here counts into as well.
   * `limit`: the most queries the request may make, from `queryLimitOf` its route.
   */
  constructor(private readonly within?: RequestQueryUsage, readonly limit: number = REQUEST_QUERY_BUDGET) {}

  get queryCount(): number {
    return this.count;
  }

  /** Total wait on the database, in whole milliseconds. Queries run in parallel each add theirs. */
  get dbMs(): number {
    return Math.round(this.waitedMs);
  }

  get overBudget(): boolean {
    return this.count > this.limit;
  }

  record(elapsedMs: number): void {
    this.count += 1;
    this.waitedMs += elapsedMs;
    this.within?.record(elapsedMs);
  }
}

const scope = new AsyncLocalStorage<RequestQueryUsage>();

/** Runs `work` counting its Prisma queries into `usage`: the request hook opens one per request. */
export function runWithQueryUsage<T>(usage: RequestQueryUsage, work: () => T): T {
  return scope.run(usage, work);
}

/**
 * Runs `work` counting its Prisma queries into a usage of its own, handed to `work`, for a part
 * of a request that reports its own count (a leaderboard computation's log line, #3089). Its
 * queries still count into the request's usage when one is open, so the request's budget sees
 * them; with none open (work run outside the request) only its own usage counts them.
 */
export function countingQueriesOf<T>(work: (usage: RequestQueryUsage) => T): T {
  const usage = new RequestQueryUsage(scope.getStore());
  return scope.run(usage, () => work(usage));
}

/**
 * Runs `work` uncounted, for work a request starts but does not wait for, such as a background
 * sync: its queries are not the request's.
 */
export function outsideQueryUsage<T>(work: () => T): T {
  return scope.exit(work);
}

/**
 * `client`, counting each query it makes inside a request into that request's usage. A query
 * answered from the request's read memo never reaches the client, so it is not counted. Each
 * statement of a `$transaction([...])` batch counts as one; an interactive transaction counts
 * the queries made through its client.
 *
 * The extension only wraps queries; it adds no model, result or client member, so every call
 * site keeps the `PrismaClient` it was written against. Prisma types an extended client apart
 * (and leaves `$on` off it, which core-api never calls), hence the one cast here.
 */
export function countingQueries(client: PrismaClient): PrismaClient {
  const counted = client.$extends({
    query: {
      async $allOperations({ args, query }): Promise<unknown> {
        const usage = scope.getStore();
        const startedAt = performance.now();
        try {
          const result: unknown = await query(args);
          return result;
        } finally {
          usage?.record(performance.now() - startedAt);
        }
      },
    },
  });
  return counted as PrismaClient;
}
