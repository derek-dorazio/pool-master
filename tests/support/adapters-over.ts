import type { PrismaClient } from '@prisma/client';
import { modulePorts } from '../../packages/core-api/src/composition/services';
import { buildOwners, type Owners } from '../../packages/core-api/src/composition/owners';
import { LeagueMembershipCache } from '../../packages/core-api/src/core/league-membership-cache';
import { unitOfWork, unitOfWorkClient, type AppDatabase } from '../../packages/core-api/src/core/unit-of-work';
import { ROUTE_UNIT_OF_WORK, TEST_TUNING } from './system-config';

const guarded = new WeakMap<PrismaClient, AppDatabase>();

/**
 * The app's client over a suite's own plain client, made as the API makes its own (#3697): it
 * refuses a write outside a unit of work. One per plain client, so every support file that stands
 * over the same client shares the open unit of work.
 */
export function appClientOver(prisma: PrismaClient): AppDatabase {
  const made = guarded.get(prisma) ?? unitOfWorkClient(prisma, ROUTE_UNIT_OF_WORK);
  guarded.set(prisma, made);
  return made;
}

/**
 * Every owner's named readers and writers over `prisma`, as the composition root hands them out
 * (`modulePorts`, #3307), for a
 * shared test support file that holds its own client: the season suite's, the functional suite's
 * or an integration helper's. The repositories refuse
 * a write outside a unit of work, as the app's do: a support file that writes through them opens
 * one with `seedUnit`.
 */
export function adaptersOver(prisma: PrismaClient) {
  return modulePorts(ownersOver(prisma));
}

/** Each kind of data that has its one owner (#3975), over `prisma`, built by the composition root's `buildOwners`; a league membership read here is never kept. */
export function ownersOver(prisma: PrismaClient): Owners {
  return buildOwners(appClientOver(prisma), { tuning: TEST_TUNING, leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) });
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
