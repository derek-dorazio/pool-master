import type { UnitOfWork } from '@poolmaster/shared/db';
import { JOB_UNIT_OF_WORK, unitOfWork } from '../../packages/core-api/src/core/unit-of-work';
import { viaJobHandler, type AsyncTestEntryPoint } from './in-memory-background-jobs';
import { asPrismaClient } from './prisma-double';

/**
 * A unit of work that only runs its work: for tests whose repositories are fakes, or a plain
 * client, where there is no transaction to open. Tests of the unit of work itself use the
 * Prisma one (#3005).
 */
export const passThroughUnitOfWork: UnitOfWork = {
  run: (work) => work(),
  runApart: (work) => work(),
  runOrUndo: (work) => work(),
};

/**
 * A Prisma double that also answers what a unit of work and a row lock send it (#3501): its
 * `$transaction` runs the work on the double itself, and its `$queryRaw` (the unit's lock limit, a
 * row lock) finds no row. A `$transaction` or `$queryRaw` the double has already is kept. For a
 * unit test that builds the real adapters over a double and calls code that locks a row, which is
 * refused with no unit of work open.
 */
export function withUnitOfWork<T extends object>(double: T): T & { $transaction: unknown; $queryRaw: unknown } {
  const self: T & { $transaction: unknown; $queryRaw: unknown } = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(self),
    $queryRaw: async () => [],
    ...double,
  };
  return self;
}

/**
 * The SYNC job's entry point with its one unit of work open, as the job runner opens it over the
 * app's client (#3005): for a unit test whose adapters stand over a Prisma double.
 */
export const viaJobUnitOfWork: AsyncTestEntryPoint = (work) => viaJobHandler(() => unitOfWork(asPrismaClient(withUnitOfWork({})), work, JOB_UNIT_OF_WORK));
