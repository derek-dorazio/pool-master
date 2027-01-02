/**
 * A provider switch's gate and re-map (#2032, slice 28) against real Postgres: a switch between
 * two provider leagues of BALLDONTLIE, the only provider with a row (a second vendor's re-map of
 * Games and players is the unit tests' until one is added, #2517). The re-map's provider reads are
 * a fake in test code; everything it reads and writes in the database is real. No mocks.
 */
import { randomUUID } from 'node:crypto';
import {
  JobStartedAs,
  AdminOverrideFact,
  AdminOverrideKind,
  BackgroundJobStatus,
  BackgroundJobType,
  StartPrecision,
  SyncSwitchNewProviderValue,
  ContestStatus,
  ContestType,
  PickEmMode,
  JobTrigger,
  ParticipantType,
  ProviderCode,
  ProviderPlayoffSeeds,
  ProviderSyncFindingKind,
  ProviderSyncFindingReason,
  ProviderSyncFindingSeverity,
  ProviderSyncFindingStatus,
  ProviderSyncKind,
  ProviderWebhookEventSet,
  Sport,
  eventDatesFromSlots,
  PositionProviderCodeMeaning,
} from '@poolmaster/shared/domain';
import { ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { providerLookupOf } from '../../../packages/core-api/src/modules/ingestion/provider-lookup';
import { ProviderRemapService, type ProviderRemapResult } from '../../../packages/core-api/src/modules/ingestion/remap/provider-remap-service';
import { inParts, inPartsStoppedAfter } from '../../support/fetch-then-write';
import type { ProviderSeasonGame } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import type { SportDataProviderLookup } from '../../../packages/core-api/src/modules/sport-catalog/sport-league-service';
import { balldontlieTestProvider } from '../../support/balldontlie-provider-rows';
import { testDomainEvents, testJobQueue } from '../../support/domain-events';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { createPickEmContestRow } from '../../support/ranked-pick-em-contests';
import { replaceContestRules } from '../../support/rules-configuration';
import { syncLeagueTo, syncMappingIdOf, syncSeasonsTo } from '../../support/league-sync';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { deleteTestSportLeagues, testSlotId, testSlotIdIn } from '../../support/test-slots';
import { createMatchRow } from '../../support/match-rows';
import { createRoundRows } from '../../support/sport-event-rows';
import { expectDefined } from '../../support/expect-defined';
import { PrismaUnitOfWork } from '../../../packages/core-api/src/adapters/prisma-unit-of-work';
import { whileTableRefuses } from '../refused-writes';
import { asWriteRoute, cleanupTestData, createTestUser, drainBackgroundJobs, eachCallAsWriteRoute, getApp, getAppPrisma, getPrisma, holdingBackgroundJobs, integrationAdapters, integrationBackgroundJobs, integrationOverrideOffers, integrationParticipantService, integrationSportEventServices, setupIntegrationTests, teardownIntegrationTests, integrationOwners, integrationIdentityMappings } from '../helpers';
import { withTestJobStart } from '../../support/in-memory-background-jobs';
import { expectSecondRunWritesNothing, FINDING_SEEN_AGAIN } from '../run-twice';
import { recordStatements } from '../statement-log';
import { eventsMappingOf } from '../../support/selected-mapping';
import { providerRowsReading } from '../../support/provider-rows-reading';
import { adaptersOver, seedUnit } from '../../support/adapters-over';
import { JOB_UNIT_OF_WORK } from '../../support/system-config';
import { syncFindingActionDefinitions, syncFindingKindDefinitions } from '../../support/sync-finding-definitions';
import { allRead } from '../../support/feed-rows';

const NOW = new Date('2026-12-04T12:00:00.000Z');
const leagueIds: string[] = [];
const pushProviderLeagueIds: string[] = [];

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  const prisma = getPrisma();
  // The ranked pick'em contests' leagues, which have no member, and their contests.
  await cleanupTestData();
  await prisma.backgroundJob.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.providerSyncFinding.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.sportLeagueParticipantProviderMapping.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await prisma.sportLeagueParticipant.deleteMany({ where: { sportLeagueId: { in: leagueIds } } });
  await deleteTestSportLeagues(prisma, leagueIds);
  await prisma.providerLeague.deleteMany({ where: { id: { in: pushProviderLeagueIds } } });
  await teardownIntegrationTests();
});

async function balldontlie() {
  return getPrisma().provider.findUniqueOrThrow({ where: { code: ProviderCode.BALLDONTLIE }, select: { id: true } });
}

/**
 * A football league synced from BALLDONTLIE's NFL, also mapped to its College Football league:
 * the switch a root admin makes by picking another provider league. Each mapping names the Season.
 * `from` and `to` turn it round: College Football, whose feed sends a weekly poll, to the NFL's.
 */
async function footballLeague({ from, to }: { from: string; to: string } = { from: 'nfl', to: 'ncaaf' }) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({ where: { sport: Sport.FOOTBALL }, create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) }, update: {} });
  const league = await prisma.sportLeague.create({
    data: { timeZone: 'America/New_York', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(Sport.FOOTBALL), sportId: sport.id, name: `Remap League ${randomUUID().slice(0, 8)}` },
    select: { id: true, name: true },
  });
  leagueIds.push(league.id);
  const currentMappingId = await syncLeagueTo(prisma, league.id, from);
  const [seasonId] = await syncSeasonsTo(prisma, league.id, currentMappingId, [2026]);
  const otherProviderLeague = await prisma.providerLeague.findFirstOrThrow({ where: { code: to, provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true } });
  const { id: nextMappingId } = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: league.id, providerLeagueId: otherProviderLeague.id }, select: { id: true } });
  await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, sportLeagueProviderMappingId: nextMappingId, providerSeasonId: '2026' } });
  return { ...league, seasonId, currentMappingId, nextMappingId, nextProviderLeagueId: otherProviderLeague.id };
}

/** A position whose provider code `mappingIds` each have. */
async function positionMappedAt(sportLeagueId: string, code: string, mappingIds: readonly string[]) {
  const prisma = getPrisma();
  const position = await prisma.sportLeaguePosition.create({ data: { sportLeagueId, code, displayOrder: 1, isFieldEligible: true }, select: { id: true } });
  await prisma.sportLeaguePositionProviderMapping.createMany({
    data: mappingIds.map((sportLeagueProviderMappingId) => ({ sportLeagueId, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: position.id, sportLeagueProviderMappingId, providerCode: code })),
  });
  return position.id;
}

