import type { PrismaClient } from '@prisma/client';

/**
 * The operations that take a relation load strategy: the reads and the single-row writes that can
 * return their row with its includes.
 */
const LOADING_OPERATIONS = new Set([
  'findUnique', 'findUniqueOrThrow', 'findFirst', 'findFirstOrThrow', 'findMany',
  'create', 'update', 'upsert', 'delete',
]);

/**
 * `client`, loading each relation of a read with its own statement unless the read asks for one
 * joined statement (#2544).
 *
 * The `relationJoins` preview feature lets a read load its includes as one joined statement
 * (`relationLoadStrategy: 'join'`), but turning it on makes `join` Prisma's default for every
 * read. A joined statement plans differently from the separate ones (the integration run's index
 * check, the pinned statement counts), so the repo default stays `query` and a read opts in where
 * one statement beats several: a row with many optional one-to-one settings rows, such as a
 * contest's rules and scoring. The clients that run the app's reads go through this: the API's,
 * the route modules' fallback, and the integration and functional suites' clients.
 *
 * `relationJoins` is a Prisma preview feature. When it goes GA, or Prisma lets a client set its
 * default strategy, this file and the reads that pass `relationLoadStrategy: 'join'` are what change.
 *
 * Like `countingQueries`, the extension only wraps queries, so the one cast keeps the client's type.
 */
export function separateRelationLoads(client: PrismaClient): PrismaClient {
  const loading = client.$extends({
    query: {
      $allModels: {
        async $allOperations({ operation, args, query }): Promise<unknown> {
          if (!LOADING_OPERATIONS.has(operation)) return query(args);
          const options = args as { relationLoadStrategy?: 'join' | 'query' };
          return query({ ...args, relationLoadStrategy: options.relationLoadStrategy ?? 'query' });
        },
      },
    },
  });
  return loading as PrismaClient;
}
