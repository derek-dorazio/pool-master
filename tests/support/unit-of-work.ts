import type { UnitOfWork } from '@poolmaster/shared/db';
import { unitOfWork, type AppDatabase } from '../../packages/core-api/src/core/unit-of-work';
import { PrismaUnitOfWork } from '../../packages/core-api/src/adapters/prisma-unit-of-work';
import { viaJobHandler, type AsyncTestEntryPoint } from './in-memory-background-jobs';
import { asAppClient } from './prisma-double';
import { JOB_UNIT_OF_WORK, ROUTE_UNIT_OF_WORK } from './system-config';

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
export const viaJobUnitOfWork: AsyncTestEntryPoint = (work) => viaJobHandler(() => unitOfWork(asAppClient(withUnitOfWork({})), work, JOB_UNIT_OF_WORK));

/**
 * `viaJobUnitOfWork` with the unit open over the test's own client (#3697). The app has one client,
 * so inside a unit every adapter's calls run on that unit's transaction: a unit test whose adapters
 * stand over a double (`asAppClient(withUnitOfWork(double))`) opens the unit over the same one, or
 * the adapters' calls would go to another double's.
 */
export const viaJobUnitOfWorkOver = (client: AppDatabase): AsyncTestEntryPoint => (work) => viaJobHandler(() => unitOfWork(client, work, JOB_UNIT_OF_WORK));

/** A job's unit of work open over the test's own client, with no job entry point: for a repository test's write. */
export function inUnitOfWorkOver<T>(client: AppDatabase, work: () => Promise<T>): Promise<T> {
  return unitOfWork(client, work, JOB_UNIT_OF_WORK);
}

/**
 * Runs `work` inside a unit of work open over a Prisma double, as a write route or a job would
 * have it: for a unit test of code that must refuse to run inside one (a call that leaves the
 * process, #3005).
 */
export function insideUnitOfWork<T>(work: () => Promise<T>): Promise<T> {
  return unitOfWork(asAppClient(withUnitOfWork({})), work, JOB_UNIT_OF_WORK);
}

/**
 * The write routes' unit of work as the app builds it, over a Prisma double: for a unit test of a
 * service that opens its own unit of work after a call that leaves the process (#3005), so the test
 * can tell, with `inUnitOfWork`, which of its steps ran inside it.
 */
export function routeUnitOfWorkOverADouble(): UnitOfWork {
  return new PrismaUnitOfWork(asAppClient(withUnitOfWork({})), ROUTE_UNIT_OF_WORK);
}
