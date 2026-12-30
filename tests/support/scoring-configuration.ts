import { asOwnerTransaction } from './prisma-double';
import type { Prisma, PrismaClient, PrismaContestConfigurationKind } from '@prisma/client';
import type { ContestScoring } from '@poolmaster/shared/domain';
import {
  SCORING_CONFIGURATION_INCLUDE,
  mapScoring,
  mapTiebreaker,
  replaceScoring,
  scoringConfigurationCreate,
} from '../../packages/core-api/src/adapters/contest-scoring-rows';
import { CORRECT_PICK_SCORING, TEST_SCORING } from './scoring-fixtures';

export { CORRECT_PICK_SCORING, DOUBLING_KNOCKOUT_SCORING, PICK_EM_ATS_SCORING, PICK_EM_SCORING, TEST_SCORING } from './scoring-fixtures';

/** What writing a scoring configuration needs of a client or transaction. */
type ScoringConfigurationDb = Pick<Prisma.TransactionClient, 'contestScoringConfiguration'>;

/**
 * A contest's new scoring configuration holding this scoring and no tiebreaker, for a contest
 * configuration a test writes straight to the database (#2018): each points at its own. Test code only.
 */
export async function newScoringConfigurationId(prisma: ScoringConfigurationDb, scoring: ContestScoring = TEST_SCORING): Promise<string> {
  return (await prisma.contestScoringConfiguration.create({ data: scoringConfigurationCreate('CONTEST', scoring, null), select: { id: true } })).id;
}

/** The same for a template a test writes straight to the database, whose rows are its own kind (#4044). */
export async function newTemplateScoringConfigurationId(prisma: ScoringConfigurationDb, scoring: ContestScoring = TEST_SCORING): Promise<string> {
  return (await prisma.contestScoringConfiguration.create({ data: scoringConfigurationCreate('TEMPLATE', scoring, null), select: { id: true } })).id;
}

/** A new scoring configuration of this kind holding the same scoring and tiebreaker as another. */
async function copyScoringConfiguration(prisma: ScoringConfigurationDb, kind: PrismaContestConfigurationKind, sourceId: string): Promise<string> {
  const source = await prisma.contestScoringConfiguration.findUniqueOrThrow({ where: { id: sourceId }, include: SCORING_CONFIGURATION_INCLUDE });
  return (await prisma.contestScoringConfiguration.create({
    data: scoringConfigurationCreate(kind, mapScoring(source), mapTiebreaker(source)),
    select: { id: true },
  })).id;
}

/** `copyScoringConfiguration` for a test that copies a seeded template: the copy points at its own, as every template does. */
export async function copiedTemplateScoringConfigurationId(prisma: ScoringConfigurationDb, sourceId: string): Promise<string> {
  return copyScoringConfiguration(prisma, 'TEMPLATE', sourceId);
}

/** A contest's new scoring configuration holding this scoring and the given tiebreaker. */
export async function scoringConfigurationIdWithTiebreaker(
  prisma: ScoringConfigurationDb,
  tiebreaker: Prisma.ContestScoringTiebreakerCreateWithoutConfigurationInput,
  scoring: ContestScoring = TEST_SCORING,
): Promise<string> {
  return (await prisma.contestScoringConfiguration.create({
    data: scoringConfigurationCreate('CONTEST', scoring, { kind: tiebreaker.kind, min: tiebreaker.min, max: tiebreaker.max }),
    select: { id: true },
  })).id;
}

/**
 * A template's new scoring configuration holding this scoring and the given tiebreaker, for a template
 * a test writes straight to the database that should carry the one the migration seeds for its contest type.
 */
export async function templateScoringConfigurationIdWithTiebreaker(
  prisma: ScoringConfigurationDb,
  tiebreaker: Prisma.ContestScoringTiebreakerCreateWithoutConfigurationInput,
  scoring: ContestScoring = TEST_SCORING,
): Promise<string> {
  return (await prisma.contestScoringConfiguration.create({
    data: scoringConfigurationCreate('TEMPLATE', scoring, { kind: tiebreaker.kind, min: tiebreaker.min, max: tiebreaker.max }),
    select: { id: true },
  })).id;
}

/** `count` new scoring configurations of templates holding this scoring, for templates a test creates many of. */
export async function newTemplateScoringConfigurationIds(prisma: ScoringConfigurationDb, count: number, scoring: ContestScoring = TEST_SCORING): Promise<string[]> {
  return Promise.all(Array.from({ length: count }, () => newTemplateScoringConfigurationId(prisma, scoring)));
}

/**
 * A contest configuration's scoring configuration, as creating a contest from its template makes
 * it: a new one holding the template's scoring and tiebreaker (#2018). For a configuration a test
 * writes straight to the database on a template.
 */
export async function templateScoringConfigurationId(prisma: PrismaClient | Prisma.TransactionClient, templateId: string): Promise<string> {
  const template = await prisma.contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { scoringConfigurationId: true } });
  return copyScoringConfiguration(prisma, 'CONTEST', template.scoringConfigurationId);
}

/**
 * Rescores a contest by correct picks (#2018): a roster contest's configuration left scoring no
 * participant, the state a leaderboard refuses with CONTEST_LEADERBOARD_SCORING_MISMATCH.
 */
export async function scoreContestByCorrectPick(prisma: Prisma.TransactionClient, contestId: string): Promise<void> {
  const { scoringConfigurationId } = await prisma.contestConfiguration.findUniqueOrThrow({ where: { contestId }, select: { scoringConfigurationId: true } });
  await replaceScoring(asOwnerTransaction<'contests'>(prisma), 'CONTEST', scoringConfigurationId, CORRECT_PICK_SCORING);
}