function findingsService() {
  const prisma = getAppPrisma();
  const provider = balldontlieTestProvider();
  return new ProviderSyncFindingService({
    kindDefinitions: syncFindingKindDefinitions,
    actionDefinitions: syncFindingActionDefinitions,
    jobs: testJobQueue(),
    ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
    domainEvents: testDomainEvents(),
    repository: integrationOwners(prisma).ingestion.providerSyncFindings,
    offers: integrationOverrideOffers(prisma),
    queuedJobs: integrationAdapters(prisma).backgroundJobs,
    providers: providerRowsReading([{ ...provider, leagues: [] }]),
    participants: integrationParticipantService(prisma, testDomainEvents()),
    slotDefinitions: integrationAdapters(prisma).slotDefinitions,
    slotNamePatterns: integrationAdapters(prisma).providerDefinitionMappings,
    slotRevisions: integrationAdapters(prisma).slotStatuses,
    now: () => NOW,
  });
}

/** The identity action's own service, which a re-map onto a provider naming our keys writes through (#3288). */
function identityMappings() {
  return integrationIdentityMappings(findingsService());
}

/** The re-map job as the runner runs it: its plan with no unit of work open, then each part's fetch, and its write in a unit of its own, then its close. */
function remapService(now: () => Date = () => NOW) {
  const service = remapServiceBuilt(now);
  const jobUnit = new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK);
  return {
    run: async (payload: Parameters<ProviderRemapService['parts']>[0]) => await inParts(service.parts(payload), jobUnit) as ProviderRemapResult,
    /** A try that stops after `committed` of its parts committed, as a task that stops mid-job leaves it. */
    stoppedAfter: (payload: Parameters<ProviderRemapService['parts']>[0], committed: number) => inPartsStoppedAfter(service.parts(payload), committed, jobUnit),
  };
}

function remapServiceBuilt(now: () => Date = () => NOW) {
  const prisma = getAppPrisma();
  return new ProviderRemapService({
    remap: eachCallAsWriteRoute(integrationAdapters().providerRemap, ['writePlayerMappings', 'writeGameMappings']),
    sportLeagues: integrationAdapters(prisma).sportLeagueSyncs,
    // The new provider league's reads, as test data: within one provider nothing reads them.
    schedule: { listSeasonGamesAt: () => Promise.resolve([]), listSeasonRosterAt: () => Promise.resolve(allRead([])) },
    findings: findingsService(),
    identity: identityMappings(),
    providerLeagues: integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues,
    participants: integrationOwners().participants.participants,
    eventRows: integrationAdapters(getAppPrisma()).sportEvents,
    ownRequestJobs: testJobQueue().as(JobStartedAs.OWN_REQUEST),
    now,
  });
}

/**
 * A root admin's Run re-mapping onto the league's next mapping, run to its end as the app's job
 * runner runs it: queued on the real job table, which the switch reads for a finished re-map.
 */
async function runRemapJob(
  league: { id: string; nextProviderLeagueId: string },
  now: () => Date = () => NOW,
  seasonGames: readonly ProviderSeasonGame[] = [],
): Promise<void> {
  const jobs = integrationBackgroundJobs(getAppPrisma());
  const service = new ProviderRemapService({
    remap: eachCallAsWriteRoute(integrationAdapters().providerRemap, ['writePlayerMappings', 'writeGameMappings']),
    sportLeagues: integrationAdapters(getAppPrisma()).sportLeagueSyncs,
    schedule: { listSeasonGamesAt: () => Promise.resolve([...seasonGames]), listSeasonRosterAt: () => Promise.resolve(allRead([])) },
    findings: findingsService(),
    identity: identityMappings(),
    providerLeagues: integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues,
    participants: integrationOwners().participants.participants,
    eventRows: integrationAdapters(getAppPrisma()).sportEvents,
    ownRequestJobs: jobs.queue.as(JobStartedAs.OWN_REQUEST),
    now,
  });
  const runner = jobs.runWith({ REMAP_PROVIDER: { parts: (payload) => service.parts(payload) } });
  const admin = await createTestUser({ isRootAdmin: true });
  // As the admin route does: the service answers the job, the route queues it under the admin's start.
  await withTestJobStart({ trigger: JobTrigger.ADMIN, startedByUserId: admin.user.id }, () => asWriteRoute(async () => jobs.queue.enqueueRequestReturning(await service.remapJob({ sportLeagueId: league.id, syncProviderLeagueId: league.nextProviderLeagueId }))));
  await runner.drain();
}

/**
 * The providers as the settings Save checks a switch against: the provider league read from its
 * row when the Save asks (#3383), and a reader for every league, since no adapter is built here.
 */
function providerLookup(): SportDataProviderLookup {
  return { ...providerLookupOf(integrationOwners().ingestion.providerSettings, new ProviderRegistry()), hasReaderFor: () => true };
}

function openFindings(sportLeagueId: string) {
  return getPrisma().providerSyncFinding.findMany({
    where: { sportLeagueId, status: ProviderSyncFindingStatus.OPEN },
    select: { kind: true, severity: true, providerValue: true, providerValueName: true, reason: true, participantId: true, seasonSlotId: true },
    orderBy: [{ kind: 'asc' }, { providerValue: 'asc' }],
  });
}

