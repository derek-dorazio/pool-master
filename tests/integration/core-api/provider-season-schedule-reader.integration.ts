/**
 * The provider Season reads (#2025, #2026, #2142, #2182) against real Postgres: each reads the
 * league's selected provider league from its row, asks the provider for that league and the
 * provider's own Season or game ids, and refuses a league that does not exist. The provider is a
 * fake standing in for BALLDONTLIE; the league rows are real. No mocks of the database.
 */
import { randomUUID } from 'node:crypto';
import { Sport } from '@poolmaster/shared/domain';
import { ProviderSeasonScheduleReader } from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { cleanupTestData, getAppPrisma, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { SYNCED_PROVIDER_ID, syncLeagueTo } from '../../support/league-sync';
import { sportPlay } from '../../support/sport-play';
import { deleteTestSportLeagues } from '../../support/test-slots';

const leagues: string[] = [];
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await deleteTestSportLeagues(getPrisma(), leagues);
  await cleanupTestData();
  await teardownIntegrationTests();
});

const SPAN = { startsAt: new Date('2026-10-01T00:00:00Z'), endsAt: new Date('2026-10-08T00:00:00Z') };
const seeds = [{ externalId: 't-1', seed: 1, groupValue: 'East' }];
const games = [{ providerGameId: 'g-1', startsAt: new Date('2026-10-02T00:00:00Z'), completed: false, teams: ['t-1', 't-2'] }];
const roster = [{ externalId: 'p-1', name: 'A Player', teamExternalId: 't-1', teamName: 'A Team', positionCode: 'G' }];
const boxScores = [{ providerGameId: 'g-1', playerExternalId: 'p-1', playerName: 'A Player' }];
const provider = fakeSportDataProvider({
  providerId: SYNCED_PROVIDER_ID,
  getPlayoffSeeds: jest.fn().mockResolvedValue(seeds),
  getRegularSeasonGames: jest.fn().mockResolvedValue(games),
  getRoster: jest.fn().mockResolvedValue(roster),
  getBoxScores: jest.fn().mockResolvedValue(boxScores),
});
const reader = () => new ProviderSeasonScheduleReader(getAppPrisma(), registryWith(provider));

/** A basketball league of its own synced from BALLDONTLIE's NBA. */
async function syncedLeague() {
  const prisma = getPrisma();
  const sport = await prisma.sport.findUniqueOrThrow({ where: { sport: Sport.BASKETBALL }, select: { id: true } });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.BASKETBALL), sportId: sport.id, name: `Schedule Reader ${randomUUID().slice(0, 8)}` },
  });
  leagues.push(league.id);
  await syncLeagueTo(prisma, league.id, 'nba');
  return league.id;
}

describe('ProviderSeasonScheduleReader.listPlayoffSeeds', () => {
  it('asks the league\'s selected provider league for the Season\'s seeds by the provider\'s Season id, and refuses a league that does not exist', async () => {
    const sportLeagueId = await syncedLeague();

    await expect(reader().listPlayoffSeeds(sportLeagueId, '2026')).resolves.toEqual(seeds);
    expect(provider.getPlayoffSeeds).toHaveBeenLastCalledWith(Sport.BASKETBALL, { providerLeagueCode: 'nba', providerSeasonId: '2026' });
    await expect(reader().listPlayoffSeeds(randomUUID(), '2026')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProviderSeasonScheduleReader.listRegularSeasonGames', () => {
  it('asks the league\'s selected provider league for the Season\'s games in the span, and refuses a league that does not exist', async () => {
    const sportLeagueId = await syncedLeague();

    await expect(reader().listRegularSeasonGames(sportLeagueId, '2026', SPAN)).resolves.toEqual(games);
    expect(provider.getRegularSeasonGames).toHaveBeenLastCalledWith(Sport.BASKETBALL, SPAN, { providerLeagueCode: 'nba', providerSeasonId: '2026' });
    await expect(reader().listRegularSeasonGames(randomUUID(), '2026', SPAN)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProviderSeasonScheduleReader.listSeasonRoster', () => {
  it('asks the league\'s selected provider league for the Season\'s roster, and refuses a league that does not exist', async () => {
    const sportLeagueId = await syncedLeague();

    await expect(reader().listSeasonRoster(sportLeagueId, '2026')).resolves.toEqual(roster);
    expect(provider.getRoster).toHaveBeenLastCalledWith(Sport.BASKETBALL, { providerLeagueCode: 'nba', providerSeasonId: '2026' });
    await expect(reader().listSeasonRoster(randomUUID(), '2026')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});

describe('ProviderSeasonScheduleReader.listBoxScores', () => {
  it('asks the league\'s selected provider league for the games\' box scores by the provider\'s game ids, and refuses a league that does not exist', async () => {
    const sportLeagueId = await syncedLeague();

    await expect(reader().listBoxScores(sportLeagueId, ['g-1'])).resolves.toEqual(boxScores);
    expect(provider.getBoxScores).toHaveBeenLastCalledWith(Sport.BASKETBALL, { providerLeagueCode: 'nba', providerGameIds: ['g-1'] });
    await expect(reader().listBoxScores(randomUUID(), ['g-1'])).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND', statusCode: 404 });
  });
});
