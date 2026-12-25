import { randomUUID } from 'node:crypto';
import {
  changeProviderSyncFindingStatus,
  mapProviderSyncFindingParticipant,
  queueProviderRemap,
  selectSyncProviders,
} from '@poolmaster/contract/sdk';
import {
  BackgroundJobStatus,
  BackgroundJobType,
  ProviderCode,
  ProviderSyncFindingKind,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  Sport,
  PositionProviderCodeMeaning,
} from '@poolmaster/shared/domain';
import { buildRegisteredUser, promoteToRootAdmin } from './builders';
import { cleanupFunctionalData, disconnectFunctionalPrisma, expectFunctionalError, getFunctionalPrisma } from './setup';
import { syncLeagueTo, syncMappingIdOf } from '../support/league-sync';
import { deleteTestSportLeagues } from '../support/test-slots';
import { insertTestSportLeague } from '../support/test-sport-league';
import { deleteTestDataLeagues } from '../support/test-data-league';
import { loadedTeams } from './loaded-teams';

// A provider switch (#2032, slice 28) through the generated SDK: a root admin maps the league to
// another provider league, runs re-mapping, sees the switch refused while what it raised is open,
// and switches once it is cleared; and "map to" on a player the new provider league sends that the
// re-map could not match maps it and resolves the finding. Both provider leagues are BALLDONTLIE's,
// the only provider with a row; a second vendor's re-map is #2517's.

const RUN = `provider-switch-${Date.now()}`;
const JOB_WAIT_MS = 30_000;
const sportLeagueIds: string[] = [];
const loadedSportLeagueIds: string[] = [];

afterEach(async () => {
  const database = getFunctionalPrisma();
  await database.providerSyncFinding.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await database.participantProviderMapping.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await database.participant.deleteMany({ where: { sportLeagueId: { in: sportLeagueIds } } });
  await deleteTestSportLeagues(database, sportLeagueIds.splice(0));
  await cleanupFunctionalData();
  // The loaded roster's league, its findings first.
  await database.providerSyncFinding.deleteMany({ where: { sportLeagueId: { in: loadedSportLeagueIds.splice(0) } } });
  await deleteTestDataLeagues(database);
});

afterAll(async () => {
  await disconnectFunctionalPrisma();
});

async function rootAdminClient() {
  const admin = await buildRegisteredUser({ displayName: `Provider Switch Admin ${RUN}` });
  await promoteToRootAdmin(admin);
  return admin;
}

/**
 * A football league synced from BALLDONTLIE's NFL and also mapped to its College Football league,
 * as the settings Save leaves it once a root admin adds the second mapping, with the current
 * Season mapped at both.
 */
async function footballLeagueMappedTwice() {
  const database = getFunctionalPrisma();
  const league = await insertTestSportLeague(database, { sport: Sport.FOOTBALL, name: `Switch ${RUN} ${randomUUID().slice(0, 8)}`, timeZone: 'America/New_York' });
  sportLeagueIds.push(league.id);
  const currentMappingId = await syncLeagueTo(database, league.id, 'nfl');
  const { currentSeasonId } = await database.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { currentSeasonId: true } });
  if (currentSeasonId === null) throw new Error(`${league.name} has no current Season`);
  await database.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: currentSeasonId, sportLeagueProviderMappingId: currentMappingId, providerSeasonId: '2026' } });
  const next = await database.providerLeague.findFirstOrThrow({ where: { code: 'ncaaf', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true } });
  const { id: nextMappingId } = await database.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.id, providerLeagueId: next.id }, select: { id: true } });
  await database.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: currentSeasonId, sportLeagueProviderMappingId: nextMappingId, providerSeasonId: '2026' } });
  return { ...league, currentMappingId, nextMappingId, nextProviderLeagueId: next.id };
}