describe('Provider switch (#2032)', () => {
  it('raises an ERROR for a position code the new provider league lacks, refuses the switch with 409 while it is open, and allows it once a re-run finds the code', async () => {
    const league = await footballLeague();
    await positionMappedAt(league.id, 'QB', [league.currentMappingId, league.nextMappingId]);
    const kicker = await positionMappedAt(league.id, 'K', [league.currentMappingId]);

    await runRemapJob(league);

    expect(await openFindings(league.id)).toEqual([expect.objectContaining({
      kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING,
      severity: ProviderSyncFindingSeverity.ERROR,
      providerValue: 'K',
      providerValueName: null,
      reason: ProviderSyncFindingReason.POSITION_NOT_AT_TARGET,
    })]);
    const settings = integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues;
    await expect(asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId })))
      .rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY' });

    await getPrisma().sportLeaguePositionProviderMapping.create({ data: { sportLeagueId: league.id, meaning: PositionProviderCodeMeaning.NAMES_POSITION, sportLeaguePositionId: kicker, sportLeagueProviderMappingId: league.nextMappingId, providerCode: 'K' } });
    await runRemapJob(league, () => new Date(NOW.getTime() + 60_000));

    expect(await openFindings(league.id)).toEqual([]);
    await asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId }));
    expect(eventsMappingOf(expectDefined(await integrationAdapters(getAppPrisma()).sportLeagueSyncs.findSyncProvidersOf(league.id)))?.providerLeagueId).toBe(league.nextProviderLeagueId);
  });

  it('refuses the switch with 409 while no re-map onto the new provider league has run, though no ERROR is open, and allows it once the re-map finishes, keeping the old provider\'s open warnings and notices while a sync the new league does not offer still reads the old one, and closing them, waived ones left, once none does', async () => {
    const league = await footballLeague();
    const provider = await balldontlie();
    const findings = integrationOwners().ingestion.providerSyncFindings;
    const raise = (providerValue: string, severity: ProviderSyncFindingSeverity) => ({ kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity, sportLeagueId: league.id, sportEventId: null, providerId: provider.id, providerValue, providerValueName: null });
    await findings.raise([raise('w-1', ProviderSyncFindingSeverity.WARNING), raise('i-1', ProviderSyncFindingSeverity.INFO), raise('e-1', ProviderSyncFindingSeverity.ERROR)], NOW);
    const waived = await getPrisma().providerSyncFinding.findFirstOrThrow({ where: { sportLeagueId: league.id, providerValue: 'e-1' }, select: { id: true } });
    await getPrisma().providerSyncFinding.update({ where: { id: waived.id }, data: { status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'Checked by hand' } });

    const settings = integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues;
    await expect(asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId })))
      .rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY' });
    expect(await syncMappingIdOf(getPrisma(), league.id)).toBe(league.currentMappingId);

    await runRemapJob(league);
    await asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId }));

    const findingRows = () => getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { providerValue: true, status: true, statusChangedByUserId: true }, orderBy: { providerValue: 'asc' } });
    // The league maps no position and sets up no player-pick contest, so the new league offers no roster or box scores: those stay on the old one.
    const stillOld = await getPrisma().sportLeagueSyncProvider.findMany({ where: { sportLeagueId: league.id, sportLeagueProviderMappingId: league.currentMappingId }, select: { syncKind: true } });
    expect(stillOld.map((row) => row.syncKind).sort()).toEqual([ProviderSyncKind.BOX_SCORES, ProviderSyncKind.ROSTER]);
    expect((await findingRows()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.WAIVED, ProviderSyncFindingStatus.OPEN, ProviderSyncFindingStatus.OPEN]);
    await asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: null, syncKinds: stillOld.map((row) => row.syncKind) }));

    const rows = await findingRows();
    expect(rows).toEqual([
      { providerValue: 'e-1', status: ProviderSyncFindingStatus.WAIVED, statusChangedByUserId: null },
      { providerValue: 'i-1', status: ProviderSyncFindingStatus.RESOLVED, statusChangedByUserId: null },
      { providerValue: 'w-1', status: ProviderSyncFindingStatus.RESOLVED, statusChangedByUserId: null },
    ]);
  });

  it('keeps the league on its provider when the old provider\'s warnings cannot be closed, the switch\'s second write, so a switch and its closed warnings land together or not at all (#3005)', async () => {
    const league = await footballLeague();
    const provider = await balldontlie();
    await integrationOwners().ingestion.providerSyncFindings.raise([
      { kind: ProviderSyncFindingKind.UNMAPPED_PARTICIPANT, severity: ProviderSyncFindingSeverity.WARNING, sportLeagueId: league.id, sportEventId: null, providerId: provider.id, providerValue: 'w-1', providerValueName: null },
    ], NOW);
    const admin = await createTestUser({ isRootAdmin: true });
    // A league that is off may leave its provider altogether; one that is on keeps its events provider.
    expect((await getApp().inject({ method: 'PATCH', url: `/api/v1/sport-leagues/${league.id}`, headers: admin.headers, payload: { isActive: false } })).statusCode).toBe(200);
    const syncRows = () => getPrisma().sportLeagueSyncProvider.findMany({ where: { sportLeagueId: league.id }, select: { syncKind: true, sportLeagueProviderMappingId: true }, orderBy: { syncKind: 'asc' } });
    const before = await syncRows();
    expect(before.length).toBeGreaterThan(0);

    // Turning every sync off leaves the provider: the route removes the sync rows, then closes the
    // provider's open warnings. The database refuses the close.
    const response = await whileTableRefuses(getPrisma(), 'provider_sync_findings', 'UPDATE', () => getApp().inject({
      method: 'PUT', url: `/api/v1/sport-leagues/${league.id}/sync-providers`, headers: admin.headers, payload: { providerLeagueId: null, syncKinds: before.map((row) => row.syncKind) },
    }));

    expect(response.statusCode).toBe(500);
    expect(await syncRows()).toEqual(before);
    await expect(getPrisma().providerSyncFinding.findFirstOrThrow({ where: { sportLeagueId: league.id, providerValue: 'w-1' }, select: { status: true } })).resolves.toEqual({ status: ProviderSyncFindingStatus.OPEN });
  });

  it('refuses with 409, naming the contests, a switch to a feed that sends no poll while a ranked pick\'em of the league is open or set up, and allows it once the open one is final and the set up one counts every game', async () => {
    const league = await footballLeague({ from: 'ncaaf', to: 'nfl' });
    const ranked = await createPickEmContestRow(getPrisma(), { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, name: 'Top 25 Saturdays', status: ContestStatus.OPEN, rankedTopN: 25 });
    await createPickEmContestRow(getPrisma(), { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, name: 'Every Game Saturdays', status: ContestStatus.OPEN, rankedTopN: null });
    const setUp = await createPickEmContestRow(getPrisma(), { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, name: 'Bowl Week Top 10', status: ContestStatus.DRAFT, rankedTopN: 10 });
    await runRemapJob(league);

    const settings = integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues;
    const refusal = asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId }));
    await expect(refusal).rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY' });
    await expect(refusal).rejects.toThrow(/Bowl Week Top 10 \(top 10\), Top 25 Saturdays \(top 25\)/);
    await expect(refusal).rejects.not.toThrow(/Every Game Saturdays/);
    expect(await syncMappingIdOf(getPrisma(), league.id)).toBe(league.currentMappingId);

    await getPrisma().contest.update({ where: { id: ranked.id }, data: { status: ContestStatus.COMPLETED } });
    await expect(asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId }))).rejects.toThrow(/Bowl Week Top 10/);
    await getPrisma().$transaction((tx) => replaceContestRules(tx, setUp.id, { contestType: ContestType.PICK_EM, mode: PickEmMode.STRAIGHT_UP, rankedTopN: null }));
    await asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId }));
    expect(eventsMappingOf(expectDefined(await integrationAdapters(getAppPrisma()).sportLeagueSyncs.findSyncProvidersOf(league.id)))?.providerLeagueId).toBe(league.nextProviderLeagueId);
  });

  it('raises an ERROR for a Season the new provider league has no id for and refuses the switch with 409, and allows it once a root admin sets that id (#2596)', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    // The next Season as a root admin adds it (#1995): an id at the selected provider league only.
    const next = await prisma.sportLeagueSeason.create({
      data: { sportLeagueId: league.id, championshipYear: 2027, name: '2027', startsAt: new Date('2027-01-01T00:00:00.000Z'), endsAt: new Date('2027-12-31T23:59:59.000Z') },
      select: { id: true },
    });
    await prisma.sportLeagueSeasonProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: next.id, sportLeagueProviderMappingId: league.currentMappingId, providerSeasonId: '2027' } });

    await runRemapJob(league);

    expect(await openFindings(league.id)).toEqual([expect.objectContaining({
      kind: ProviderSyncFindingKind.REMAP_MAPPING_MISSING,
      severity: ProviderSyncFindingSeverity.ERROR,
      providerValue: '2027',
      providerValueName: null,
      reason: ProviderSyncFindingReason.SEASON_NOT_AT_TARGET,
    })]);
    const settings = integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues;
    await expect(asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId })))
      .rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY' });

    const admin = await createTestUser({ isRootAdmin: true });
    const setId = () => getApp().inject({
      method: 'POST',
      url: `/api/v1/sport-leagues/${league.id}/seasons/${next.id}/provider-ids`,
      headers: admin.headers,
      payload: { providerLeagueId: league.nextProviderLeagueId, providerSeasonId: '2027' },
    });
    expect((await setId()).statusCode).toBe(201);
    const again = await setId();
    expect(again.statusCode).toBe(409);
    expect(again.json<{ error: { code: string } }>().error.code).toBe('PROVIDER_SEASON_ID_SET');
    await runRemapJob(league, () => new Date(NOW.getTime() + 60_000));

    expect(await openFindings(league.id)).toEqual([]);
    await asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId }));
    expect(eventsMappingOf(expectDefined(await integrationAdapters(getAppPrisma()).sportLeagueSyncs.findSyncProvidersOf(league.id)))?.providerLeagueId).toBe(league.nextProviderLeagueId);
  });

  it('compares each standing kickoff override with the new feed\'s kickoff for its Game, Game 1\'s read from its match and a later game of a series from its own row, keeps the comparison on the re-map\'s answer, and the switch preview shows it against each override (#3288)', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    const admin = await createTestUser({ isRootAdmin: true });
    const kept = await mappedGame(league, 'g-kept');
    const moved = await mappedGame(league, 'g-moved');
    // A later game of kept's series, which keeps its own kickoff.
    const keptMatch = await prisma.sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: kept.gameId }, select: { sportEventRoundMatchId: true, sportEventSlotId: true } });
    const second = await prisma.sportEventRoundMatchGame.create({ data: { sportEventId: kept.sportEventId, sportEventRoundMatchId: keptMatch.sportEventRoundMatchId, sportEventSlotId: keptMatch.sportEventSlotId, gameNumber: 2 }, select: { id: true } });
    await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: second.id, sportLeagueId: league.id, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-second' } });
    // The feed sent each kickoff as its day only, so a root admin fills in the time.
    await prisma.sportEventRoundMatch.updateMany({ where: { sportEventId: { in: [kept.sportEventId, moved.sportEventId] } }, data: { scheduledDate: new Date('2026-09-13T00:00:00.000Z'), scheduledDatePrecision: StartPrecision.DATE } });
    const keptKickoff = new Date('2026-09-13T17:00:00.000Z');
    const movedKickoff = new Date('2026-09-13T20:25:00.000Z');
    const secondKickoff = new Date('2026-09-15T23:00:00.000Z');
    // Entered one after the other through the root admin's kickoff entry: the answer and the preview list them oldest first.
    const enter = async (sportEventId: string, gameId: string, kickoff: Date) => {
      const res = await getApp().inject({ method: 'PUT', url: `/api/v1/events/${sportEventId}/games/${gameId}/kickoff`, headers: admin.headers, payload: { kickoff: kickoff.toISOString(), note: 'Kickoff from the league\'s site' } });
      expect(res.statusCode).toBe(200);
    };
    await enter(kept.sportEventId, kept.gameId, keptKickoff);
    await enter(moved.sportEventId, moved.gameId, movedKickoff);
    await enter(kept.sportEventId, second.id, secondKickoff);
    await drainBackgroundJobs();
    const opened = await prisma.adminOverride.findMany({ where: { sportEventRoundMatchGameId: { in: [kept.gameId, moved.gameId, second.id] } }, orderBy: [{ enteredAt: 'asc' }, { id: 'asc' }], select: { id: true, sportEventRoundMatchGameId: true } });
    expect(opened.map((override) => override.sportEventRoundMatchGameId)).toEqual([kept.gameId, moved.gameId, second.id]);
    // The new provider league (of the same provider, so each Game's id is copied) sends the same kickoff
    // for Game 1 of kept's series and for its Game 2, and an hour later for moved.
    const timed = (at: Date) => ({ at, precision: StartPrecision.DATE_TIME });
    const feed: ProviderSeasonGame[] = [
      { providerGameId: 'g-kept', providerEventId: 'week-1', start: timed(keptKickoff), teams: ['a', 'b'] },
      { providerGameId: 'g-moved', providerEventId: 'week-1', start: timed(new Date(movedKickoff.getTime() + 60 * 60 * 1000)), teams: ['c', 'd'] },
      { providerGameId: 'g-second', providerEventId: 'week-1', start: timed(secondKickoff), teams: ['a', 'b'] },
    ];

    // The app's shared runner, which ran the jobs the entries queued, is held while the re-map's own runner runs it.
    await holdingBackgroundJobs(() => runRemapJob(league, () => NOW, feed));

    const job = await prisma.backgroundJob.findFirstOrThrow({ where: { sportLeagueId: league.id, type: BackgroundJobType.REMAP_PROVIDER }, orderBy: { createdAt: 'desc' }, select: { result: true } });
    expect(job.result).toEqual(expect.objectContaining({ kickoffOverrides: [{ adminOverrideId: opened[0]?.id, agrees: true }, { adminOverrideId: opened[1]?.id, agrees: false }, { adminOverrideId: opened[2]?.id, agrees: true }] }));
    const settings = integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues;
    const preview = await settings.previewSyncProviderChange(league.id, { providerLeagueId: league.nextProviderLeagueId });
    expect(preview.overrides.map(({ named, newProviderValue }) => ['gameId' in named ? named.gameId : null, newProviderValue])).toEqual([
      [kept.gameId, SyncSwitchNewProviderValue.AGREES],
      [moved.gameId, SyncSwitchNewProviderValue.DIFFERS],
      [second.id, SyncSwitchNewProviderValue.AGREES],
    ]);
  });

  it('re-maps nothing of a same-provider switch\'s players or Games, whose ids stay valid, and confirms each admin-confirmed slot game for the new mapping as the same game', async () => {
    const league = await footballLeague();
    const provider = await balldontlie();
    const prisma = getPrisma();
    const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Same Id Player', participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: player.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId: provider.id, externalId: 'p-77' } });
    const bowl = await testSlotId(prisma, league.id, new Date('2026-12-31T20:00:00.000Z'));
    await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: bowl, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-501' } });

    const outcome = await remapService().run({ sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, fromSportLeagueProviderMappingId: league.currentMappingId });

    expect(await openFindings(league.id)).toEqual([]);
    expect(await prisma.sportLeagueParticipantProviderMapping.count({ where: { sportLeagueId: league.id } })).toBe(1);
    expect(await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
      where: { sportLeagueId: league.id },
      select: { sportLeagueProviderMappingId: true, sportLeagueSeasonCompetitionSlotId: true, externalId: true },
      orderBy: { sportLeagueProviderMappingId: 'asc' },
    })).toEqual(expect.arrayContaining([
      { sportLeagueProviderMappingId: league.currentMappingId, sportLeagueSeasonCompetitionSlotId: bowl, externalId: 'g-501' },
      { sportLeagueProviderMappingId: league.nextMappingId, sportLeagueSeasonCompetitionSlotId: bowl, externalId: 'g-501' },
    ]));
    // A vendor names no key of ours, so its re-map writes no identity row (#3288).
    expect(outcome.result).toEqual(expect.objectContaining({ slotGamesConfirmed: 1, playersMapped: 0, gamesMapped: 0, identityMappingsAdded: null }));

    // A second run finds it confirmed already and writes nothing more.
    const again = await remapService().run({ sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, fromSportLeagueProviderMappingId: league.currentMappingId });
    expect(again.result).toEqual(expect.objectContaining({ slotGamesConfirmed: 0 }));
  });
});

