import type { Prisma } from '@prisma/client';

/**
 * Deletes contests' configurations, their scoring rules and their scoring configurations (#2018),
 * child first, inside the caller's transaction. A scoring configuration belongs to its one
 * contest configuration, which points at it; once the configuration is gone nothing else does, so
 * it goes too, and its tiebreaker cascades with it. One path for every contest delete.
 */
export async function deleteContestConfigurations(
  tx: Prisma.TransactionClient,
  where: Prisma.ContestConfigurationWhereInput,
): Promise<void> {
  const configurations = await tx.contestConfiguration.findMany({ where, select: { scoringConfigurationId: true } });
  if (configurations.length === 0) return;
  await tx.participantContestScoringRule.deleteMany({ where: { contestConfiguration: where } });
  await tx.contestConfiguration.deleteMany({ where });
  await tx.contestScoringConfiguration.deleteMany({
    where: { id: { in: configurations.map((configuration) => configuration.scoringConfigurationId) } },
  });
}
