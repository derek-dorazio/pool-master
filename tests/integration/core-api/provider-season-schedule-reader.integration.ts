/**
 * The provider Season reads (#2025, #2026, #2142, #2182) against real Postgres: each reads the
 * league's selected provider league from its row, asks the provider for that league and the
 * provider's own Season or game ids, and refuses a league that does not exist. The provider is a
 * fake standing in for BALLDONTLIE; the league rows are real. No mocks of the database.
 */
import { randomUUID } from 'node:crypto';
import { ParticipantType, ProviderSeasonType, ProviderSyncKind, Sport, StartPrecision } from '@poolmaster/shared/domain';
import { ProviderSeasonScheduleReader } from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { cleanupTestData, getAppPrisma, integrationAdapters, getPrisma, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { SYNCED_PROVIDER_CODE, syncLeagueTo, syncMappingIdOf, syncSeasonsTo } from '../../support/league-sync';
import { post, reg } from '../../support/provider-places';
import { syncSlotsFor } from '../../support/sync-slots';
import { sportPlay } from '../../support/sport-play';
import { deleteTestSportLeagues } from '../../support/test-slots';
import { seededBalldontlieLeague } from '../../support/balldontlie-provider-rows';
import { allRead } from '../../support/feed-rows';

const leagues: string[] = [];
beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await deleteTestSportLeagues(getPrisma(), leagues);
  await cleanupTestData();
  await teardownIntegrationTests();
});

const SPAN = { startsAt: new Date('2026-10-01T00:00:00Z'), endsAt: new Date('2026-10-08T00:00:00Z') };
const seeds = [{ externalId: 't-1', seed: 1, groupValue: 'East' }];
const games = [{ providerGameId: 'g-1', startsAt: new Date('2026-10-02T00:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: false, teams: ['t-1', 't-2'] }];
const roster = allRead([{ externalId: 'p-1', name: 'A Player', teamExternalId: 't-1', teamName: 'A Team', positionCode: 'G' }]);
const boxScores = allRead([{ providerGameId: 'g-1', playerExternalId: 'p-1', playerName: 'A Player' }]);
const provider = fakeSportDataProvider({
  providerCode: SYNCED_PROVIDER_CODE,
  getPlayoffSeeds: jest.fn().mockResolvedValue(seeds),
  getRegularSeasonGames: jest.fn().mockResolvedValue(allRead(games)),
  getRoster: jest.fn().mockResolvedValue(roster),
  getBoxScores: jest.fn().mockResolvedValue(boxScores),
});
const reader = () => {
  const { sportLeagueSyncs, providerDefinitionMappings, sportLeagueSeasons } = integrationAdapters(getAppPrisma());
  return new ProviderSeasonScheduleReader({ syncs: sportLeagueSyncs, definitionMappings: providerDefinitionMappings, seasons: sportLeagueSeasons }, registryWith(provider));
};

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
    expect(provider.getPlayoffSeeds).toHaveBeenLastCalledWith(Sport.BASKETBALL, { providerLeague: seededBalldontlieLeague('nba'), providerSeasonId: '2026' });
    await expect(reader().listPlayoffSeeds(randomUUID(), '2026')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND' });
  });
});

describe('ProviderSeasonScheduleReader.listRegularSeasonGames', () => {
  it('asks the league\'s selected provider league for the Season\'s games in the span, and refuses a league that does not exist', async () => {
    const sportLeagueId = await syncedLeague();

    await expect(reader().listRegularSeasonGames(sportLeagueId, '2026', SPAN)).resolves.toEqual(allRead(games));
    expect(provider.getRegularSeasonGames).toHaveBeenLastCalledWith(Sport.BASKETBALL, SPAN, { providerLeague: seededBalldontlieLeague('nba'), providerSeasonId: '2026' });
    await expect(reader().listRegularSeasonGames(randomUUID(), '2026', SPAN)).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND' });
  });
});

describe('ProviderSeasonScheduleReader.listSeasonRoster', () => {
  it('asks the league\'s selected provider league for the Season\'s roster, and refuses a league that does not exist', async () => {
    const sportLeagueId = await syncedLeague();

    await expect(reader().listSeasonRoster(sportLeagueId, '2026')).resolves.toEqual(roster);
    expect(provider.getRoster).toHaveBeenLastCalledWith(Sport.BASKETBALL, { providerLeague: seededBalldontlieLeague('nba'), providerSeasonId: '2026' });
    await expect(reader().listSeasonRoster(randomUUID(), '2026')).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND' });
  });
});