describe('The re-map\'s reads (#2032)', () => {
  it('answers no re-map for a provider league the league is not mapped to, and a kickoff override on a Game with no id at the new provider with no game or Season id there (#3288)', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    const { repository, to } = await remapMappings(league);
    const unmapped = await prisma.providerLeague.findFirstOrThrow({ where: { code: 'nba', provider: { code: ProviderCode.BALLDONTLIE } }, select: { id: true } });
    const { gameId, sportEventId } = await mappedGame(league, 'g-unread');
    const admin = await createTestUser({ isRootAdmin: true });
    const override = await seedUnit(getPrisma(), () => adaptersOver(getPrisma()).adminOverrides.open({ subject: { fact: AdminOverrideFact.GAME_KICKOFF, subjectId: gameId }, kind: AdminOverrideKind.FILL, enteredByUserId: admin.user.id, enteredAt: NOW, note: 'Kickoff from the league\'s site' }));
    await prisma.sportLeagueSeasonProviderMapping.deleteMany({ where: { sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId } });

    await expect(repository.findLatestRemap(league.id, unmapped.id)).resolves.toBeNull();
    await expect(repository.findKickoffOverridesAt(to, [league.seasonId])).resolves.toEqual([{ adminOverrideId: override.id, sportEventId, sportLeagueSeasonId: league.seasonId, kickoff: null, externalIdAtTarget: null, providerSeasonIdAtTarget: null }]);
  });

  it('reads a league\'s data, Games, players and confirmed slot games in the same number of queries whatever their count', async () => {
    const small = await footballLeague();
    const large = await footballLeague();
    const prisma = getPrisma();
    const repository = eachCallAsWriteRoute(integrationAdapters().providerRemap, ['writePlayerMappings', 'writeGameMappings']);
    const seed = async (league: Awaited<ReturnType<typeof footballLeague>>, count: number) => {
      for (let index = 0; index < count; index += 1) {
        await positionMappedAt(league.id, `P${String(index)}`, [league.currentMappingId]);
        const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Player ${String(index)}`, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
        await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: player.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId: (await balldontlie()).id, externalId: `q-${league.id}-${String(index)}` } });
      }
    };
    await seed(small, 2);
    await seed(large, 20);
    const reads = async (league: Awaited<ReturnType<typeof footballLeague>>) => {
      const from = await repository.findMapping(league.id, league.currentMappingId);
      const to = await repository.findMapping(league.id, league.nextMappingId);
      if (from === null || to === null) throw new Error('The test league\'s mappings are missing');
      const { result, statements } = await recordStatements(async () => {
        const missing = await repository.findMissingDataMappings(from, to);
        const seasonIds = await repository.findSeasonIds(league.id);
        await repository.findGamesToRemap(from, to, seasonIds);
        await repository.findEventsUnmappedAt(from, to, seasonIds);
        await repository.findKickoffOverridesAt(to, seasonIds);
        await repository.findConfirmedSlotGamesToRemap(from, to, seasonIds);
        await repository.findPlayersToRemap(from, to);
        return missing.length;
      });
      return { missing: result, statements: statements.length };
    };

    const [few, many] = [await reads(small), await reads(large)];
    expect([few.missing, many.missing]).toEqual([2, 20]);
    expect(many.statements).toBe(few.statements);
  });

  it('reads only the Seasons it is asked about: another Season\'s Games, unmapped events, kickoff overrides and confirmed slot games are left out (#3005)', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    const [otherSeasonId] = await syncSeasonsTo(prisma, league.id, league.currentMappingId, [2027]);
    const other = { ...league, seasonId: expectDefined(otherSeasonId, 'the 2027 Season') };
    const admin = await createTestUser({ isRootAdmin: true });
    const provider = await balldontlie();
    for (const [index, each] of [league, other].entries()) {
      const { gameId, sportEventId } = await mappedGame(each, `g-season-${String(index)}`);
      await prisma.sportEventProviderMapping.create({ data: { sportEventId, providerId: provider.id, sportLeagueProviderMappingId: league.currentMappingId, externalId: `e-season-${String(index)}` } });
      await seedUnit(getPrisma(), () => adaptersOver(getPrisma()).adminOverrides.open({ subject: { fact: AdminOverrideFact.GAME_KICKOFF, subjectId: gameId }, kind: AdminOverrideKind.FILL, enteredByUserId: admin.user.id, enteredAt: NOW, note: 'Kickoff from the league\'s site' }));
      const slot = await testSlotIdIn(prisma, league.id, each.seasonId, new Date(`${String(2026 + index)}-12-31T20:00:00.000Z`));
      await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: slot, sportLeagueProviderMappingId: league.currentMappingId, externalId: `g-season-${String(index)}` } });
    }
    const { repository, from, to } = await remapMappings(league);
    // The schema holds one provider today, so the next mapping stands for another provider's.
    const elsewhere = { ...to, providerRowId: randomUUID() };

    await expect(repository.findSeasonIds(league.id)).resolves.toEqual([league.seasonId, other.seasonId].sort());
    const seasonsOf = (rows: ReadonlyArray<{ sportLeagueSeasonId: string }>) => rows.map((row) => row.sportLeagueSeasonId);
    expect(seasonsOf(await repository.findGamesToRemap(from, to, [league.seasonId]))).toEqual([league.seasonId]);
    expect(seasonsOf(await repository.findEventsUnmappedAt(from, elsewhere, [league.seasonId]))).toEqual([league.seasonId]);
    expect(seasonsOf(await repository.findKickoffOverridesAt(to, [league.seasonId]))).toEqual([league.seasonId]);
    expect(seasonsOf(await repository.findConfirmedSlotGamesToRemap(from, to, [league.seasonId]))).toEqual([league.seasonId]);
    expect(seasonsOf(await repository.findGamesToRemap(from, to, [league.seasonId, other.seasonId])).sort()).toEqual([league.seasonId, other.seasonId].sort());
  });
});

describe('The re-map\'s reads of each owner at another provider (#3994)', () => {
  /** The league's other mapping, moved to the push provider: a second provider's. */
  async function movedToPushProvider() {
    const league = await footballLeague();
    const prisma = getPrisma();
    const provider = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
    const code = `remap-${randomUUID().slice(0, 8)}`;
    const { sportId } = await prisma.sportLeague.findUniqueOrThrow({ where: { id: league.id }, select: { sportId: true } });
    const providerLeague = await prisma.providerLeague.create({
      data: { providerId: provider.id, sportId, code, name: code, webhookEventSet: ProviderWebhookEventSet.NONE, playoffSeeds: ProviderPlayoffSeeds.NOT_SENT, quietAfterMinutes: 240, typicalGameMinutes: 180, statCorrectionHours: 24 },
      select: { id: true, providerId: true },
    });
    pushProviderLeagueIds.push(providerLeague.id);
    await prisma.sportLeagueProviderMapping.update({ where: { id: league.nextMappingId }, data: { providerLeagueId: providerLeague.id } });
    return { ...league, providerId: (await balldontlie()).id, nextProviderId: providerLeague.providerId };
  }

  it('answers the players with no id at the other provider, each with the team they are on in the Season asked about, none without a row there, and none at all when the league has no Season', async () => {
    const league = await movedToPushProvider();
    const prisma = getPrisma();
    const individual = async (name: string, ids: ReadonlyArray<readonly [string, string]>) => {
      const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
      await prisma.sportLeagueParticipantProviderMapping.createMany({ data: ids.map(([providerId, externalId]) => ({ participantId: player.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId, externalId })) });
      return player.id;
    };
    const onTeam = await individual('On A Team', [[league.providerId, 'p-1']]);
    const offTeam = await individual('Off Every Team', [[league.providerId, 'p-2']]);
    await individual('Known There', [[league.providerId, 'p-3'], [league.nextProviderId, 'n-3']]);
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Ravens', participantType: ParticipantType.TEAM }, select: { id: true } });
    const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, participantId: team.id }, select: { id: true } });
    const positionId = await positionMappedAt(league.id, 'QB', [league.currentMappingId]);
    await prisma.sportLeagueSeasonTeamRosterPlayer.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, participantId: onTeam, seasonTeamId: seasonTeam.id, sportLeaguePositionId: positionId, lastSeenAt: NOW } });
    const { remapParticipants } = integrationOwners().participants;

    const inSeason = await remapParticipants.findPlayersNotAt({ sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId }, league.providerId, league.nextProviderId);
    const noSeason = await remapParticipants.findPlayersNotAt({ sportLeagueId: league.id, sportLeagueSeasonId: null }, league.providerId, league.nextProviderId);

    expect(new Map(inSeason.map((player) => [player.participantId, [player.currentExternalId, player.seasonTeamId]]))).toEqual(new Map([[onTeam, ['p-1', seasonTeam.id]], [offTeam, ['p-2', null]]]));
    expect(noSeason.map((player) => player.seasonTeamId)).toEqual([null, null]);
    await expect(remapParticipants.findPlayerExternalIds(league.id, league.nextProviderId)).resolves.toEqual(['n-3']);
  });

  it('answers which of the players asked about are in the field of an event an open contest covers, and none of an event no open contest covers', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    const [open, final] = [await mappedGame(league, 'g-open'), await mappedGame(league, 'g-final')];
    const inField = async (sportEventId: string) => {
      const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Player ${randomUUID().slice(0, 6)}`, participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
      await prisma.sportEventParticipant.create({ data: { sportEventId, participantId: player.id } });
      return player.id;
    };
    const [asked, finished] = [await inField(open.sportEventId), await inField(final.sportEventId)];
    // In the same field, and not asked about.
    await inField(open.sportEventId);
    for (const [sportEventId, status] of [[open.sportEventId, ContestStatus.OPEN], [final.sportEventId, ContestStatus.COMPLETED]] as const) {
      const slots = await prisma.sportEventSlot.findMany({ where: { sportEventId }, select: { sportLeagueSeasonCompetitionSlotId: true } });
      await createPickEmContestRow(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, name: `Covers ${status}`, status, rankedTopN: null, seasonSlotIds: slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId) });
    }
    const { remapEvents } = integrationOwners().events;

    await expect(remapEvents.findPlayersInOpenContests(league.id, [asked, finished])).resolves.toEqual(new Set([asked]));
  });

  it('answers an event\'s id at the other provider with each Game to re-map, and null for an event with none there', async () => {
    const league = await movedToPushProvider();
    const prisma = getPrisma();
    const [known, unknown] = [await mappedGame(league, 'g-known'), await mappedGame(league, 'g-unknown')];
    await prisma.sportEventProviderMapping.create({ data: { sportEventId: known.sportEventId, providerId: league.nextProviderId, sportLeagueProviderMappingId: league.nextMappingId, externalId: 'event-there' } });
    const { from, to } = await remapMappings(league);

    const games = await integrationOwners().events.remapEvents.findGamesToRemap(from, to, [league.seasonId]);

    expect(new Map(games.map((game) => [game.id, game.eventExternalIdAtTarget]))).toEqual(new Map([[known.gameId, 'event-there'], [unknown.gameId, null]]));
  });

  it('reads nothing when it is asked about no Game, player, Season, id or slot, and answers no mapping id at a provider league the league is not mapped to', async () => {
    const league = await footballLeague();
    const { events: { remapEvents }, sportCatalog: { remapCatalog } } = integrationOwners();
    const { providerDefinitionMappings } = integrationAdapters();

    const none = await recordStatements(async () => [
      await remapEvents.findKickoffGames([], league.nextMappingId),
      await remapEvents.findIdsAtTarget(league.currentMappingId, league.nextMappingId, []),
      await remapEvents.findPlayersInOpenContests(league.id, []),
      await remapCatalog.findProviderSeasonIds(league.nextMappingId, []),
      await remapCatalog.findConfirmedIds(league.id, league.nextMappingId, []),
      await providerDefinitionMappings.findLeaguesNamingPositions([]),
      await providerDefinitionMappings.findEventsPlacements([]),
      await providerDefinitionMappings.findPlacedByWindow(league.nextMappingId, []),
    ]);

    expect(none.statements).toHaveLength(0);
    expect(none.result.map((each) => each.size)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    await expect(remapCatalog.findMappingId(league.id, randomUUID())).resolves.toBeNull();
    await expect(remapCatalog.findMappingId(league.id, league.nextProviderLeagueId)).resolves.toBe(league.nextMappingId);
    await expect(remapCatalog.findMapping(league.id, randomUUID())).resolves.toBeNull();
  });
});

