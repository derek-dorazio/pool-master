import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Deletes a test's field rows, their admin overrides first: an override's field-row key restricts
 * the row's delete (#3499), and a closed override still holds it. The clean-up counterpart of the
 * repository's own named step, for tests that delete rows directly.
 */
export async function deleteFieldRowsAndOverrides(prisma: Pick<PrismaClient, 'adminOverride' | 'sportEventParticipant'>, where: Prisma.SportEventParticipantWhereInput): Promise<void> {
  await prisma.adminOverride.deleteMany({ where: { fieldRow: where } });
  await prisma.sportEventParticipant.deleteMany({ where });
}

/**
 * Deletes a test's matches, with their Games and side results, the overrides of those Games and
 * sides first: their keys restrict the delete (#3500), as a field row's does.
 */
export async function deleteMatchesAndOverrides(prisma: Pick<PrismaClient, 'adminOverride' | 'sportEventRoundMatch'>, where: Prisma.SportEventRoundMatchWhereInput): Promise<void> {
  await prisma.adminOverride.deleteMany({ where: { OR: [{ game: { match: where } }, { sideResult: { game: { match: where } } }, { playerStat: { game: { match: where } } }] } });
  await prisma.sportEventRoundMatch.deleteMany({ where });
}
