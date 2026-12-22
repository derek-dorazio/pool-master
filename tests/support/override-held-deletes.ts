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