/** One week's game of the league's 2026 Season, its Game mapped at the league's current mapping. */
async function mappedGame(league: Awaited<ReturnType<typeof footballLeague>>, externalId: string) {
  const prisma = getPrisma();
  const startsAt = new Date('2026-09-13T17:00:00.000Z');
  const event = await prisma.sportEvent.create({
    data: { sportLeagueId: league.id, sportLeagueSeasonId: league.seasonId, name: `Remap Week ${randomUUID().slice(0, 6)}`, startDate: expectDefined(eventDatesFromSlots([{ startsAt, endsAt: null, endsAtPrecision: null }])).startDate },
    select: { id: true, sportLeagueSeasonId: true, startDate: true },
  });
  await asWriteRoute(() => createRoundRows(prisma, integrationOwners().events.sportEventRounds, event, [{ roundNumber: 1, scheduledDate: startsAt }]));
  const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id }, select: { id: true, sportEventSlotId: true } });
  const sportEventSlotId = round.sportEventSlotId;
  const match = await createMatchRow(prisma, { sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: false });
  const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });
  await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: game.id, sportLeagueId: league.id, sportLeagueProviderMappingId: league.currentMappingId, externalId } });
  return { sportEventId: event.id, gameId: game.id };
}

/** The league's current and next mappings as the re-map reads them. */
async function remapMappings(league: Awaited<ReturnType<typeof footballLeague>>) {
  const repository = eachCallAsWriteRoute(integrationAdapters().providerRemap, ['writePlayerMappings', 'writeGameMappings']);
  return {
    repository,
    from: expectDefined(await repository.findMapping(league.id, league.currentMappingId), 'current mapping'),
    to: expectDefined(await repository.findMapping(league.id, league.nextMappingId), 'next mapping'),
  };
}

