import { listEventParticipants, listSportLeagueParticipants, type Client } from '@poolmaster/contract/sdk';
import type { Sport } from '@poolmaster/shared/domain';
import { getFunctionalPrisma } from './setup';
import { unmappedSlotFor } from '../support/sync-slots';
import { headToHeadSeason, loadedEventId, testDataCalendar, testDataLeague, weekOfGames, type TestDataLeague } from '../support/test-data-league';

/** The one position a loaded roster's players play. */
const ROSTER_POSITION = 'K';

/**
 * The league's position `code`: the league's set-up, as a migration gives a league its positions.
 * The load's identity mappings then name it at the test data provider, which lets the league take
 * a ROSTER document.
 */
async function addPosition(league: TestDataLeague, code: string): Promise<void> {
  await getFunctionalPrisma().sportLeaguePosition.create({ data: { sportLeagueId: league.sportLeagueId, code, displayOrder: 1, isFieldEligible: true } });
}

/**
 * A league of the test's own whose teams the feed sent (#3291): `teams` (an even number of them,
 * each named as given) loaded as test data documents with one week of games between them, two a
 * game, and with `players`, a roster of those players on the first team. Answers the league and
 * each team's or player's participant, by the name given.
 */
export async function loadedTeams(
  admin: Client,
  input: { sport: Sport; leagueName: string; teams: readonly string[]; players?: readonly string[] },
): Promise<{ league: TestDataLeague; eventId: string; teamIdOf(name: string): string; playerIdOf(name: string): Promise<string> }> {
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
  const players = input.players ?? [];
  if (players.length > 0) await addPosition(league, ROSTER_POSITION);
  const roster = players.map((name) => ({ externalId: name, name, teamExternalId: input.teams[0] ?? null, positionCode: ROSTER_POSITION }));
  await headToHeadSeason(league, calendar, { teams: input.teams.map((name) => ({ externalId: name, name })), events: [week], ...(roster.length > 0 && { roster }) }).load(admin);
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
    playerIdOf: async (name) => {
      const players = (await listSportLeagueParticipants({ client: admin, path: { sportLeagueId: league.sportLeagueId } })).data.participants;
      const player = players.find((each) => each.name === name);
      if (player === undefined) throw new Error(`The loaded roster has no player "${name}"`);
      return player.id;
    },
  };
}
