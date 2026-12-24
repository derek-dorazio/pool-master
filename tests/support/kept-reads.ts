/**
 * Each API task keeps the event fields it read at their versions (#3688). A test that changes what
 * a field comes from in the database directly moves none of those versions, so the kept field
 * would still answer: `forgetKeptFields` drops every field the test app keeps, as a write that
 * tells would.
 */
import type { PrismaClient } from '@prisma/client';
import { integrationEventFieldCache } from '../integration/helpers';

export function forgetKeptFields(): void {
  integrationEventFieldCache.clear();
}

/**
 * Gets the contest's next board computed afresh (#3114), for a test that changes what the board is
 * computed from in the database directly: a row written by the test moves none of the board's key,
 * so the board each API task keeps would still answer. Moving the contest's version (the key's
 * structural part) makes the next read wait for a new board, as it would after a write that tells.
 */
export async function forgetKeptLeaderboard(prisma: PrismaClient, contestId: string): Promise<void> {
  await prisma.contest.update({ where: { id: contestId }, data: { updatedAt: new Date(Date.now() + 1) } });
}
