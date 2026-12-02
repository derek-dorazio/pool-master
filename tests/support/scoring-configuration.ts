import type { Prisma, PrismaClient } from '@prisma/client';

/** What writing a scoring configuration needs of a client or transaction. */
type ScoringConfigurationDb = Pick<Prisma.TransactionClient, 'contestScoringConfiguration'>;

/**
 * A new scoring configuration with no settings, for a template or contest configuration a test
 * writes straight to the database (#2018): each points at its own. Test code only.
 */
export async function newScoringConfigurationId(prisma: ScoringConfigurationDb): Promise<string> {
  return (await prisma.contestScoringConfiguration.create({ data: {}, select: { id: true } })).id;
}

/**
 * A new scoring configuration holding the same settings as another (its tiebreaker), for a test
 * that copies a seeded template: the copy points at its own, as every template does.
 */
export async function copiedScoringConfigurationId(prisma: Pick<Prisma.TransactionClient, 'contestScoringConfiguration' | 'contestScoringTiebreaker'>, sourceId: string): Promise<string> {
  const tiebreaker = await prisma.contestScoringTiebreaker.findUnique({ where: { configurationId: sourceId }, select: { kind: true, min: true, max: true } });
  return (await prisma.contestScoringConfiguration.create({
    data: { ...(tiebreaker !== null && { tiebreaker: { create: tiebreaker } }) },
    select: { id: true },
  })).id;
}

/**
 * A new scoring configuration holding the given tiebreaker, for a template a test writes straight
 * to the database that should carry the one the migration seeds for its contest type.
 */
export async function scoringConfigurationIdWithTiebreaker(
  prisma: ScoringConfigurationDb,
  tiebreaker: Prisma.ContestScoringTiebreakerCreateWithoutConfigurationInput,
): Promise<string> {
  return (await prisma.contestScoringConfiguration.create({ data: { tiebreaker: { create: tiebreaker } }, select: { id: true } })).id;
}

/** `count` new scoring configurations with no settings, in one write, for rows a test creates many of. */
export async function newScoringConfigurationIds(prisma: ScoringConfigurationDb, count: number): Promise<string[]> {
  const rows = await prisma.contestScoringConfiguration.createManyAndReturn({ data: Array.from({ length: count }, () => ({})), select: { id: true } });
  return rows.map((row) => row.id);
}

/**
 * A contest configuration's scoring configuration, as creating a contest from its template makes
 * it: a new one holding the template's tiebreaker (#2018). For a configuration a test writes
 * straight to the database on a template.
 */
export async function templateScoringConfigurationId(prisma: PrismaClient | Prisma.TransactionClient, templateId: string): Promise<string> {
  const template = await prisma.contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { scoringConfigurationId: true } });
  return copiedScoringConfigurationId(prisma, template.scoringConfigurationId);
}
