import { refusedFieldOf } from '@poolmaster/contract/error-details';
import type { ErrorEnvelope } from '@poolmaster/shared/dto';
import { allRead, allReadSlate } from '../../support/feed-rows';
import { apiErrorDefinitions } from '../../support/api-error-definitions';
import { DomainEventType } from '../../../packages/core-api/src/modules/domain-events';
import { inPartsWithItems } from '../../support/fetch-then-write';
import { resultsVersionsSince } from '../results-version';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { JobStartedAs, AdminOverrideCloseReason, AdminOverrideFact, AdminOverrideKind, AdminOverrideStatus, GameSideStatus, JobTrigger, ProviderSyncFindingAction, ProviderSyncFindingKind, ProviderSyncFindingReason, ProviderSyncFindingStatus, SeasonSlotStatus, Sport, SportEventStatus, ProviderEventIdKind, StartPrecision } from '@poolmaster/shared/domain';
import { zRaceResultEntryResponse, zFindingsListResponse } from '@poolmaster/contract/sdk/schemas';
import { publishLiveScoreUpdate } from '../../../packages/core-api/src/modules/ingestion/core/score-publisher';
import { scoringFamilyForEvent } from '../../../packages/core-api/src/modules/scoring-families';
import { type RaceSessionUpdate } from '@poolmaster/shared/dto';
import { createRaceResultService } from '../../../packages/core-api/src/modules/events/wiring';
import { LeagueEventsSync } from '../../../packages/core-api/src/modules/events/league-events-sync';
import type { ProviderEventDetailSummary } from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { BALLDONTLIE_TEST_PROVIDER_ID } from '../../support/balldontlie-provider-rows';
import { testDomainEvents } from '../../support/domain-events';
import { selectSyncProvider, syncLeagueTo, syncSeasonsTo, SYNCED_PROVIDER_CODE } from '../../support/league-sync';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { sportPlay } from '../../support/sport-play';
import { sportRowKeys } from '../../support/sport-rows';
import { nameSlotDefinitionFor } from '../../support/sync-slots';
import { vendor } from '../../support/provider-places';
import {
  cleanupTestData,
  getAppPrisma,
  getPrisma,
  integrationBackgroundJobs,
  integrationSportEventServices,
  integrationSyncFindings,
  integrationSeasonTeams,
  setupIntegrationTests,
  teardownIntegrationTests,
  endJobAnswer,
  integrationAdapters,
  integrationEventDerivations,
  viaRootAdminWriteRoute, integrationJobUnitOfWork, viaScoreSyncUnit, createTestUser, getApp, providerRowIdOf,
  integrationOwners,
} from '../helpers';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { expectAtMostStatements, recordStatements } from '../statement-log';
import { NO_WEEK_POLLS } from '../../support/week-polls';
import { expectDefined } from '../../support/expect-defined';
import { beginClosingYearOf } from '../../support/championship-years';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import { syncFindingsIn } from '../../support/findings-rows';

// Formula 1 from the feed (#2045) against real Postgres: a Grand Prix weekend lands on its Season
// slot with only the sessions its league plays as Rounds, and the feed's race results land on the
// race's FIELD Game with the drivers as its sides. The provider's slate and results are the one
// stand-in: the adapter's reads of BALLDONTLIE are tested on their own.

beforeAll(() => setupIntegrationTests());
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NOW = new Date('2027-05-01T12:00:00Z');
const RACE_START = new Date('2027-05-30T13:00:00Z');

/** A racing league synced from BALLDONTLIE's Formula 1, playing `playedTypes`, with a Monaco slot matched by name. */
async function formulaOne(playedTypes: readonly string[] = ['Race']) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.AUTO_RACING },
    create: { sport: Sport.AUTO_RACING, ...sportRowKeys(Sport.AUTO_RACING) },
    update: {},
  });
  const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Race League ${randomUUID().slice(0, 8)}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'f1');
  const [seasonId] = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027]);
  await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern: 'monaco grand prix', seasonIds: [seasonId] });
  await prisma.sportLeagueProviderSessionTypeMapping.createMany({
    data: playedTypes.map((providerSessionType) => ({ sportLeagueId: league.id, sportLeagueProviderMappingId, providerSessionType })),
  });
  return { league, sport };
}

