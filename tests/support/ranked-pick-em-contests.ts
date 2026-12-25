import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { ContestType, PickEmMode, type ContestStatus } from '@poolmaster/shared/domain';
import { fixtureTemplateId, seasonYearOf } from './contest-rows';
import { newRulesConfigurationId } from './rules-configuration';
import { templateScoringConfigurationId } from './scoring-configuration';

/**
 * A pick'em contest in a sport league's Season, written straight to the database with its status
 * and its ranked top N (#2165; null counts every game), in a league of its own with one member,
 * covering the Season slots given (#3898). Test code only.
 */
export async function createPickEmContestRow(
  prisma: PrismaClient,
  contest: { sportLeagueId: string; sportLeagueSeasonId: string; name: string; status: ContestStatus; rankedTopN: number | null; seasonSlotIds?: readonly string[] },
): Promise<{ id: string }> {
  const suffix = randomUUID().slice(0, 8);
  const league = await prisma.league.create({ data: { cupName: 'Test Cup', leagueCode: `RPE${suffix.toUpperCase()}`, name: `Ranked Pick'em League ${suffix}` }, select: { id: true } });
  const row = await prisma.contest.create({
    data: {
      leagueId: league.id,
      sportLeagueSeasonId: contest.sportLeagueSeasonId,
      championshipYear: await seasonYearOf(prisma, contest.sportLeagueSeasonId),
      name: contest.name,
      status: contest.status,
      contestType: ContestType.PICK_EM,
      seasonSlots: { create: (contest.seasonSlotIds ?? []).map((sportLeagueSeasonCompetitionSlotId) => ({ sportLeagueSeasonCompetitionSlotId })) },
    },
    select: { id: true },
  });
  const templateId = await fixtureTemplateId(prisma, { sportLeagueId: contest.sportLeagueId, contestType: ContestType.PICK_EM });
  await prisma.contestConfiguration.create({
    data: {
      contestId: row.id,
      templateId,
      scoringConfigurationId: await templateScoringConfigurationId(prisma, templateId),
      rulesConfigurationId: await newRulesConfigurationId(prisma, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: contest.rankedTopN }),
    },
  });
  return row;
}
