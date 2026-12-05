import type { Prisma, PrismaClient } from '@prisma/client';
import { ContestType, PickEmMode, storedContestRules, type ContestRules } from '@poolmaster/shared/domain';
import type { ContestConfigTemplateDto } from '@poolmaster/shared/dto';
import {
  readOneContestRules,
  replaceRules,
  rulesConfigurationCreate,
} from '../../packages/core-api/src/adapters/contest-rules-rows';

/** What writing a rules configuration needs of a client or transaction. */
type RulesConfigurationDb = Pick<Prisma.TransactionClient, 'contestRulesConfiguration'>;

/** What reading a rules configuration back needs: the parent row and the settings tables. */
export type RulesReadDb = Pick<
  Prisma.TransactionClient,
  | 'contestRulesConfiguration' | 'contestRulesTierPicks' | 'contestRulesBudgetPick' | 'contestRulesRandomDraw'
  | 'contestRulesPickEm' | 'contestRulesSurvivor' | 'contestRulesSquares'
>;

/**
 * A new rules configuration holding these rules (#2120), for a template or contest configuration a
 * test writes straight to the database: each points at its own. A survivor's defaults are written
 * in, as the services write them. Test code only.
 */
export async function newRulesConfigurationId(prisma: RulesConfigurationDb, rules: ContestRules): Promise<string> {
  return (await prisma.contestRulesConfiguration.create({ data: rulesConfigurationCreate(storedContestRules(rules)), select: { id: true } })).id;
}

/** A new rules configuration holding the same rules as another, as a contest copies its template's. */
export async function copiedRulesConfigurationId(prisma: RulesReadDb, sourceId: string): Promise<string> {
  return newRulesConfigurationId(prisma, await storedRulesOf(prisma, sourceId));
}

/**
 * A contest configuration's rules configuration, as creating a contest from its template makes it:
 * a copy of the template's rules (#2120). For a configuration a test writes straight to the database.
 */
export async function templateRulesConfigurationId(prisma: PrismaClient | Prisma.TransactionClient, templateId: string): Promise<string> {
  const template = await prisma.contestConfigTemplate.findUniqueOrThrow({ where: { id: templateId }, select: { rulesConfigurationId: true } });
  return copiedRulesConfigurationId(prisma, template.rulesConfigurationId);
}

/** A contest's or template's stored rules, read back as the adapter reads them. */
export async function storedRulesOf(prisma: RulesReadDb, rulesConfigurationId: string): Promise<ContestRules> {
  const { contestType } = await prisma.contestRulesConfiguration.findUniqueOrThrow({ where: { id: rulesConfigurationId }, select: { contestType: true } });
  return readOneContestRules(prisma, { rulesConfigurationId, contestType });
}

/** Replaces a contest's stored rules in place (#2120), as a Set up rules change does. */
export async function replaceContestRules(prisma: Prisma.TransactionClient, contestId: string, rules: ContestRules): Promise<void> {
  const { rulesConfigurationId } = await prisma.contestConfiguration.findUniqueOrThrow({ where: { contestId }, select: { rulesConfigurationId: true } });
  await replaceRules(prisma, rulesConfigurationId, storedContestRules(rules));
}

/**
 * Puts a template's rules and entries-per-team limit back as the template API answered them, for a
 * test that changed them through the API (#2120).
 */
export async function restoreTemplateRules(prisma: Prisma.TransactionClient, templateId: string, { maxEntriesPerSquad, ...rules }: ContestConfigTemplateDto['configuration']): Promise<void> {
  const { rulesConfigurationId } = await prisma.contestConfigTemplate.update({ where: { id: templateId }, data: { maxEntriesPerSquad: maxEntriesPerSquad ?? null }, select: { rulesConfigurationId: true } });
  await replaceRules(prisma, rulesConfigurationId, storedContestRules(rules));
}

/** The smallest valid rules of each contest type, for a template or configuration whose rules a test does not read. */
const TEST_RULES: { [Type in ContestType]: Extract<ContestRules, { contestType: Type }> } = {
  [ContestType.TIERED]: { contestType: ContestType.TIERED, picksPerTier: 1, countedScores: 1 },
  [ContestType.BUDGET_PICK]: { contestType: ContestType.BUDGET_PICK, rosterSize: 1, countedScores: 1 },
  [ContestType.RANDOM_DRAW]: { contestType: ContestType.RANDOM_DRAW, picksPerEntry: 1, countedScores: 1 },
  [ContestType.CLUTCH_CARD]: { contestType: ContestType.CLUTCH_CARD, picksPerTier: 1, countedScores: 1 },
  [ContestType.PICK_EM]: { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP },
  [ContestType.SQUARES]: { contestType: ContestType.SQUARES, maxSquaresPerEntry: 1 },
  [ContestType.SURVIVOR]: { contestType: ContestType.SURVIVOR, lives: 1, reuseTeamsOnceAllUsed: true },
  [ContestType.BRACKET]: { contestType: ContestType.BRACKET },
};

/** Valid rules of a contest type whose settings the test does not read. */
export function testRules<Type extends ContestType>(contestType: Type): Extract<ContestRules, { contestType: Type }> {
  return TEST_RULES[contestType];
}
