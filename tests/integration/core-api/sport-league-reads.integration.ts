/**
 * The sport league reads by question (#3981) against real Postgres: what each answers of a league,
 * whom it leaves out, how many statements it takes, and that a read of several leagues takes the
 * same for 2 as for 20. No mocks.
 */
import { randomUUID } from 'node:crypto';
import { ProviderCode, ProviderSyncKind, Sport } from '@poolmaster/shared/domain';
import type { SportLeagueRepository } from '@poolmaster/shared/db';
import { expectDefined } from '../../support/expect-defined';
import { syncLeagueTo } from '../../support/league-sync';
import { insertTestSportLeague } from '../../support/test-sport-league';
import { cleanupTestData, getPrisma, integrationAdapters, setupIntegrationTests, teardownIntegrationTests } from '../helpers';
import { expectSameStatementCount } from '../query-scaling';
import { recordStatements } from '../statement-log';

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});

const leagues = () => integrationAdapters().sportLeagues;

function insertLeague(name = `Reads Tour ${randomUUID().slice(0, 8)}`) {
  return insertTestSportLeague(getPrisma(), { sport: Sport.GOLF, name, championshipYear: 2026 });
}

describe('SportLeagueRepository — what each read answers', () => {
  it('findSettings answers the league\'s own row, with nothing of the providers its syncs read, and null for an id no league has', async () => {
    const league = await insertLeague();
    await syncLeagueTo(getPrisma(), league.id, 'pga');
    const row = await getPrisma().sportLeague.findUniqueOrThrow({ where: { id: league.id } });

    const settings = expectDefined(await leagues().findSettings(league.id));

    expect(settings).toMatchObject({ id: league.id, name: row.name, timeZone: row.timeZone, platformTierProfileId: row.platformTierProfileId, currentSeasonId: row.currentSeasonId });
    expect(settings).not.toHaveProperty('syncProviders');
    await expect(leagues().findSettings(randomUUID())).resolves.toBeNull();
  });

  it('findSyncProvidersOf answers the provider mapping each sync reads, none for an unsynced league, and null for an id no league has', async () => {
    const synced = await insertLeague();
    const unsynced = await insertLeague();
    const mappingId = await syncLeagueTo(getPrisma(), synced.id, 'pga');

    const read = expectDefined(await leagues().findSyncProvidersOf(synced.id));

    expect(read.name).toBe(synced.name);
    expect(read.syncProviders).toContainEqual({ syncKind: ProviderSyncKind.EVENTS, mapping: expect.objectContaining({ id: mappingId, providerLeagueCode: 'pga', providerCode: ProviderCode.BALLDONTLIE }) as unknown });
    await expect(leagues().findSyncProvidersOf(unsynced.id)).resolves.toMatchObject({ id: unsynced.id, syncProviders: [] });
    await expect(leagues().findSyncProvidersOf(randomUUID())).resolves.toBeNull();
  });

  it('findNames answers each league\'s name by its id and findExistingIds which ids are leagues, both leaving out an id no league has', async () => {
    const [first, second] = [await insertLeague(), await insertLeague()];
    const ids = [first.id, second.id, randomUUID()];

    await expect(leagues().findNames(ids)).resolves.toEqual(new Map([[first.id, first.name], [second.id, second.name]]));
    expect(new Set(await leagues().findExistingIds(ids))).toEqual(new Set([first.id, second.id]));
    await expect(leagues().findNames([])).resolves.toEqual(new Map());
    await expect(leagues().findExistingIds([])).resolves.toEqual([]);
  });

  it('answers a league\'s release window, its new events\' defaults, its current Season and its player tier profile from its row, and null of a league that does not exist', async () => {
    const league = await insertLeague();
    const { isActive, autoReleaseDaysBeforeStart, timeZone, platformTierProfileId, currentSeasonId } = await getPrisma().sportLeague.update({
      where: { id: league.id }, data: { timeZone: 'America/Denver', autoReleaseDaysBeforeStart: 3 },
    });
    await getPrisma().sportLeague.update({ where: { id: league.id }, data: { playerPlatformTierProfileId: platformTierProfileId } });

    await expect(leagues().existsById(league.id)).resolves.toBe(true);
    await expect(leagues().findReleaseSettings(league.id)).resolves.toEqual({ isActive, autoReleaseDaysBeforeStart, timeZone });
    await expect(leagues().findEventDefaults(league.id)).resolves.toEqual({ id: league.id, timeZone, platformTierProfileId });
    await expect(leagues().findCurrentSeason(league.id)).resolves.toEqual({ name: league.name, currentSeasonId });
    await expect(leagues().findPlayerTierProfileId(league.id)).resolves.toBe(platformTierProfileId);

    const nobody = randomUUID();
    await expect(leagues().existsById(nobody)).resolves.toBe(false);
    await expect(Promise.all([leagues().findReleaseSettings(nobody), leagues().findEventDefaults(nobody), leagues().findCurrentSeason(nobody), leagues().findPlayerTierProfileId(nobody)]))
      .resolves.toEqual([null, null, null, null]);
  });
});

describe('SportLeagueRepository — statements per read', () => {
  const POINT_READS: Record<string, (reads: SportLeagueRepository, id: string) => Promise<unknown>> = {
    existsById: (reads, id) => reads.existsById(id),
    findSettings: (reads, id) => reads.findSettings(id),
    findSyncProvidersOf: (reads, id) => reads.findSyncProvidersOf(id),
    findReleaseSettings: (reads, id) => reads.findReleaseSettings(id),
    findEventDefaults: (reads, id) => reads.findEventDefaults(id),
    findCurrentSeason: (reads, id) => reads.findCurrentSeason(id),
  };

  it.each(Object.entries(POINT_READS))('SportLeagueRepository.%s reads one league in one statement', async (_name, read) => {
    const league = await insertLeague();

    const { result, statements } = await recordStatements(() => read(leagues(), league.id));

    expect(result).toBeTruthy();
    expect(statements).toHaveLength(1);
  });

  const LIST_READS: Record<string, (reads: SportLeagueRepository, ids: string[]) => Promise<number>> = {
    findSyncProviders: async (reads, ids) => (await reads.findSyncProviders(ids)).filter((league) => league.syncProviders.length > 0).length,
    findNames: async (reads, ids) => (await reads.findNames(ids)).size,
    findExistingIds: async (reads, ids) => (await reads.findExistingIds(ids)).length,
  };

  it.each(Object.entries(LIST_READS))('SportLeagueRepository.%s reads 20 leagues, each synced by its own mapping, in the statements it reads 2 in', async (_name, read) => {
    await expectSameStatementCount({
      seed: async (rows) => {
        const ids = [];
        for (let index = 0; index < rows; index += 1) {
          const { id } = await insertLeague();
          await syncLeagueTo(getPrisma(), id, 'pga');
          ids.push(id);
        }
        return ids;
      },
      call: (ids) => read(leagues(), [...ids, randomUUID()]),
      rowsShown: (answered) => answered,
    });
  });
});
