import type { Prisma } from '@prisma/client';
import type { RepositoryTransactionClient } from '../core/repository-client';

/**
 * What this delete calls of one table: the contests owner's narrowed client has it, and so has the
 * whole client the contest repository still holds.
 */
type FindAndDeleteDelegate<Table extends 'contestConfiguration' | 'contestScoringConfiguration' | 'contestRulesConfiguration'> = Pick<RepositoryTransactionClient[Table], 'findMany' | 'deleteMany'>;

/**
 * Deletes contests' configurations with their scoring and rules configurations (#2018, #2120),
 * owner first, inside the caller's transaction. Each belongs to its one contest configuration,
 * which points at it; once the configuration is gone nothing else does, so it goes too, and its
 * settings rows (and a scoring's tiebreaker) cascade with it. One path for every contest delete.
 */
export async function deleteContestConfigurations(
  tx: {
    readonly contestConfiguration: FindAndDeleteDelegate<'contestConfiguration'>;
    readonly contestScoringConfiguration: FindAndDeleteDelegate<'contestScoringConfiguration'>;
    readonly contestRulesConfiguration: FindAndDeleteDelegate<'contestRulesConfiguration'>;
  },
  where: Prisma.ContestConfigurationWhereInput,
): Promise<void> {
  const configurations = await tx.contestConfiguration.findMany({ where, select: { scoringConfigurationId: true, rulesConfigurationId: true } });
  if (configurations.length === 0) return;
  await tx.contestConfiguration.deleteMany({ where });
  await tx.contestScoringConfiguration.deleteMany({
    where: { id: { in: configurations.map((configuration) => configuration.scoringConfigurationId) } },
  });
  await tx.contestRulesConfiguration.deleteMany({
    where: { id: { in: configurations.map((configuration) => configuration.rulesConfigurationId) } },
  });
}
