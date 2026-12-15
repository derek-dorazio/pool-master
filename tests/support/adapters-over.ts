import type { PrismaClient } from '@prisma/client';
import { buildAdapters, type Adapters } from '../../packages/core-api/src/composition/adapters';
import { LeagueMembershipCache } from '../../packages/core-api/src/core/league-membership-cache';

/**
 * Every repository over `prisma`, built by the composition root's `buildAdapters` (#3307), for a
 * shared test support file that holds its own client: the season suite's, the functional suite's
 * or an integration helper's. A league membership read here is never kept.
 */
export function adaptersOver(prisma: PrismaClient): Adapters {
  return buildAdapters(prisma, { leagueMembershipCache: new LeagueMembershipCache(0, () => new Date()) });
}
