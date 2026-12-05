/**
 * Every contest setup is one sport league's (#1825), seeded by the migration that adds the league.
 * A test that builds a sport league of its own through the admin API gets none, so it copies a
 * seeded league's setups onto it, as that migration would. The test deletes them before it
 * deletes the league: a league with setups cannot be deleted.
 */
import type { PrismaClient } from '@prisma/client';
import { copiedScoringConfigurationId } from './scoring-configuration';
import { copiedRulesConfigurationId } from './rules-configuration';

export async function copyContestSetups(
  db: Pick<PrismaClient, 'sportLeague' | 'contestConfigTemplate' | 'contestScoringConfiguration' | 'contestScoringTiebreaker' | 'contestRulesConfiguration' | 'contestRulesTierPicks' | 'contestRulesBudgetPick' | 'contestRulesRandomDraw' | 'contestRulesPickEm' | 'contestRulesSurvivor' | 'contestRulesSquares'>,
  input: { fromSportLeagueName: string; toSportLeagueId: string },
): Promise<void> {
  const to = await db.sportLeague.findUniqueOrThrow({ where: { id: input.toSportLeagueId }, select: { sportId: true } });
  const from = await db.sportLeague.findUniqueOrThrow({
    where: { sportId_name: { sportId: to.sportId, name: input.fromSportLeagueName } },
    select: { contestConfigTemplates: true },
  });
  // Each copy points at a scoring configuration of its own holding the same tiebreaker (#2018),
  const scoringConfigurationIds = new Map<string, string>();
  // and rules of its own (#2120).
  const rulesConfigurationIds = new Map<string, string>();
  for (const template of from.contestConfigTemplates) {
    scoringConfigurationIds.set(template.id, await copiedScoringConfigurationId(db, template.scoringConfigurationId));
    rulesConfigurationIds.set(template.id, await copiedRulesConfigurationId(db, template.rulesConfigurationId));
  }
  await db.contestConfigTemplate.createMany({
    data: from.contestConfigTemplates.map(({ id, createdAt: _createdAt, updatedAt: _updatedAt, scoringConfigurationId: _scoringConfigurationId, rulesConfigurationId: _rulesConfigurationId, ...template }) => ({
      ...template,
      sportLeagueId: input.toSportLeagueId,
      scoringConfigurationId: scoringConfigurationIds.get(id) as string,
      rulesConfigurationId: rulesConfigurationIds.get(id) as string,
    })),
  });
}

/** A seeded sport league's id by its name: the PGA TOUR, whose setups a golf test creates from. */
export async function seededSportLeagueId(
  db: Pick<PrismaClient, 'sportLeague'>,
  sport: 'GOLF' | 'HORSE_RACING',
  name: string,
): Promise<string> {
  return (await db.sportLeague.findFirstOrThrow({ where: { name, sport: { sport } }, select: { id: true } })).id;
}
