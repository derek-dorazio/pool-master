import type { PrismaClient } from '@prisma/client';
import { buildAdapters } from '../../packages/core-api/src/composition/adapters';
import { modulePorts } from '../../packages/core-api/src/composition/services';
import { buildOwners, type Owners } from '../../packages/core-api/src/composition/owners';
import { LeagueMembershipCache } from '../../packages/core-api/src/core/league-membership-cache';
import { ROUTE_UNIT_OF_WORK, unitOfWork, unitOfWorkClient, type AppDatabase } from '../../packages/core-api/src/core/unit-of-work';

const guarded = new WeakMap<PrismaClient, AppDatabase>();

/**
 * The app's client over a suite's own plain client, made as the API makes its own (#3697): it
 * refuses a write outside a unit of work. One per plain client, so every support file that stands
 * over the same client shares the open unit of work.
 */
export function appClientOver(prisma: PrismaClient): AppDatabase {
  const made = guarded.get(prisma) ?? unitOfWorkClient(prisma);
  guarded.set(prisma, made);
  return made;
}

/**
 * Every repository over `prisma`, built by the composition root's `buildAdapters` (#3307), with the
 * owners' named readers and writers beside them as the root hands them out (`modulePorts`), for a
 * shared test support file that holds its own client: the season suite's, the functional suite's
 * or an integration helper's. A league membership read here is never kept. The repositories refuse
 * a write outside a unit of work, as the app's do: a support file that writes through them opens
 * one with `seedUnit`.
 */
export function adaptersOver(prisma: PrismaClient) {
  return modulePorts(buildAdapters(appClientOver(prisma), { leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) }), ownersOver(prisma));
}

/** Each kind of data that has its one owner (#3975), over `prisma`, built by the composition root's `buildOwners`. */
export function ownersOver(prisma: PrismaClient): Owners {
  return buildOwners(appClientOver(prisma));
}

/**
 * Runs a support file's seed writes as a write route runs its handler (#3697): in one unit of
 * work over `prisma`'s app client, which commits when `work` returns. A shared seed helper that
 * writes through the repositories (`adaptersOver`) wraps the write in this; inside a test's own
 * open unit of work it joins it.
 */
export function seedUnit<Result>(prisma: PrismaClient, work: () => Promise<Result>): Promise<Result> {
  return unitOfWork(appClientOver(prisma), work, ROUTE_UNIT_OF_WORK);
}
