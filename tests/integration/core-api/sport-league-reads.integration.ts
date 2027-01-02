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
const syncs = () => integrationAdapters().sportLeagueSyncs;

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

  it('SportLeagueSyncReader.findSyncProvidersOf answers the provider mapping each sync reads, none for an unsynced league, and null for an id no league has', async () => {
    const synced = await insertLeague();
    const unsynced = await insertLeague();
    const mappingId = await syncLeagueTo(getPrisma(), synced.id, 'pga');

    const read = expectDefined(await syncs().findSyncProvidersOf(synced.id));

    expect(read.name).toBe(synced.name);
    expect(read.syncProviders).toContainEqual({ syncKind: ProviderSyncKind.EVENTS, mapping: expect.objectContaining({ id: mappingId, providerLeagueCode: 'pga', providerCode: ProviderCode.BALLDONTLIE }) as unknown });
    await expect(syncs().findSyncProvidersOf(unsynced.id)).resolves.toMatchObject({ id: unsynced.id, syncProviders: [] });
    await expect(syncs().findSyncProvidersOf(randomUUID())).resolves.toBeNull();
  });

  it('findNames answers each league\'s name by its id and findExistingIds which ids are leagues, both leaving out an id no league has', async () => {
    const [first, second] = [await insertLeague(), await insertLeague()];
    const ids = [first.id, second.id, randomUUID()];

    await expect(leagues().findNames(ids)).resolves.toEqual(new Map([[first.id, first.name], [second.id, second.name]]));
    expect(new Set(await leagues().findExistingIds(ids))).toEqual(new Set([first.id, second.id]));
    await expect(leagues().findNames([])).resolves.toEqual(new Map());
    await expect(leagues().findExistingIds([])).resolves.toEqual([]);
  });

  it('findActiveNames answers the id and name of each league that is on, by its place in the sport and then its name, and leaves out one turned off', async () => {
    const tag = randomUUID().slice(0, 8);
    const [second, first, last, off] = [await insertLeague(`Names B ${tag}`), await insertLeague(`Names A ${tag}`), await insertLeague(`Names 0 ${tag}`), await insertLeague(`Names C ${tag}`)];
    const ours = [second.id, first.id, last.id, off.id];
    await getPrisma().sportLeague.updateMany({ where: { id: { in: ours } }, data: { displayOrder: 900 } });
    await getPrisma().sportLeague.update({ where: { id: last.id }, data: { displayOrder: 901 } });
    await getPrisma().sportLeague.update({ where: { id: off.id }, data: { isActive: false } });

    const names = await leagues().findActiveNames();
    // The suites' shared clean-up keeps every league that has a place, as a seeded one does, so these give theirs up.
    await getPrisma().sportLeague.updateMany({ where: { id: { in: ours } }, data: { displayOrder: null } });

    expect(names.filter(({ id }) => ours.includes(id))).toEqual([first, second, last].map(({ id, name }) => ({ id, name })));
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

  it('PrismaSportLeagueRepository.findLockSettings answers the league\'s time zone and lock profile, and null for an id no league has', async () => {
    const league = await insertLeague();
    const { timeZone, platformLockProfileId } = await getPrisma().sportLeague.update({ where: { id: league.id }, data: { timeZone: 'America/Denver' } });

    await expect(leagues().findLockSettings(league.id)).resolves.toEqual({ timeZone, platformLockProfileId });
    await expect(leagues().findLockSettings(randomUUID())).resolves.toBeNull();
  });
});

describe('SportLeagueRepository — what each sync read answers', () => {
  it('findSyncRows answers the mapping each kind of sync reads in the kinds\' order, none for an unsynced league, and leaves out an id no league has', async () => {
    const [synced, unsynced] = [await insertLeague(), await insertLeague()];
    const mappingId = await syncLeagueTo(getPrisma(), synced.id, 'pga');
    const { providerLeagueId } = await getPrisma().sportLeagueProviderMapping.findUniqueOrThrow({ where: { id: mappingId } });

    const rows = new Map((await leagues().findSyncRows([synced.id, unsynced.id, randomUUID()])).map((row) => [row.id, row]));

    expect(rows.size).toBe(2);
    expect(rows.get(synced.id)?.syncs).toEqual(Object.values(ProviderSyncKind).map((syncKind) => ({ syncKind, mapping: { id: mappingId, providerLeagueId } })));
    expect(rows.get(unsynced.id)?.syncs).toEqual([]);
    await expect(leagues().findSyncRows([])).resolves.toEqual([]);
  });

  it('findSyncedRows, findSyncedReading and findSyncedEventsProviderLeagueIds answer an active synced league, and leave out one switched off and one not synced', async () => {
    const [synced, off, unsynced] = [await insertLeague(), await insertLeague(), await insertLeague()];
    const mappingId = await syncLeagueTo(getPrisma(), synced.id, 'pga');
    await syncLeagueTo(getPrisma(), off.id, 'pga');
    await getPrisma().sportLeague.update({ where: { id: off.id }, data: { isActive: false } });
    const { providerLeagueId } = await getPrisma().sportLeagueProviderMapping.findUniqueOrThrow({ where: { id: mappingId } });
    const ours = [synced.id, off.id, unsynced.id];

    expect((await leagues().findSyncedRows()).map((row) => row.id).filter((id) => ours.includes(id))).toEqual([synced.id]);
    expect((await leagues().findSyncedReading(providerLeagueId, ProviderSyncKind.SCORES)).filter((id) => ours.includes(id))).toEqual([synced.id]);
    await expect(leagues().findSyncedEventsProviderLeagueIds([...ours, randomUUID()])).resolves.toEqual(new Map([[synced.id, providerLeagueId]]));
    await expect(leagues().findSyncedEventsProviderLeagueIds([])).resolves.toEqual(new Map());
    await expect(leagues().findSyncedProviderLeagueIds(synced.id)).resolves.toEqual([providerLeagueId]);
    await expect(leagues().findSyncedProviderLeagueIds(unsynced.id)).resolves.toEqual([]);
  });

  it('findFeedLeague answers null for an id no league has', async () => {
    await expect(leagues().findFeedLeague(randomUUID())).resolves.toBeNull();
  });
});

describe('SportLeagueRepository — statements per read', () => {
  const POINT_READS: Record<string, (reads: SportLeagueRepository, id: string) => Promise<unknown>> = {
    existsById: (reads, id) => reads.existsById(id),
    findSettings: (reads, id) => reads.findSettings(id),
    findFeedLeague: (reads, id) => reads.findFeedLeague(id),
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
    findSyncRows: async (reads, ids) => (await reads.findSyncRows(ids)).filter((league) => league.syncs.length > 0).length,
    findSyncedEventsProviderLeagueIds: async (reads, ids) => (await reads.findSyncedEventsProviderLeagueIds(ids)).size,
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
