import type { PrismaClient } from '@prisma/client';

/**
 * The sport league's Season Cup definition (#2036), made when it has none: every slot, tiered and
 * budget contests, as a migration gives a league its cups. A test sport league has no definitions
 * until a test asks for one.
 */
export async function seasonCupDefinition(prisma: PrismaClient, sportLeagueId: string): Promise<string> {
  const definition = await prisma.sportLeagueCupDefinition.upsert({
    where: { sportLeagueId_key: { sportLeagueId, key: 'SEASON' } },
    update: {},
    create: {
      sportLeagueId,
      key: 'SEASON',
      coverage: 'ALL_SLOTS',
      nameKind: 'SEASON',
      description: 'Every tiered and budget contest of the season.',
      contestTypes: { create: [{ contestType: 'TIERED' }, { contestType: 'BUDGET_PICK' }] },
    },
  });
  return definition.id;
}
