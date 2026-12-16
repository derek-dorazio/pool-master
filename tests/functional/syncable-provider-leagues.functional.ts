import { randomUUID } from 'node:crypto';
import { createProviderLeague, listSyncableProviderLeagues } from '@poolmaster/contract/sdk';
import { ProviderLeagueResponseSchema, SyncableProviderLeagueListResponseSchema } from '@poolmaster/shared/dto';
import { ProviderCode, Sport } from '@poolmaster/shared/domain';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { expectMatchesSchema } from '../support/expect-matches-schema';
import { deleteTestSportLeagues } from '../support/test-slots';
import { syncLeagueTo } from '../support/league-sync';
import { insertTestSportLeague } from '../support/test-sport-league';

// The provider leagues a sport league may sync from (#2064), through the generated SDK: the API
// decides the list, so the settings dialog filters nothing of its own.

const sportLeagueIds: string[] = [];
const providerLeagueIds: string[] = [];

afterEach(async () => {
  await deleteTestSportLeagues(getFunctionalPrisma(), sportLeagueIds.splice(0));
  await getFunctionalPrisma().providerLeague.deleteMany({ where: { id: { in: providerLeagueIds.splice(0) } } });
  await cleanupFunctionalData();
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

describe('SDK Functional: the provider leagues a sport league may sync from', () => {
  it('lists only provider leagues of the league\'s sport, each with its provider\'s name; 404 for an unknown league and 403 for a member', async () => {
    const database = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Syncable Providers Admin' });
    await promoteToRootAdmin(admin);
    const member = await buildRegisteredUser({ displayName: 'Syncable Providers Member' });
    const league = await insertTestSportLeague(database, { sport: Sport.FOOTBALL, name: `Syncable ${randomUUID().slice(0, 8)}`, timeZone: 'America/New_York' });
    sportLeagueIds.push(league.id);
    const nfl = await database.providerLeague.findFirstOrThrow({ where: { code: 'nfl', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true, name: true } });

    const listed = expectMatchesSchema(SyncableProviderLeagueListResponseSchema, (await listSyncableProviderLeagues({ client: admin.client, path: { sportLeagueId: league.id } })).data);

    expect(listed.providerLeagues).toContainEqual({ providerLeagueId: nfl.id, providerLeagueName: nfl.name, providerName: 'BALLDONTLIE', remapTarget: false });
    const sports = await database.providerLeague.findMany({ where: { id: { in: listed.providerLeagues.map((each) => each.providerLeagueId) } }, select: { sport: { select: { sport: true } } } });
    expect(new Set(sports.map((row) => row.sport.sport))).toEqual(new Set([Sport.FOOTBALL]));

    expectFunctionalError(await listSyncableProviderLeagues({ throwOnError: false, client: admin.client, path: { sportLeagueId: randomUUID() } }), { status: 404, code: 'SPORT_LEAGUE_NOT_FOUND' });
    expectFunctionalError(await listSyncableProviderLeagues({ throwOnError: false, client: member.client, path: { sportLeagueId: league.id } }), { status: 403, code: 'ROOT_ADMIN_ACCESS_REQUIRED' });
  });

  it('marks as a re-map target every provider league a synced league may sync from but the one it syncs from, mapped to it or not, since the re-map maps it first (#2032, #3288)', async () => {
    const database = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Remap Targets Admin' });
    await promoteToRootAdmin(admin);
    const league = await insertTestSportLeague(database, { sport: Sport.FOOTBALL, name: `Remap Targets ${randomUUID().slice(0, 8)}`, timeZone: 'America/New_York' });
    sportLeagueIds.push(league.id);
    const read = async () => expectMatchesSchema(SyncableProviderLeagueListResponseSchema, (await listSyncableProviderLeagues({ client: admin.client, path: { sportLeagueId: league.id } })).data).providerLeagues;
    const targets = (listed: Awaited<ReturnType<typeof read>>) => listed.filter((each) => each.remapTarget).map((each) => each.providerLeagueId);
    const nfl = await database.providerLeague.findFirstOrThrow({ where: { code: 'nfl', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true } });
    const ncaaf = await database.providerLeague.findFirstOrThrow({ where: { code: 'ncaaf', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true } });

    // Synced from NFL and mapped to nothing else: College Football is still a target, which the re-map maps first.
    await syncLeagueTo(database, league.id, 'nfl');
    const listed = await read();
    expect(targets(listed)).toContain(ncaaf.id);
    expect(targets(listed)).not.toContain(nfl.id);
    expect(targets(listed)).toEqual(listed.filter((each) => each.providerLeagueId !== nfl.id).map((each) => each.providerLeagueId));
  });

  it('lists a provider league made after the app started at once, as every request reads the provider leagues from the database (#3384)', async () => {
    const database = getFunctionalPrisma();
    const admin = await buildRegisteredUser({ displayName: 'Late Provider League Admin' });
    await promoteToRootAdmin(admin);
    const league = await insertTestSportLeague(database, { sport: Sport.FOOTBALL, name: `Late Provider League ${randomUUID().slice(0, 8)}`, timeZone: 'America/New_York' });
    sportLeagueIds.push(league.id);
    const poolmaster = await database.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const code = `late-${randomUUID().slice(0, 8)}`;

    const made = expectMatchesSchema(ProviderLeagueResponseSchema, (await createProviderLeague({
      client: admin.client,
      path: { providerId: poolmaster.id },
      body: { code, name: `Late ${code}`, sport: Sport.FOOTBALL, quietAfterMinutes: 240, typicalGameMinutes: 200, statCorrectionHours: 72 },
    })).data).league;
    providerLeagueIds.push(made.id);
    const listed = expectMatchesSchema(SyncableProviderLeagueListResponseSchema, (await listSyncableProviderLeagues({ client: admin.client, path: { sportLeagueId: league.id } })).data);

    expect(listed.providerLeagues).toContainEqual({ providerLeagueId: made.id, providerLeagueName: `Late ${code}`, providerName: 'PoolMaster', remapTarget: false });
  });
});