describe('The re-map\'s writes (#2032)', () => {
  it('writes each Game\'s and event\'s id at the new mapping beside the current one, and skips an id written already', async () => {
    const league = await footballLeague();
    const { sportEventId, gameId } = await mappedGame(league, 'g-1');
    const { repository, to } = await remapMappings(league);
    const write = { games: [{ sportEventRoundMatchGameId: gameId, externalId: 'n-1' }], events: [{ sportEventId, externalId: 'week-1' }] };

    await repository.writeGameMappings(to, write);
    await repository.writeGameMappings(to, write);

    await expect(getPrisma().sportEventRoundMatchGameProviderMapping.findMany({ where: { sportEventRoundMatchGameId: gameId }, select: { sportLeagueProviderMappingId: true, externalId: true }, orderBy: { externalId: 'asc' } }))
      .resolves.toEqual([{ sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-1' }, { sportLeagueProviderMappingId: league.nextMappingId, externalId: 'n-1' }]);
    await expect(getPrisma().sportEventProviderMapping.findMany({ where: { sportEventId }, select: { sportLeagueProviderMappingId: true, externalId: true } }))
      .resolves.toEqual([{ sportLeagueProviderMappingId: league.nextMappingId, externalId: 'week-1' }]);
  });

  it('writes each player\'s id at the new mapping\'s provider beside the one they have, and skips an id written already', async () => {
    const league = await footballLeague();
    const provider = await balldontlie();
    const prisma = getPrisma();
    const player = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Remapped Player', participantType: ParticipantType.INDIVIDUAL }, select: { id: true } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: player.id, sportLeagueId: league.id, participantType: ParticipantType.INDIVIDUAL, providerId: provider.id, externalId: 'p-1' } });
    const { repository, to } = await remapMappings(league);

    await repository.writePlayerMappings(to, [{ participantId: player.id, externalId: 'p-2' }]);
    await repository.writePlayerMappings(to, [{ participantId: player.id, externalId: 'p-2' }]);

    await expect(prisma.sportLeagueParticipantProviderMapping.findMany({ where: { participantId: player.id }, select: { providerId: true, externalId: true }, orderBy: { externalId: 'asc' } }))
      .resolves.toEqual([{ providerId: provider.id, externalId: 'p-1' }, { providerId: provider.id, externalId: 'p-2' }]);
  });

  it('reads each confirmed slot game\'s id at another provider from its Game\'s mapping there, null for a Game with none, and leaves out one confirmed there already', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    const mapped = await mappedGame(league, 'g-1');
    await mappedGame(league, 'g-2');
    const confirmedThere = await mappedGame(league, 'g-3');
    await prisma.sportEventRoundMatchGameProviderMapping.createMany({ data: [
      { sportEventRoundMatchGameId: mapped.gameId, sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, externalId: 'n-1' },
      { sportEventRoundMatchGameId: confirmedThere.gameId, sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, externalId: 'n-3' },
    ] });
    const [slot1, slot2, slot3] = [
      await testSlotId(prisma, league.id, new Date('2026-12-31T20:00:00.000Z')),
      await testSlotId(prisma, league.id, new Date('2027-01-01T20:00:00.000Z')),
      await testSlotId(prisma, league.id, new Date('2027-01-02T20:00:00.000Z')),
    ];
    await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({ data: [
      { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: slot1, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-1' },
      { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: slot2, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-2' },
      { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: slot3, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-3' },
      { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: slot3, sportLeagueProviderMappingId: league.nextMappingId, externalId: 'n-3' },
    ] });
    const { repository, from, to } = await remapMappings(league);
    // The schema holds one provider today, so the next mapping stands for another provider's.
    const elsewhere = { ...to, providerRowId: randomUUID() };

    const games = await repository.findConfirmedSlotGamesToRemap(from, elsewhere, await repository.findSeasonIds(league.id));

    expect(games).toEqual(expect.arrayContaining([
      { seasonSlotId: slot1, sportLeagueSeasonId: league.seasonId, currentExternalId: 'g-1', externalIdAtTarget: 'n-1' },
      { seasonSlotId: slot2, sportLeagueSeasonId: league.seasonId, currentExternalId: 'g-2', externalIdAtTarget: null },
    ]));
    expect(games).toHaveLength(2);
  });
});

describe('REMAP_PROVIDER job', () => {
  it('commits each part in a unit of its own: when its second part, the Season\'s, is refused, the first part\'s finding stays, nothing of the Season\'s is kept, and the retry confirms the slot game once and raises nothing twice (#3005)', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    await positionMappedAt(league.id, 'QB', [league.currentMappingId]);
    const bowl = await testSlotId(prisma, league.id, new Date('2026-12-31T20:00:00.000Z'));
    await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: bowl, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-501' } });
    const payload = { sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, fromSportLeagueProviderMappingId: league.currentMappingId };
    const confirmedThere = () => prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({ where: { sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId }, select: { externalId: true } });
    expect((await remapServiceBuilt().parts(payload)).parts.map((part) => part.name)).toEqual(['mappings', `season:${league.seasonId}`]);

    await expect(whileTableRefuses(prisma, 'sport_league_season_competition_slot_game_provider_mappings', 'INSERT', () => remapService().run(payload))).rejects.toThrow('test refuses INSERT on sport_league_season_competition_slot_game_provider_mappings');

    expect(await confirmedThere()).toEqual([]);
    expect((await openFindings(league.id)).map((finding) => finding.providerValue)).toEqual(['QB']);

    const retry = await remapService(() => new Date(NOW.getTime() + 60_000)).run(payload);
    expect(retry.result).toEqual(expect.objectContaining({ missingMappings: 1, slotGamesConfirmed: 1 }));
    expect(await confirmedThere()).toEqual([{ externalId: 'g-501' }]);
    expect(await prisma.providerSyncFinding.count({ where: { sportLeagueId: league.id } })).toBe(1);
  });

  it('holds the switch, and leaves the league\'s syncs on the current provider league, while a re-map with a failed part is not finished, and lets it through once a re-map finishes every part (#3005)', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    const bowl = await testSlotId(prisma, league.id, new Date('2026-12-31T20:00:00.000Z'));
    await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: bowl, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-601' } });
    const settings = integrationSportEventServices(getAppPrisma(), providerLookup()).sportLeagues;
    const switchToNext = () => asWriteRoute(() => settings.selectSyncProviders(league.id, { providerLeagueId: league.nextProviderLeagueId }));

    await whileTableRefuses(prisma, 'sport_league_season_competition_slot_game_provider_mappings', 'INSERT', () => runRemapJob(league));

    const latest = await eachCallAsWriteRoute(integrationAdapters().providerRemap, ['writePlayerMappings', 'writeGameMappings']).findLatestRemap(league.id, league.nextProviderLeagueId);
    expect(latest?.status).not.toBe(BackgroundJobStatus.SUCCEEDED);
    await expect(switchToNext()).rejects.toMatchObject({ code: 'PROVIDER_SWITCH_NOT_READY' });
    expect(await syncMappingIdOf(prisma, league.id)).toBe(league.currentMappingId);

    await runRemapJob(league, () => new Date(NOW.getTime() + 60_000));
    await switchToNext();
    expect(await syncMappingIdOf(prisma, league.id)).toBe(league.nextMappingId);
  });

  it('confirms a slot game a root admin confirmed between a Season part\'s fetch and its write, since the write reads the Season\'s confirmed games again (#3005)', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    const payload = { sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, fromSportLeagueProviderMappingId: league.currentMappingId };
    const confirm = async (externalId: string, startsAt: string) => prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: await testSlotId(prisma, league.id, new Date(startsAt)), sportLeagueProviderMappingId: league.currentMappingId, externalId } });
    await confirm('g-501', '2026-12-31T20:00:00.000Z');

    const plan = await remapServiceBuilt().parts(payload);
    const season = expectDefined(plan.parts.find((part) => part.name === `season:${league.seasonId}`), 'the Season\'s part');
    const write = season.fetch === undefined ? season.write : await season.fetch();
    await confirm('g-502', '2027-01-01T20:00:00.000Z');
    await new PrismaUnitOfWork(getAppPrisma(), JOB_UNIT_OF_WORK).run(write);

    expect(await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({ where: { sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId }, select: { externalId: true }, orderBy: { externalId: 'asc' } })).toEqual([{ externalId: 'g-501' }, { externalId: 'g-502' }]);
  });

  it('[run-twice] a second re-map onto the same provider league confirms no slot game again and raises nothing new, only seeing its open finding once more', async () => {
    const league = await footballLeague();
    const prisma = getPrisma();
    // A position the new provider league has no code for: an ERROR the run raises, and raises again.
    await positionMappedAt(league.id, 'QB', [league.currentMappingId]);
    const bowl = await testSlotId(prisma, league.id, new Date('2026-12-31T20:00:00.000Z'));
    await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: bowl, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-501' } });
    const payload = { sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, fromSportLeagueProviderMappingId: league.currentMappingId };

    const first = await remapService().run(payload);
    expect(first.result).toEqual(expect.objectContaining({ slotGamesConfirmed: 1 }));
    expect((await openFindings(league.id)).map((finding) => finding.severity)).toEqual([ProviderSyncFindingSeverity.ERROR]);

    const again = await expectSecondRunWritesNothing(() => remapService().run(payload), { ignoreColumns: FINDING_SEEN_AGAIN });
    expect(again.result).toEqual(expect.objectContaining({ slotGamesConfirmed: 0 }));
  });

  it('[stopped-halfway] a re-map stopped after any number of its parts committed leaves nothing a clean run cannot finish: the next run confirms what is left, and a run after that writes nothing new', async () => {
    const prisma = getPrisma();
    /** The run-twice league: a position the new provider league has no code for, and a slot game to confirm. */
    const leagueToRemap = async () => {
      const league = await footballLeague();
      await positionMappedAt(league.id, 'QB', [league.currentMappingId]);
      const bowl = await testSlotId(prisma, league.id, new Date('2026-12-31T20:00:00.000Z'));
      await prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.create({ data: { sportLeagueId: league.id, sportLeagueSeasonCompetitionSlotId: bowl, sportLeagueProviderMappingId: league.currentMappingId, externalId: 'g-501' } });
      return { league, bowl, payload: { sportLeagueId: league.id, sportLeagueProviderMappingId: league.nextMappingId, fromSportLeagueProviderMappingId: league.currentMappingId } };
    };
    const { partCount } = await remapService().stoppedAfter((await leagueToRemap()).payload, 0);
    expect(partCount).toBeGreaterThan(1);

    for (let committed = 1; committed <= partCount; committed += 1) {
      const { league, bowl, payload } = await leagueToRemap();
      // The task stops: these parts are saved, and the rest and the closing write never run.
      await remapService().stoppedAfter(payload, committed);

      await remapService().run(payload);

      // The slot game is confirmed at the new provider league once, whichever try wrote it, and the finding is open once.
      await expect(prisma.sportLeagueSeasonCompetitionSlotGameProviderMapping.count({ where: { sportLeagueSeasonCompetitionSlotId: bowl, sportLeagueProviderMappingId: league.nextMappingId } })).resolves.toBe(1);
      expect({ committed, open: (await openFindings(league.id)).map((finding) => finding.severity) }).toEqual({ committed, open: [ProviderSyncFindingSeverity.ERROR] });
      const again = await expectSecondRunWritesNothing(() => remapService().run(payload), { ignoreColumns: FINDING_SEEN_AGAIN });
      expect(again.result).toEqual(expect.objectContaining({ slotGamesConfirmed: 0 }));
    }
  });
});
