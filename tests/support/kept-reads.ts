import type { PrismaClient } from '@prisma/client';

/**
 * Gets the contest's next board computed afresh (#3114), for a test that changes what the board is
 * computed from in the database directly: a row written by the test moves none of the board's key,
 * so the board each API task keeps would still answer. Moving the contest's version (the key's
 * structural part) makes the next read wait for a new board, as it would after a write that tells.
 */
export async function forgetKeptLeaderboard(prisma: PrismaClient, contestId: string): Promise<void> {
  await prisma.contest.update({ where: { id: contestId }, data: { updatedAt: new Date(Date.now() + 1) } });
}