/** The Monaco weekend as the feed lists it: practice, qualifying and the race, out of order. */
function monaco(sessions = [
  { providerSessionId: '5503', sessionType: 'Race', startsAt: RACE_START },
  { providerSessionId: '5501', sessionType: 'Practice', startsAt: new Date('2027-05-28T11:30:00Z') },
  { providerSessionId: '5502', sessionType: 'Qualifying', startsAt: new Date('2027-05-29T14:00:00Z') },
]): ProviderEventDetailSummary & { externalId: string } {
  return {
    externalId: 'f1-1108',
    idKind: ProviderEventIdKind.EVENT,
    name: 'Monaco Grand Prix',
    venue: 'Circuit de Monaco', location: null,
    startDate: new Date('2027-05-28T11:30:00Z'),
    end: { at: RACE_START, precision: StartPrecision.DATE_TIME },
    providerSlots: [{ place: vendor('f1-1108'), startsAt: new Date('2027-05-28T11:30:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: RACE_START, endsAtPrecision: StartPrecision.DATE_TIME }],
    sessions,
  };
}

async function runEventsSync(sportLeagueId: string, events: Array<ProviderEventDetailSummary & { externalId: string }>) {
  const prisma = getAppPrisma();
  // One ledger marks the run and records its outcome, as the app wires it.
  const runLedger = new ProviderSyncRunLedger(integrationOwners(prisma).ingestion.providerSyncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, integrationSyncFindings(prisma));
  const sync = new LeagueEventsSync({
    errorDefinitions: apiErrorDefinitions,
    years: integrationAdapters().championshipYears,
    sportLeagues: integrationAdapters(prisma).sportLeagueSyncs,
    seasonSchedule: { listSeasonEvents: async () => allReadSlate(events), listLeagueTeams: async () => allRead([]), listRegularSeasonGames: async () => allRead([]), listTimedStarts: async () => [], readSeasonScheduleState: async () => null },
    firstGames: { read: async () => [], write: async () => [] },
    // No feed here states whether a Season's schedule is whole (#2644).
    seasonScheduleStates: { fromFeed: async () => null },
    ratingWindow: { windowSlotsNeeded: async () => [] },
    slotStatuses: { cancelUnplayedWeek: async () => false },
    seasonTeams: integrationSeasonTeams(prisma),
    seasonRows: integrationAdapters(prisma).sportLeagueSeasons,
    runMarks: new FetchingJobRunMarks(runLedger, integrationJobUnitOfWork(prisma)),
    seasons: integrationAdapters(prisma).sportLeagueSeasons,
    findings: integrationSyncFindings(prisma),
    sportEvents: integrationSportEventServices(prisma).sportEvents,
    runLedger,
    weekPolls: NO_WEEK_POLLS,
    jobs: integrationBackgroundJobs(prisma).queue,
    syncNowJobs: integrationBackgroundJobs(prisma).queue.as(JobStartedAs.OWN_REQUEST),
    now: () => NOW,
  });
  await endJobAnswer(() => inPartsWithItems(sync.parts({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, { jobId: randomUUID(), attempt: 1, renewLease: async () => true, trigger: JobTrigger.SCHEDULE }), integrationJobUnitOfWork(getAppPrisma())));
}

const eventsOf = (sportLeagueId: string) => getPrisma().sportEvent.findMany({
  where: { sportLeagueId },
  select: { id: true, name: true, roundSchedule: { select: { roundNumber: true, scheduledDate: true }, orderBy: { roundNumber: 'asc' } }, slots: { select: { id: true } } },
});

/** The drivers on the event's field, each mapped to their feed id as the field sync maps them. */
async function gridOf(sportEventId: string, sportLeagueId: string, feedIds: readonly string[]) {
  const prisma = getPrisma();
  const entries = [];
  for (const feedId of feedIds) {
    const participant = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Driver ${feedId}`, participantType: 'INDIVIDUAL' } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'INDIVIDUAL', externalId: feedId, participantId: participant.id, sportLeagueId } });
    entries.push(await prisma.sportEventParticipant.create({ data: { sportEventId, participantId: participant.id } }));
  }
  return entries;
}

describe('Formula 1 as the migration maps it (#2045)', () => {
  it('maps the league to BALLDONTLIE\'s schedule-only f1 league, each Grand Prix by its name, each Season by its year and only the Race played, leaving its sync for an admin to turn on', async () => {
    const prisma = getPrisma();
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({
      where: { providerLeague: { code: 'f1' }, sportLeague: { sport: { sport: Sport.AUTO_RACING } } },
      select: {
        syncKinds: { select: { syncKind: true } },
        providerLeague: { select: { webhookEventSet: true } },
        sessionTypes: { select: { providerSessionType: true } },
        slotMappings: { select: { matchType: true, providerValue: true } },
        seasonMappings: { select: { providerSeasonId: true }, orderBy: { providerSeasonId: 'asc' } },
      },
    });

    expect(mapping.syncKinds).toEqual([]);
    expect(mapping.providerLeague.webhookEventSet).toBe('NONE');
    expect(mapping.sessionTypes).toEqual([{ providerSessionType: 'Race' }]);
    expect(mapping.slotMappings).toHaveLength(25);
    expect(mapping.slotMappings).toEqual(expect.arrayContaining([{ matchType: 'NAME_PATTERN', providerValue: 'monaco grand prix' }, { matchType: 'NAME_PATTERN', providerValue: 'sao paulo grand prix' }]));
    expect(mapping.seasonMappings.map((row) => row.providerSeasonId)).toEqual(['2025', '2026', '2027']);
  });
});

describe('A Formula 1 weekend from the events sync (#2045)', () => {
  it('lands the Grand Prix on its Season slot with one Round, the race, at the race\'s start: practice and qualifying are not synced', async () => {
    const { league } = await formulaOne();

    await runEventsSync(league.id, [monaco()]);

    const [event] = await eventsOf(league.id);
    expect(event.name).toBe('Monaco Grand Prix');
    expect(event.slots).toHaveLength(1);
    expect(event.roundSchedule).toEqual([{ roundNumber: 1, scheduledDate: RACE_START }]);
  });

  it('numbers each session the league plays as a Round in the order they start, when it plays the sprint too', async () => {
    const { league } = await formulaOne(['Race', 'Sprint']);
    const sprintStart = new Date('2027-05-29T10:30:00Z');

    await runEventsSync(league.id, [monaco([{ providerSessionId: '5503', sessionType: 'Race', startsAt: RACE_START }, { providerSessionId: '5504', sessionType: 'Sprint', startsAt: sprintStart }])]);

    const [event] = await eventsOf(league.id);
    expect(event.roundSchedule).toEqual([{ roundNumber: 1, scheduledDate: sprintStart }, { roundNumber: 2, scheduledDate: RACE_START }]);
  });

  it('creates no event for a weekend with no session of a type its league plays scheduled yet', async () => {
    const { league } = await formulaOne();

    await runEventsSync(league.id, [monaco([{ providerSessionId: '5501', sessionType: 'Practice', startsAt: new Date('2027-05-28T11:30:00Z') }])]);

    expect(await eventsOf(league.id)).toEqual([]);
  });
});

describe('Formula 1 race results from the feed (#2045)', () => {
  const runner = (feedId: string, position: number | null, status: GameSideStatus = GameSideStatus.FINISHED) => ({ participantExternalId: feedId, status, position });
  const session = (overrides: Partial<RaceSessionUpdate>): RaceSessionUpdate => ({
    providerSessionId: '5503', sessionType: 'Race', startsAt: RACE_START.toISOString(), isOfficial: true, runners: [], ...overrides,
  });

  it('writes the race onto its Round\'s FIELD Game with each driver a side, reading which sessions the league plays from its mappings, and writes no practice', async () => {
    const { league } = await formulaOne();
    await runEventsSync(league.id, [monaco()]);
    const [event] = await eventsOf(league.id);
    const prisma = getPrisma();
    const [norris, leclerc, piastri] = await gridOf(event.id, league.id, ['31', '32', '33']);

    const outcome = await calledVia(createRaceResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistSessionUpdatesForSportEvent: viaScoreSyncUnit }).persistSessionUpdatesForSportEvent(event.id, [
      session({ providerSessionId: '5501', sessionType: 'Practice', startsAt: '2027-05-28T11:30:00.000Z', runners: [runner('33', 1), runner('31', 2)] }),
      session({ runners: [runner('31', 1), runner('32', 2), runner('33', null, GameSideStatus.DID_NOT_FINISH)] }),
    ], [], SYNCED_PROVIDER_CODE);

    const sides = await prisma.sportEventRoundMatchGameSideResult.findMany({
      where: { game: { match: { sportEventRound: { sportEventId: event.id } } } },
      select: { status: true, position: true, side: { select: { sportEventParticipantId: true } }, game: { select: { status: true, match: { select: { sportEventRound: { select: { roundNumber: true } } } } } } },
      orderBy: { position: { sort: 'asc', nulls: 'last' } },
    });
    expect(sides.map((side) => [side.side.sportEventParticipantId, side.status, side.position, side.game.match.sportEventRound.roundNumber, side.game.status])).toEqual([
      [norris.id, GameSideStatus.FINISHED, 1, 1, 'COMPLETED'],
      [leclerc.id, GameSideStatus.FINISHED, 2, 1, 'COMPLETED'],
      [piastri.id, GameSideStatus.DID_NOT_FINISH, null, 1, 'COMPLETED'],
    ]);
    expect(outcome).toMatchObject({ updatesReturned: 5, updatesPersisted: 3, updatesSkipped: 2, unmappedExternalIds: [] });
  });

  it('reports an official race as a status moved and queues no slot refresh; the publisher\'s derivation of the batch completes the Grand Prix\'s Season slot (#3111)', async () => {
    const { league } = await formulaOne();
    await runEventsSync(league.id, [monaco()]);
    const [event] = await eventsOf(league.id);
    const prisma = getPrisma();
    await gridOf(event.id, league.id, ['31', '32']);

    const outcome = await calledVia(createRaceResultService(integrationAdapters(), integrationSyncFindings(), integrationEventDerivations()), viaRootAdminWriteRoute, { persistSessionUpdatesForSportEvent: viaScoreSyncUnit }).persistSessionUpdatesForSportEvent(event.id, [
      session({ runners: [runner('31', 1), runner('32', 2)] }),
    ], [], SYNCED_PROVIDER_CODE);

    // Its results are the publisher's derivation's to record, with the event's new results version (#3113).
    expect(outcome.changed).toEqual([{ sportEventId: event.id, wrote: [EventWrite.MATCH_STATUS_MOVED], results: [{ type: DomainEventType.SPORT_EVENT_RESULTS_CHANGED, sportEventId: event.id }] }]);
    // What the score publisher runs once the batch is written.
    await integrationEventDerivations().afterWrite([event.id], []);
    const slot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportEventId: event.id }, select: { seasonSlot: { select: { status: true } } } });
    expect(slot.seasonSlot.status).toBe(SeasonSlotStatus.COMPLETED);
  });
});

describe('A root admin\'s race result on a synced Formula 1 race (#3284)', () => {
  const runner = (feedId: string, position: number | null, status: GameSideStatus = GameSideStatus.FINISHED) => ({ participantExternalId: feedId, status, position });

  /** Monaco from the feed with Norris first and Leclerc second, the root admin's entry of one driver's result, and the override actions. */
  async function syncedRace() {
    const { league } = await formulaOne();
    await runEventsSync(league.id, [monaco()]);
    const [event] = await eventsOf(league.id);
    const prisma = getPrisma();
    const [norris, leclerc] = await gridOf(event.id, league.id, ['31', '32']);
    // The race is under way, so the score sync takes its results.
    await prisma.sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.IN_PROGRESS } });
    const providerRowId = await providerRowIdOf(SYNCED_PROVIDER_CODE);
    /** One score sync sending the race official, with each driver's place. */
    const tick = (norrisPlace: number, leclercPlace: number) => viaJobHandler(() => integrationJobUnitOfWork().run(() => publishLiveScoreUpdate(
      { category: 'RACE', externalEventId: 'f1-1108', sessions: [{ providerSessionId: '5503', sessionType: 'Race', startsAt: RACE_START.toISOString(), isOfficial: true, runners: [runner('31', norrisPlace), runner('32', leclercPlace)] }] },
      // The event the scores job names, as the score sync resolves the feed's id for it.
      { sportEventId: event.id },
      { years: integrationAdapters().championshipYears, now: () => new Date(), ports: integrationAdapters(getAppPrisma()), providerCode: SYNCED_PROVIDER_CODE, providerRowId, domainEvents: testDomainEvents(), scoringFamilyForEvent, findings: integrationSyncFindings(), derivations: integrationEventDerivations() },
    )));
    const admin = await createTestUser({ isRootAdmin: true });
    const enter = (sportEventParticipantId: string, payload: Record<string, unknown>, roundNumber = 1) => getApp().inject({ method: 'PUT', url: `/api/v1/events/${event.id}/rounds/${String(roundNumber)}/race-results/${sportEventParticipantId}`, headers: admin.headers, payload });
    const act = (overrideId: string, action: 'removal' | 'keep') => getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${overrideId}/${action}`, headers: { authorization: `Bearer ${admin.accessToken}` } });
    /** The driver's side result in the race: status and place. */
    const resultOf = (sportEventParticipantId: string) => prisma.sportEventRoundMatchGameSideResult.findFirstOrThrow({ where: { side: { sportEventParticipantId } }, select: { id: true, status: true, position: true } });
    const placeOf = async (sportEventParticipantId: string) => (await prisma.sportEventParticipantStanding.findFirstOrThrow({ where: { sportEventParticipantId }, select: { position: true } })).position;
    const overridesOf = (sportEventParticipantId: string) => prisma.adminOverride.findMany({ where: { sideResult: { side: { sportEventParticipantId } } }, select: { id: true, fact: true, kind: true, status: true, closeReason: true, note: true, enteredByUserId: true }, orderBy: { enteredAt: 'asc' } });
    const findingsOf = (adminOverrideId: string) => prisma.providerSyncFinding.findMany({ where: { adminOverrideId }, select: { kind: true, status: true } });
    return { league, event, norris, leclerc, admin, tick, enter, act, resultOf, placeOf, overridesOf, findingsOf };
  }

  it('opens a correction on the driver\'s result with the note, which the score sync keeps while the feed differs, raising FEED_DISAGREES_WITH_OVERRIDE, and refuses one with no note with 422 and the held result with 409', async () => {
    const { norris, leclerc, admin, tick, enter, resultOf, placeOf, overridesOf, findingsOf } = await syncedRace();
    await tick(1, 2);

    const unnoted = await enter(norris.id, { status: GameSideStatus.FINISHED, position: 2, note: null });
    expect([unnoted.statusCode, unnoted.json<{ error: { code: string } }>().error.code]).toEqual([422, 'ADMIN_OVERRIDE_NOTE_REQUIRED']);
    expect(refusedFieldOf(unnoted.json<ErrorEnvelope>().error)).toBe('note');
    const entered = await enter(norris.id, { status: GameSideStatus.DISQUALIFIED, position: null, note: 'Disqualified after the race for a fuel breach.' });
    expect(entered.statusCode).toBe(200);
    expect(zRaceResultEntryResponse.parse(entered.json()).entry).toBeDefined();
    await tick(1, 2);

    await expect(resultOf(norris.id)).resolves.toMatchObject({ status: GameSideStatus.DISQUALIFIED, position: null });
    await expect(resultOf(leclerc.id)).resolves.toMatchObject({ status: GameSideStatus.FINISHED, position: 2 });
    await expect(placeOf(norris.id)).resolves.toBeNull();
    const [override, ...more] = await overridesOf(norris.id);
    expect(more).toEqual([]);
    expect(override).toMatchObject({ fact: AdminOverrideFact.RACE_RESULT, kind: AdminOverrideKind.CORRECTION, status: AdminOverrideStatus.OPEN, note: 'Disqualified after the race for a fuel breach.', enteredByUserId: admin.user.id });
    await expect(findingsOf(override.id)).resolves.toEqual([{ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN }]);
    const same = await enter(norris.id, { status: GameSideStatus.DISQUALIFIED, position: null, note: 'Again.' });
    expect([same.statusCode, same.json<{ error: { code: string } }>().error.code]).toEqual([409, 'ADMIN_OVERRIDE_SAME_AS_FEED']);
  });

  it('reads a synced race\'s results and settled slots once and takes the event\'s lock once when a root admin enters a driver\'s result, with no read of the results after the write (#3731)', async () => {
    const { norris, tick, enter } = await syncedRace();
    await tick(1, 2);

    const { result, statements } = await recordStatements(() => enter(norris.id, { status: GameSideStatus.FINISHED, position: 2, note: 'A time penalty dropped him to second.' }));

    expect(result.statusCode).toBe(200);
    // The entry's lock, before the reads it protects; the write under it takes no second one.
    expect(statements.filter(({ sql }) => sql.includes('FROM "sport_events" WHERE id = $1::uuid FOR NO KEY UPDATE'))).toHaveLength(1);
    // The settled slots are read once, and the side result's id comes back from the write: 89 statements before #3731.
    // The tier-set slot read places each slot in play order by its competition and phase (#2971), two statements more.
    expectAtMostStatements(statements, 79);
  });

  it('gives the race its new results version with a root admin\'s result, and none for a feed tick that leaves the corrected driver as entered (#3113)', async () => {
    const { event, norris, tick, enter } = await syncedRace();
    await tick(1, 2);
    const moved = await resultsVersionsSince([event.id]);

    expect((await enter(norris.id, { status: GameSideStatus.FINISHED, position: 2, note: 'A time penalty dropped him to second.' })).statusCode).toBe(200);
    const [afterEntry] = await moved();
    expect(afterEntry).toBeGreaterThan(0);
    // The feed sends its own order again: the corrected driver stays as entered, and the other driver's place is as stored.
    await tick(1, 2);

    await expect(moved()).resolves.toEqual([afterEntry]);
  });

  it('closes a correction as FEED_AGREED once the feed sends the admin\'s result, and resolves its finding', async () => {
    const { norris, tick, enter, resultOf, overridesOf, findingsOf } = await syncedRace();
    await tick(1, 2);
    expect((await enter(norris.id, { status: GameSideStatus.FINISHED, position: 2, note: 'A time penalty dropped him to second.' })).statusCode).toBe(200);
    await tick(1, 2);

    await tick(2, 1);

    const [override] = await overridesOf(norris.id);
    expect(override).toMatchObject({ status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.FEED_AGREED });
    await expect(findingsOf(override.id)).resolves.toEqual([{ kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.RESOLVED }]);
    await expect(resultOf(norris.id)).resolves.toMatchObject({ status: GameSideStatus.FINISHED, position: 2 });
  });

  it('removes a correction on a race past its sync window by writing the feed\'s result it held out, as the feed\'s, closed RELEASED_BY_ADMIN', async () => {
    const { league, event, norris, tick, enter, act, resultOf, overridesOf } = await syncedRace();
    await tick(1, 2);
    expect((await enter(norris.id, { status: GameSideStatus.FINISHED, position: 2, note: 'A time penalty dropped him to second.' })).statusCode).toBe(200);
    await tick(1, 2);
    const [{ id }] = await overridesOf(norris.id);
    // The league syncs its scores from the feed; the race finished a month ago, so that sync no longer runs on it.
    const mapping = await getPrisma().sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { id: true } });
    await selectSyncProvider(getPrisma(), league.id, mapping.id);
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000) } });

    try {
      expect((await act(id, 'removal')).statusCode).toBe(200);
    } finally {
      await selectSyncProvider(getPrisma(), league.id, null);
    }

    expect(await overridesOf(norris.id)).toEqual([expect.objectContaining({ id, status: AdminOverrideStatus.CLOSED, closeReason: AdminOverrideCloseReason.RELEASED_BY_ADMIN })]);
    await expect(resultOf(norris.id)).resolves.toMatchObject({ status: GameSideStatus.FINISHED, position: 1 });
  });

  it('raises one FEED_RESULT_NOT_APPLIED warning, counting both drivers whose finish differs, for a feed result past the race\'s correction window, writing nothing, and resolves it when a refused result agrees (#3798)', async () => {
    const { event, norris, tick, resultOf } = await syncedRace();
    await tick(1, 2);
    // The race finished a month ago, so its correction window has closed.
    await getPrisma().sportEvent.update({ where: { id: event.id }, data: { status: SportEventStatus.COMPLETED, endDate: new Date(Date.now() - 30 * 24 * 60 * 60_000) } });
    const lateCorrections = () => getPrisma().providerSyncFinding.findMany({ where: { sportEventId: event.id, kind: ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED }, select: { status: true, reasonCount: true } });

    await tick(2, 1);

    expect(await lateCorrections()).toEqual([{ status: ProviderSyncFindingStatus.OPEN, reasonCount: 2 }]);
    await expect(resultOf(norris.id)).resolves.toMatchObject({ status: GameSideStatus.FINISHED, position: 1 });

    await tick(1, 2);
    expect(await lateCorrections()).toEqual([expect.objectContaining({ status: ProviderSyncFindingStatus.RESOLVED })]);
  });

  it('writes nothing a late feed result says once the championship year has begun to close, whatever the correction window, and raises one finding a root admin can only waive, which a resend leaves waived (#4017)', async () => {
    const { event, norris, tick, resultOf } = await syncedRace();
    await tick(1, 2);
    await beginClosingYearOf(getPrisma(), event.id);
    const admin = await createTestUser({ isRootAdmin: true });
    const findings = async () => {
      const response = await getApp().inject({ method: 'GET', url: '/api/v1/ingestion/findings/', headers: admin.headers });
      return syncFindingsIn(zFindingsListResponse.parse(response.json())).filter((finding) => finding.sportEvent?.id === event.id && finding.kind === ProviderSyncFindingKind.FEED_RESULT_NOT_APPLIED);
    };

    await tick(2, 1);

    await expect(resultOf(norris.id)).resolves.toMatchObject({ status: GameSideStatus.FINISHED, position: 1 });
    const [raised] = await findings();
    expect(raised).toMatchObject({ status: ProviderSyncFindingStatus.OPEN, reason: ProviderSyncFindingReason.CHAMPIONSHIP_YEAR_CLOSED, actions: [ProviderSyncFindingAction.WAIVE] });
    const answer = (payload: object) => getApp().inject({ method: 'POST', url: `/api/v1/ingestion/sync-findings/${expectDefined(raised).id}/status`, headers: admin.headers, payload });
    expect((await answer({ action: 'RESOLVE', seenStatus: 'OPEN' })).statusCode).toBe(409);
    expect((await answer({ action: 'WAIVE', seenStatus: 'OPEN', waiveNote: 'The year is over; the result stands.' })).statusCode).toBe(200);

    await tick(2, 1);

    expect((await findings()).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.WAIVED]);
  });

  it('refuses a place on a driver that did not finish with 422 RACE_RESULT_ROWS_INVALID and a driver with no result in that round with 404, opening no override', async () => {
    const { norris, leclerc, tick, enter, overridesOf } = await syncedRace();
    await tick(1, 2);

    const placed = await enter(norris.id, { status: GameSideStatus.DID_NOT_FINISH, position: 3, note: 'Retired on lap 50.' });
    const noRound = await enter(leclerc.id, { status: GameSideStatus.FINISHED, position: 1, note: 'Not run.' }, 2);

    expect([placed.statusCode, placed.json<{ error: { code: string } }>().error.code]).toEqual([422, 'RACE_RESULT_ROWS_INVALID']);
    expect([noRound.statusCode, noRound.json<{ error: { code: string } }>().error.code]).toEqual([404, 'EVENT_PARTICIPANT_NOT_FOUND']);
    expect([...(await overridesOf(norris.id)), ...(await overridesOf(leclerc.id))]).toEqual([]);
  });
});
