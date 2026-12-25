/**
 * A player's roster row (#2025, plan §4, #2337) against real Postgres: one row per Season and
 * player, naming their team as its row in the same Season's team list and their position by id,
 * every key held inside one sport league and the team inside the row's Season. No mocks.
 */
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { ParticipantType, Sport } from '@poolmaster/shared/domain';
import { cleanupTestData, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { fixtureSeasonId } from '../../support/event-edition';
import { insertTestSportLeague } from '../../support/test-sport-league';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

/** A football league of the test's own with its current Season, a QB position, a team and a player. */
async function footballLeague(name: string) {
  const prisma = getPrisma();
  const league = await insertTestSportLeague(prisma, { sport: Sport.FOOTBALL, name: `${name} ${randomUUID().slice(0, 8)}` });
  const { currentSeasonId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error('the test league has no current Season');
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'QB', displayOrder: 1, isFieldEligible: true } });
  const participant = (participantName: string, participantType: ParticipantType) => prisma.sportLeagueParticipant.create({
    data: { sportLeagueId: league.id, name: participantName, participantType },
  });
  const team = await participant('Kansas City Chiefs', ParticipantType.TEAM);
  const player = await participant('Patrick Mahomes', ParticipantType.INDIVIDUAL);
  const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: currentSeasonId, participantId: team.id }, select: { id: true } });
  return { league, seasonId: currentSeasonId, position, team, seasonTeam, player };
}

const SEEN = new Date('2027-09-01T12:00:00.000Z');

describe('a player\'s roster row', () => {
  it('names their team as the Season\'s team row and their position, and the Season team reads its players through it', async () => {
    const { league, seasonId, position, seasonTeam, player } = await footballLeague('Roster League');
    const prisma = getPrisma();

    await prisma.sportLeagueSeasonTeamRosterPlayer.create({
      data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: player.id, seasonTeamId: seasonTeam.id, sportLeaguePositionId: position.id, lastSeenAt: SEEN },
    });

    const players = await prisma.sportLeagueSeasonTeam.findUniqueOrThrow({
      where: { id: seasonTeam.id },
      select: { team: { select: { name: true } }, rosterRows: { select: { player: { select: { name: true } }, position: { select: { code: true } }, lastSeenAt: true } } },
    });
    expect(players).toEqual({ team: { name: 'Kansas City Chiefs' }, rosterRows: [{ player: { name: 'Patrick Mahomes' }, position: { code: 'QB' }, lastSeenAt: SEEN }] });
  });

  it('refuses a team row of another Season of the same league', async () => {
    const { league, seasonId, position, team, player } = await footballLeague('Season Team League');
    const prisma = getPrisma();
    const earlierSeasonId = await fixtureSeasonId(prisma, league.id, 2020);
    const earlierTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: earlierSeasonId, participantId: team.id }, select: { id: true } });

    await expect(prisma.sportLeagueSeasonTeamRosterPlayer.create({
      data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: player.id, seasonTeamId: earlierTeam.id, sportLeaguePositionId: position.id, lastSeenAt: SEEN },
    })).rejects.toThrow(/sport_league_season_team_roster_players_season_team_fkey/);
  });

  it('refuses a second row for the same player in one Season', async () => {
    const { league, seasonId, position, seasonTeam, player } = await footballLeague('One Row League');
    const prisma = getPrisma();
    const row = { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: player.id, seasonTeamId: seasonTeam.id, sportLeaguePositionId: position.id, lastSeenAt: SEEN };

    await prisma.sportLeagueSeasonTeamRosterPlayer.create({ data: row });

    await expect(prisma.sportLeagueSeasonTeamRosterPlayer.create({ data: row })).rejects.toThrow(/Unique constraint/);
  });

  it('refuses a team, a position or a Season of another sport league', async () => {
    const home = await footballLeague('Home League');
    const away = await footballLeague('Away League');
    const prisma = getPrisma();
    const row = {
      sportLeagueId: home.league.id,
      sportLeagueSeasonId: home.seasonId,
      participantId: home.player.id,
      seasonTeamId: home.seasonTeam.id,
      sportLeaguePositionId: home.position.id,
      lastSeenAt: SEEN,
    };

    await expect(prisma.sportLeagueSeasonTeamRosterPlayer.create({ data: { ...row, seasonTeamId: away.seasonTeam.id } }))
      .rejects.toThrow(/sport_league_season_team_roster_players_season_team_fkey/);
    await expect(prisma.sportLeagueSeasonTeamRosterPlayer.create({ data: { ...row, sportLeaguePositionId: away.position.id } }))
      .rejects.toThrow(/sport_league_season_team_roster_players_position_fkey/);
    await expect(prisma.sportLeagueSeasonTeamRosterPlayer.create({ data: { ...row, sportLeagueSeasonId: away.seasonId } }))
      .rejects.toThrow(/sport_league_season_team_roster_players_season_fkey/);
    await expect(prisma.sportLeagueSeasonTeamRosterPlayer.count({ where: { sportLeagueId: home.league.id } })).resolves.toBe(0);
  });
});