/** Waits for the league's re-map job to run, as the root admin waits for it on the Findings page. */
async function awaitRemap(sportLeagueId: string): Promise<void> {
  const database = getFunctionalPrisma();
  const where = { type: BackgroundJobType.REMAP_PROVIDER, payload: { path: ['sportLeagueId'], equals: sportLeagueId } };
  const deadline = Date.now() + JOB_WAIT_MS;
  for (;;) {
    const job = await database.backgroundJob.findFirstOrThrow({ where, select: { status: true, lastError: true } });
    if (job.status === BackgroundJobStatus.FAILED) throw new Error(`The re-map failed: ${job.lastError ?? 'no error recorded'}`);
    if (job.status === BackgroundJobStatus.SUCCEEDED) return;
    if (Date.now() > deadline) throw new Error(`The re-map was still ${job.status} after ${String(JOB_WAIT_MS)} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('SDK Functional: Provider switch', () => {
  it('refuses the switch with 409 while the re-map\'s ERROR is open, and allows it once the root admin resolves the finding', async () => {
    const admin = await rootAdminClient();
    const database = getFunctionalPrisma();
    const league = await footballLeagueMappedTwice();
    // A kicker position the NFL league names and the College Football mapping does not: the data
    // check raises it as an ERROR.
    const kicker = await database.sportLeaguePosition.create({ data: { sportLeagueId: league.id, code: 'K', displayOrder: 1, isFieldEligible: true }, select: { id: true } });
    await database.sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: kicker.id, sportLeagueProviderMappingId: league.currentMappingId, providerCode: 'K' } });

    const queued = await queueProviderRemap({ throwOnError: false, client: admin.client, path: { sportLeagueId: league.id }, body: { syncProviderLeagueId: league.nextProviderLeagueId } });
    expect(queued.response?.status).toBe(202);
    await awaitRemap(league.id);
    const [error] = await database.providerSyncFinding.findMany({ where: { sportLeagueId: league.id, status: ProviderSyncFindingStatus.OPEN }, select: { id: true, kind: true, severity: true } });

    const refused = await selectSyncProviders({ throwOnError: false, client: admin.client, path: { sportLeagueId: league.id }, body: { providerLeagueId: league.nextProviderLeagueId } });
    const resolved = await changeProviderSyncFindingStatus({ throwOnError: false, client: admin.client, path: { findingId: error.id }, body: { action: 'RESOLVE', seenStatus: 'OPEN' } });
    const switched = await selectSyncProviders({ throwOnError: false, client: admin.client, path: { sportLeagueId: league.id }, body: { providerLeagueId: league.nextProviderLeagueId } });

    expect(error).toEqual(expect.objectContaining({ kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING, severity: ProviderSyncFindingSeverity.ERROR }));
    expectFunctionalError(refused, { status: 409, code: 'PROVIDER_SWITCH_NOT_READY' });
    expect(resolved.response?.status).toBe(200);
    expect(switched.response?.status).toBe(200);
    expect(await syncMappingIdOf(database, league.id)).toBe(league.nextMappingId);
  });

  it('refuses to queue a re-map onto the provider league the league already syncs from with 422', async () => {
    const admin = await rootAdminClient();
    const league = await footballLeagueMappedTwice();
    const current = await getFunctionalPrisma().providerLeague.findFirstOrThrow({ where: { code: 'nfl', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true } });

    const refused = await queueProviderRemap({ throwOnError: false, client: admin.client, path: { sportLeagueId: league.id }, body: { syncProviderLeagueId: current.id } });

    expectFunctionalError(refused, { status: 422, code: 'PROVIDER_REMAP_NOT_A_SWITCH' });
  });

  it('maps an unmatched player the new provider league sends to the root admin\'s chosen player, and resolves the finding', async () => {
    const admin = await rootAdminClient();
    const database = getFunctionalPrisma();
    // The league's player is one its feed sent: a roster loaded as test data documents (#3291).
    const loaded = await loadedTeams(admin.client, { sport: Sport.FOOTBALL, leagueName: `Switch Roster ${RUN}`, teams: [`Owls ${RUN}`, `Hawks ${RUN}`], players: [`Pat Kicker ${RUN}`] });
    const league = { id: loaded.league.sportLeagueId };
    loadedSportLeagueIds.push(league.id);
    const provider = await database.provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
    const player = { id: await loaded.playerIdOf(`Pat Kicker ${RUN}`) };
    // The finding a re-map onto another vendor raises for a player its roster sends that none of
    // ours matches: written here, as only BALLDONTLIE has a vendor roster and a re-map within one
    // provider reads no roster (#2517).
    const seen = new Date();
    const unmatched = await database.providerSyncFinding.create({
      data: {
        sportLeagueId: league.id,
        kind: ProviderSyncFindingKind.REMAP_PLAYER_UNMATCHED,
        severity: ProviderSyncFindingSeverity.WARNING,
        providerId: provider.id,
        providerValue: 'ncaaf-player-77',
        providerValueName: 'Pat Kicker',
        firstSeenAt: seen,
        lastSeenAt: seen,
        statusChangedAt: seen,
      },
      select: { id: true },
    });

    const mapped = await mapProviderSyncFindingParticipant({ throwOnError: false, client: admin.client, path: { findingId: unmatched.id }, body: { participantId: player.id } });

    expect(mapped.response?.status).toBe(200);
    // The player keeps the test data provider's mapping its load wrote; the vendor's is the one added.
    expect(await database.participantProviderMapping.findMany({ where: { participantId: player.id, providerId: provider.id }, select: { providerId: true, externalId: true } }))
      .toEqual([{ providerId: provider.id, externalId: 'ncaaf-player-77' }]);
    expect(await database.providerSyncFinding.findUniqueOrThrow({ where: { id: unmatched.id }, select: { status: true } }))
      .toEqual({ status: ProviderSyncFindingStatus.RESOLVED });
  });
});
