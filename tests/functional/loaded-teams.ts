import { listEventParticipants, type Client } from '@poolmaster/contract/sdk';
import type { Sport } from '@poolmaster/shared/domain';
import { getFunctionalPrisma } from './setup';
import { unmappedSlotFor } from '../support/sync-slots';
import { headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekOfGames, type TestDataLeague } from '../support/test-data-league';

/**
 * A league of the test's own whose teams the feed sent (#3291): `teams` (an even number of them,
 * each named as given) loaded as test data documents with one week of games between them, two a
 * game. Answers the league and each team's participant, by the name given.
 */
export async function loadedTeams(
  admin: Client,
  input: { sport: Sport; leagueName: string; teams: readonly string[] },
): Promise<{ league: TestDataLeague; eventId: string; teamIdOf(name: string): string }> {
  const database = getFunctionalPrisma();
  const league = await testDataLeague(database, { sport: input.sport, name: input.leagueName });
  const { key: slotKey } = await unmappedSlotFor(database, { sportLeagueId: league.sportLeagueId, seasonIds: [league.seasonId] });
  const calendar = testDataCalendar();
  const week = weekOfGames({
    externalId: 'week',
    name: `${input.leagueName} Week`,
    slotKey,
    teams: input.teams,
    kickoffs: input.teams.filter((_, index) => index % 2 === 0).map((_, index) => calendar.at(0, 14 + index * 2)),
  });
  await headToHeadSeason(league, calendar, { teams: input.teams.map((name) => ({ externalId: name, name })), events: [week] }).load(admin);
  const eventId = await loadedEventId(admin, league, week.externalId);
  const field = (await listEventParticipants({ client: admin, path: { eventId } })).data.participants;
  return {
    league,
    eventId,
    teamIdOf: (name) => {
      const row = field.find((each) => each.participant.name === name);
      if (row === undefined) throw new Error(`The loaded week has no team "${name}"`);
      return row.participantId;
    },
  };
}
