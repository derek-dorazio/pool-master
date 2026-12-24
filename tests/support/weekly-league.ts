import { LEAGUE_PLAY_BY_SCORING_FAMILY } from './league-play';
/**
 * A weekly league fixture (#2142, slice 26.4): a basketball league of the test's own whose REGULAR
 * competition's weeks its provider mapping matches by calendar week, in a current and a previous
 * Season, as a migration seeds a calendar-week league. Test code only.
 */
import { PrismaSlotProviderMatchType, type PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { EventGrouping, Sport } from '@poolmaster/shared/domain';
import { competitionFor, seasonCompetitionFor } from './competitions';
import { fixtureSeasonId } from './event-edition';
import { syncLeagueTo } from './league-sync';
import { insertTestSportLeague } from './test-sport-league';

export const TIME_ZONE = 'America/New_York';
/** Each Season's opening night, the fed anchor of its Week 1: Tuesdays, 7:30 PM Eastern. */
export const OPENER_2026 = new Date('2025-10-21T23:30:00Z');
export const OPENER_2027 = new Date('2026-10-20T23:30:00Z');

/**
 * A basketball league of the test's own, synced from BALLDONTLIE's NBA, with a 2026 Season before
 * its current 2027 one, each with `weeks` REGULAR weeks: weeks 1 to `weeks - 1` matched by calendar
 * week, the last by nothing. Each Season's competition has its first game read unless told not to.
 */
export async function weeklyLeague(prisma: PrismaClient, input: { weeks: number; firstGameRead?: boolean; synced?: boolean }) {
  const league = await insertTestSportLeague(prisma, { sport: Sport.BASKETBALL, name: `Weeks ${randomUUID().slice(0, 8)}`, timeZone: TIME_ZONE, championshipYear: 2027 });
  const current = await fixtureSeasonId(prisma, league.id, 2027);
  const previous = await fixtureSeasonId(prisma, league.id, 2026);
  const mappingId = input.synced === false ? null : await syncLeagueTo(prisma, league.id, 'nba');
  // Each Season under the provider's own id for it (BALLDONTLIE names a season by the year it starts).
  if (mappingId !== null) {
    await prisma.sportLeagueSeasonProviderMapping.createMany({
      data: [[current, '2026'], [previous, '2025']].map(([sportLeagueSeasonId, providerSeasonId]) => ({ sportLeagueId: league.id, sportLeagueSeasonId, sportLeagueProviderMappingId: mappingId, providerSeasonId })),
    });
  }
  const competition = await competitionFor(prisma, { sportLeagueId: league.id, phase: 'REGULAR', code: 'REGULAR', eventGrouping: EventGrouping.EVENT_PER_SLOT });
  const { scoringFamily } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { scoringFamily: true } });
  const [matchFormat] = LEAGUE_PLAY_BY_SCORING_FAMILY[scoringFamily].matchFormats;
  const definitions = await prisma.sportLeagueCompetitionSlot.createManyAndReturn({
    data: Array.from({ length: input.weeks }, (_, index) => ({
      sportLeagueId: league.id, sportLeagueCompetitionId: competition.competitionId, key: `WEEK_${String(index + 1)}`, slotKind: 'WEEK' as const, weekNumber: index + 1,
      awardsTrophy: false, squaresEligible: false, isNeutralSite: false, seriesFormat: 'SINGLE_GAME' as const, seriesGames: 1, pairing: 'FIXED' as const, matchFormat, canEndTied: false,
    })),
    select: { id: true, weekNumber: true },
  });
  if (mappingId !== null) {
    await prisma.sportLeagueCompetitionSlotProviderMapping.createMany({
      data: definitions.slice(0, -1).map((definition) => ({
        sportLeagueId: league.id, sportLeagueCompetitionSlotId: definition.id, sportLeagueProviderMappingId: mappingId, matchType: PrismaSlotProviderMatchType.CALENDAR_WEEK,
      })),
    });
  }
  const slotsOf = async (sportLeagueSeasonId: string, firstGameAt: Date) => {
    const seasonCompetitionId = await seasonCompetitionFor(prisma, { sportLeagueId: league.id, sportLeagueSeasonId, competition });
    if (input.firstGameRead !== false) await prisma.sportLeagueSeasonCompetition.update({ where: { id: seasonCompetitionId }, data: { firstGameAt } });
    const slots = await prisma.sportLeagueSeasonCompetitionSlot.createManyAndReturn({
      data: definitions.map((definition) => ({
        sportLeagueId: league.id, sportLeagueSeasonId, sportLeagueSeasonCompetitionId: seasonCompetitionId, sportLeagueCompetitionSlotId: definition.id,
        seriesFormat: 'SINGLE_GAME' as const, seriesGames: 1, pairing: 'FIXED' as const,
      })),
      select: { id: true, sportLeagueCompetitionSlotId: true },
    });
    return new Map(slots.map((slot) => [definitions.find((definition) => definition.id === slot.sportLeagueCompetitionSlotId)?.weekNumber ?? 0, slot.id]));
  };
  const weeks = { 2027: await slotsOf(current, OPENER_2027), 2026: await slotsOf(previous, OPENER_2026) };
  return { league, current, previous, mappingId, weeks };
}