describe('ProviderSeasonScheduleReader.listBoxScores', () => {
  it('asks the league\'s selected provider league for the games\' box scores by the provider\'s game ids, and refuses a league that does not exist', async () => {
    const sportLeagueId = await syncedLeague();

    await expect(reader().listBoxScores(sportLeagueId, 'e-1', ['g-1'])).resolves.toEqual(boxScores);
    expect(provider.getBoxScores).toHaveBeenLastCalledWith(Sport.BASKETBALL, { providerLeague: seededBalldontlieLeague('nba'), eventReadId: 'e-1', providerGameIds: ['g-1'] });
    await expect(reader().listBoxScores(randomUUID(), 'e-1', ['g-1'])).rejects.toMatchObject({ code: 'SPORT_LEAGUE_NOT_FOUND' });
  });
});

describe('SportLeagueRepository', () => {

  describe('SportLeagueSyncReader.findFeedSource', () => {
    it('reads the league\'s name, sport, participant type and selected provider mapping, and null for a league that does not exist', async () => {
      const sportLeagueId = await syncedLeague();
      const { name } = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: sportLeagueId }, select: { name: true } });

      const source = await integrationAdapters(getAppPrisma()).sportLeagueSyncs.findFeedSource(sportLeagueId);

      expect(source).toEqual({
        name,
        sport: Sport.BASKETBALL,
        participantType: ParticipantType.TEAM,
        syncProviders: expect.arrayContaining([{ syncKind: ProviderSyncKind.EVENTS, mapping: expect.objectContaining({ providerLeagueCode: 'nba', providerCode: SYNCED_PROVIDER_CODE }) as unknown }]) as unknown,
      });
      await expect(integrationAdapters(getAppPrisma()).sportLeagueSyncs.findFeedSource(randomUUID())).resolves.toBeNull();
    });
  });

  describe('what a Season\'s slate is asked for by', () => {
    it('names each season type the mapping\'s SEASON_PLACE slots name once, in season order, and spans the windows of the asked Season\'s date-window slots only', async () => {
      const prisma = getPrisma();
      const sportLeagueId = await syncedLeague();
      const eventsMappingId = await syncMappingIdOf(prisma, sportLeagueId);
      const sportLeagueProviderMappingId = eventsMappingId as string;
      const [season2027, season2028] = await syncSeasonsTo(prisma, sportLeagueId, sportLeagueProviderMappingId, [2027, 2028]);
      const slots = { sportLeagueId, sportLeagueProviderMappingId, covered: false };
      await syncSlotsFor(prisma, { ...slots, place: post(1), seasonIds: [season2027] });
      await syncSlotsFor(prisma, { ...slots, place: reg(2), seasonIds: [season2027] });
      await syncSlotsFor(prisma, { ...slots, place: post(3), seasonIds: [season2027] });
      const window = (startsAt: string, endsAt: string) => ({ startsAt: new Date(startsAt), endsAt: new Date(endsAt), status: 'CONFIRMED' as const });
      await syncSlotsFor(prisma, { ...slots, place: null, seasonIds: [season2027], window: window('2027-03-10T00:00:00Z', '2027-03-12T00:00:00Z') });
      await syncSlotsFor(prisma, { ...slots, place: null, seasonIds: [season2027], window: window('2027-03-05T00:00:00Z', '2027-03-08T00:00:00Z') });
      await syncSlotsFor(prisma, { ...slots, place: null, seasonIds: [season2028], window: window('2028-03-01T00:00:00Z', '2028-03-30T00:00:00Z') });

      const { providerDefinitionMappings, sportLeagueSeasons } = integrationAdapters(getAppPrisma());
      await expect(providerDefinitionMappings.findSeasonTypes(sportLeagueProviderMappingId)).resolves.toEqual([ProviderSeasonType.REGULAR_SEASON, ProviderSeasonType.POSTSEASON]);
      await expect(sportLeagueSeasons.findDateWindowSpan(sportLeagueProviderMappingId, '2027')).resolves.toEqual({ startsAt: new Date('2027-03-05T00:00:00Z'), endsAt: new Date('2027-03-12T00:00:00Z') });
      await expect(sportLeagueSeasons.findDateWindowSpan(sportLeagueProviderMappingId, '2029')).resolves.toBeNull();
    });
  });
});
