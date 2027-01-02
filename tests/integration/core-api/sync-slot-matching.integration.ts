import { allRead, allReadSlate, unreadGameOf } from '../../support/feed-rows';
import { Credential } from '../../../packages/core-api/src/core/config';
import { apiErrorDefinitions } from '../../support/api-error-definitions';
import { keptItemErrorsIn } from '../../support/kept-item-errors';
import { fetchThenWrite } from '../../support/fetch-then-write';
import { calledVia } from '../../support/in-memory-background-jobs';
import { EventWrite } from '../../../packages/core-api/src/modules/events/event-derivations';
import { expect } from '@jest/globals';
import { randomUUID } from 'node:crypto';
import { holdContestLocks, waitsBehind } from '../contest-lock';
import { linkUndatedSyncedSlot, testSlotIdIn, undatedSyncedSlotIdIn } from '../../support/test-slots';
import { createEventOnSlots } from '../../support/slotted-events';
import { JobStartedAs, BackgroundJobStatus, BackgroundJobType, EventGrouping, JobErrorType, ProviderCode, ProviderEventIdKind, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncFindingStatus, SeasonCompetitionStatus, SeasonSlotStatus, Sport, SportEventStatus, ProviderSeasonType, samePlace, seasonPlace, SlotProviderMatchType, type ProviderPlace, StartPrecision } from '@poolmaster/shared/domain';
import { LeagueEventsSync } from '../../../packages/core-api/src/modules/events/league-events-sync';
import { type ProviderSeasonScheduleReader, type ProviderEventDetailSummary, type SeasonSlate } from '../../../packages/core-api/src/modules/events/provider-season-schedule-reader';
import { BalldontlieAdapter } from '../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-adapter';
import { ProviderRegistry } from '../../../packages/core-api/src/modules/ingestion/core/provider-registry';
import { BALLDONTLIE_TEST_PROVIDER_ID, balldontlieLeague } from '../../support/balldontlie-provider-rows';
import { asJobUnit, asRootAdminRequest, asWriteRoute, cleanupTestData, createTestUser, eachCallAsWriteRoute, endJobAnswer, getApp, getAppPrisma, getPrisma, getProviderRegistry, integrationAdapters, integrationBackgroundJobs, integrationEventDerivations, integrationEventDetailWrite, integrationEventSyncJobs, integrationSportEventServices, integrationSyncFindings, integrationSeasonCompetitionStatuses, integrationSeasonTeams, setupIntegrationTests, teardownIntegrationTests, viaJobUnit, providerRowIdOf, viaFieldSyncUnit, integrationJobUnitOfWork, withoutJsonBodyHeaders, integrationOwners, integrationSeasonSchedule, integrationSeasonSlotDates } from '../helpers';
import { inPartsStoppedAfter, inPartsWithItems } from '../../support/fetch-then-write';
import { whileTableRefuses } from '../refused-writes';
import { sportLeagueRowDefaults } from '../../support/league-profiles';
import { syncLeagueTo, syncSeasonsTo } from '../../support/league-sync';
import { viaSweep } from '../../support/in-memory-background-jobs';
import { syncLeagueEventsJob } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { sportRowKeys } from '../../support/sport-rows';
import { sportPlay } from '../../support/sport-play';
import { calendarWeekSlotFor, nameSlotDefinitionFor, syncSlotsFor, type TestSlotWindow } from '../../support/sync-slots';
import { post, reg, vendor } from '../../support/provider-places';
import { expectDefined } from '../../support/expect-defined';
import { recordStatements, statementCounts } from '../statement-log';
import { ContestStatus, JobTrigger, LockSource, MatchStatus, ProviderSyncKind, ProviderSyncRunStatus, SlotWindowStatus, slotDatesFromKickoffs, SportEventParticipantStatus } from '@poolmaster/shared/domain';
import { ProviderSyncRunDetailDtoSchema, ProviderSyncRunDetailsDtoSchema, SeasonSlotGamesResponseSchema } from '@poolmaster/shared/dto';
import type { ProviderParticipant, ProviderSeasonEvents, SportDataProvider, SportEvent, SportEventDetail } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';
import { unexercised } from '../../support/unexercised';
import { IngestionPersistence } from '../../../packages/core-api/src/modules/ingestion/persistence/ingestion-persistence';
import { testDomainEvents } from '../../support/domain-events';
import { createMatchRow } from '../../support/match-rows';
import { createPickEmContestRow } from '../../support/ranked-pick-em-contests';
import { zErrorEnvelope, zWeekPollFillConsequenceDto, zWeekPollResponse } from '@poolmaster/contract/sdk/schemas';
import { LockTimeService } from '../../../packages/core-api/src/modules/events/lock-time-service';
import { SYNCED_PROVIDER_CODE, selectSyncProvider } from '../../support/league-sync';
import { get, okBody } from '../list-route-seeds';
import { expectConstantQueries, expectSameStatementCount } from '../query-scaling';
import type { TestUserResult } from '../helpers';
import { FetchingJobRunMarks, ProviderSyncRunLedger } from '../../../packages/core-api/src/modules/ingestion/persistence/provider-sync-run-ledger';
import { ValueSyncedFieldJobPayloadSchema } from '../../../packages/core-api/src/modules/events/value-synced-field-job';
import { SyncedFieldValuationService } from '../../../packages/core-api/src/modules/events/synced-field-valuation';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { expectSecondRunWritesNothing, FINDING_SEEN_AGAIN, LAST_LISTED, SYNC_RUN_PER_TRY } from '../run-twice';
import { setSlotStatusByHand } from '../../support/slot-status-by-hand';
import { SyncLeagueEventsOf } from '../../../packages/core-api/src/modules/events/league-events-sync-job';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { timed, timedPrecisionOf } from '../../support/timed-starts';
import { NO_WEEK_POLLS } from '../../support/week-polls';
import { WeekPollSync } from '../../../packages/core-api/src/modules/events/week-poll-sync';
import { TEST_PROVIDER_CALL_TUNING } from '../../support/system-config';
import { syncWriteDispositionDefinitions } from '../../../packages/core-api/src/composition/definitions';
import type { ProviderLiveScores } from '../../../packages/core-api/src/modules/ingestion/core/provider-interface';

/** The seeded BALLDONTLIE Provider row the syncs' findings are raised under (#3406), read once the database is set up. */
let PROVIDER_ROW_ID: string;

// The events sync matching a provider's games to Season slots by the code the provider names their
// place by (league model slice 8, #2005), against real Postgres. The provider's slate is the one
// stand-in: how the adapter reduces each league's games to codes is tested on its own.

beforeAll(async () => { await setupIntegrationTests(); PROVIDER_ROW_ID = await providerRowIdOf(ProviderCode.BALLDONTLIE); });
afterAll(async () => {
  await cleanupTestData();
  await teardownIntegrationTests();
});
beforeEach(() => cleanupTestData());

const NOW = new Date('2027-03-01T12:00:00Z');

type SlateEvent = ProviderEventDetailSummary & { externalId: string };

/** A play of one place, its games from `start` to `end`. */
const play = (place: ProviderPlace, start: string, end = start): { place: ProviderPlace; startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date; endsAtPrecision: StartPrecision } => ({ place, startsAt: new Date(start), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(end), endsAtPrecision: StartPrecision.DATE_TIME });

/** A provider event whose games are in `plays`, its dates their span: one of our events unless `idKind` says its id names a Season's slate. */
function slateEvent(externalId: string, name: string | null, plays: ReturnType<typeof play>[], idKind: ProviderEventIdKind = ProviderEventIdKind.EVENT): SlateEvent {
  const starts = plays.map((each) => each.startsAt.getTime());
  const ends = plays.map((each) => each.endsAt.getTime());
  return { externalId, idKind, name, venue: null, location: null, startDate: new Date(Math.min(...starts)), end: { at: new Date(Math.max(...ends)), precision: StartPrecision.DATE_TIME }, providerSlots: plays };
}

/** A golf tournament, its four rounds listed by the feed (#2355). */
const tournament = (externalId: string, name: string, plays: ReturnType<typeof play>[]): SlateEvent => ({ ...slateEvent(externalId, name, plays), rounds: 4 });

/**
 * A Season's one slate of games under the provider's id for the Season (#2338): its events are
 * found by their slots, and named by their competitions or their plays, never by the slate (#2442).
 */
const seasonSlateEvent = (providerSeasonId: string, plays: ReturnType<typeof play>[]) => slateEvent(providerSeasonId, null, plays, ProviderEventIdKind.SEASON_SLATE);

/** A Season's slate as a provider's feed lists it: the feed names none of our events by it (#2442). */
const feedSlate = ({ name: _slateNamesNone, ...slate }: SlateEvent) => ({ ...slate, idKind: ProviderEventIdKind.SEASON_SLATE });

/**
 * A football league synced from BALLDONTLIE's NFL (or the provider league `providerLeagueCode` names), with its 2027 Season current, and a slot for
 * each place in `slots`: listed by a template unless `covered` is false.
 */
async function footballLeague(slots: ReadonlyArray<{ place: ProviderPlace; covered?: boolean; competitionCode?: string; weekNumber?: number }>, providerLeagueCode = 'nfl') {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  // The suffix starts with a letter: an all-digit word (a UUID's first 8 characters can be) is a week number to an event search.
  const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Slot League L${randomUUID().slice(0, 8)}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, providerLeagueCode);
  const [seasonId] = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027]);
  const slotIds: Array<{ place: ProviderPlace; id: string }> = [];
  for (const slot of slots) {
    const [id] = await syncSlotsFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, place: slot.place, seasonIds: [seasonId], covered: slot.covered, competitionCode: slot.competitionCode, weekNumber: slot.weekNumber });
    slotIds.push({ place: slot.place, id });
  }
  /** The Season slot mapped by `place`. */
  const slotIdOf = (place: ProviderPlace) => slotIds.find((slot) => samePlace(slot.place, place))?.id;
  return { league, seasonId, slotIdOf, sportLeagueProviderMappingId };
}

/**
 * Switches off the provider league the sport league syncs from, as a root admin does on the
 * Providers page while the task runs; answers what switches it back on.
 */
async function switchOffMappedProviderLeague(sportLeagueId: string): Promise<() => Promise<void>> {
  const prisma = getPrisma();
  const { sportLeagueProviderMapping } = await prisma.sportLeagueSyncProvider.findUniqueOrThrow({ where: { sportLeagueId_syncKind: { sportLeagueId, syncKind: ProviderSyncKind.EVENTS } }, select: { sportLeagueProviderMapping: { select: { providerLeagueId: true } } } });
  const id = sportLeagueProviderMapping.providerLeagueId;
  await prisma.providerLeague.update({ where: { id }, data: { isEnabled: false } });
  return async () => { await prisma.providerLeague.update({ where: { id }, data: { isEnabled: true } }); };
}

/** The league's events sync over `slate`, a list the test can change between runs, with any games of it that could not be read. */
function buildSync(slate: { events: SlateEvent[]; unreadGames?: SeasonSlate['unreadGames'] } | Pick<ProviderSeasonScheduleReader, 'listSeasonEvents' | 'listLeagueTeams' | 'listRegularSeasonGames' | 'listTimedStarts' | 'readSeasonScheduleState'>, now: () => Date = () => NOW, weekPolls: Pick<WeekPollSync, 'read' | 'write'> = NO_WEEK_POLLS) {
  const prisma = getAppPrisma();
  const backgroundJobs = integrationBackgroundJobs(prisma);
  // One ledger marks the run and records its outcome, as the app wires it.
  const runLedger = new ProviderSyncRunLedger(integrationOwners(prisma).ingestion.providerSyncRuns, syncWriteDispositionDefinitions, () => new Date(), undefined, integrationSyncFindings(prisma, undefined, now));
  return new LeagueEventsSync({
    errorDefinitions: apiErrorDefinitions,
    years: integrationAdapters().championshipYears,
    sportLeagues: integrationAdapters(prisma).sportLeagueSyncs,
    seasonSchedule: 'events' in slate ? { listSeasonEvents: async () => ({ ...allReadSlate(slate.events), unreadGames: slate.unreadGames ?? [] }), listLeagueTeams: async () => allRead([]), listRegularSeasonGames: async () => allRead([]), listTimedStarts: async () => [], readSeasonScheduleState: async () => null } : slate,
    firstGames: { read: async () => [], write: async () => [] },
    // No feed here states whether a Season's schedule is whole (#2644).
    seasonScheduleStates: { fromFeed: async () => null },
    ratingWindow: { windowSlotsNeeded: async () => [] },
    slotStatuses: { cancelUnplayedWeek: async () => false },
    seasonTeams: integrationSeasonTeams(prisma),
    seasonRows: integrationAdapters(prisma).sportLeagueSeasons,
    runMarks: new FetchingJobRunMarks(runLedger, integrationJobUnitOfWork(prisma)),
    seasons: integrationAdapters(prisma).sportLeagueSeasons,
    findings: integrationSyncFindings(prisma, undefined, now),
    sportEvents: integrationSportEventServices(prisma).sportEvents,
    runLedger,
    weekPolls,
    jobs: backgroundJobs.queue,
    syncNowJobs: backgroundJobs.queue.as(JobStartedAs.OWN_REQUEST),
    now,
  });
}

const runSync = (sync: LeagueEventsSync, sportLeagueId: string) =>
  endJobAnswer(() => inPartsWithItems(sync.parts({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, { jobId: randomUUID(), attempt: 1, renewLease: async () => true, trigger: JobTrigger.SCHEDULE }), integrationJobUnitOfWork(getAppPrisma())));

/**
 * A football league whose regular season makes an event per week (#2182), with a WEEK slot for each
 * of `places`, numbered by its regular-season place, so its events store no name (#2314).
 */
async function weekLeague(places: readonly ProviderPlace[] = [reg(1), reg(2)]) {
  const made = await footballLeague(places.map((place) => ({ place, weekNumber: weekNumberOf(place) })));
  await getPrisma().sportLeagueCompetition.updateMany({ where: { phase: { sportLeagueId: made.league.id } }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
  return made;
}

/** A regular-season place's week number, as a week slot's definition carries it. */
function weekNumberOf(place: ProviderPlace): number {
  if (place.matchType !== SlotProviderMatchType.SEASON_PLACE || place.place === null) throw new Error('A week slot is placed by its regular-season week.');
  return place.place;
}

/** Each of the league's events' shown names as the API reads them (#2314), in start order. */
async function shownNames(sportLeagueId: string) {
  const ids = await getPrisma().sportEvent.findMany({ where: { sportLeagueId }, select: { id: true }, orderBy: { startDate: 'asc' } });
  const events = integrationOwners().events.sportEvents;
  return Promise.all(ids.map(async ({ id }) => {
    const { name, weekName } = expectDefined((await events.findContestEvents([id])).at(0));
    return { name, weekName };
  }));
}

/** The provider ids the league's events are linked by, sorted. */
async function linkedIds(sportLeagueId: string) {
  const links = await getPrisma().sportEventProviderMapping.findMany({ where: { sportEvent: { sportLeagueId } }, select: { externalId: true } });
  return links.map((link) => link.externalId).sort((a, b) => a.localeCompare(b));
}

/** Each of the league's events, in start order, with its stored name and the Season slots it plays. */
async function eventsWithSlots(sportLeagueId: string) {
  const events = await getPrisma().sportEvent.findMany({
    where: { sportLeagueId },
    select: { name: true, startDate: true, endDate: true, slots: { select: { sportLeagueSeasonCompetitionSlotId: true }, orderBy: { createdAt: 'asc' } } },
    orderBy: { startDate: 'asc' },
  });
  return events.map((event) => ({ name: event.name, startDate: event.startDate, endDate: event.endDate, slotIds: event.slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId).sort() }));
}

/** The NFL's provider league with its provider, as a feed scope's read joins the rows (#3383): each switched on, the provider with its connection. */
const NFL_WITH_ITS_PROVIDER = {
  league: expect.objectContaining({ code: 'nfl', sport: Sport.FOOTBALL, isEnabled: true }),
  provider: expect.objectContaining({ code: ProviderCode.BALLDONTLIE, isEnabled: true, connection: expect.objectContaining({ baseUrl: expect.any(String), requestsPerMinute: expect.any(Number) }) }),
};

describe('The events sync matches games to Season slots by provider code (#2005)', () => {
  it('puts a week\'s games on the slot its PROVIDER_CODE mapping names, linking the event to that slot and giving the slot its games\' dates', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: reg(5) }]);
    const week = slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), '2027-10-07T00:15:00Z', '2027-10-12T00:15:00Z')]);

    await runSync(buildSync({ events: [week] }), league.id);

    expect(await eventsWithSlots(league.id)).toEqual([{ name: 'NFL Week 5', startDate: new Date('2027-10-07T00:15:00Z'), endDate: new Date('2027-10-12T00:15:00Z'), slotIds: [slotIdOf(reg(5))] }]);
    const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotIdOf(reg(5)) } });
    expect([slot.startsAt, slot.endsAt]).toEqual([new Date('2027-10-07T00:15:00Z'), new Date('2027-10-12T00:15:00Z')]);
  });

  describe('a slate with a game that could not be read (#4602)', () => {
    const weeks = (weekFiveStart: string) => [
      slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), weekFiveStart, '2027-10-12T00:15:00Z')]),
      slateEvent('nfl-2027-week-6', 'NFL Week 6', [play(reg(6), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z')]),
    ];
    const startOf = async (id: string | undefined) => (await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id }, select: { startsAt: true } })).startsAt;
    const unreadAt = (place: ProviderPlace | null) => [{ failedRow: unreadGameOf('900').failedRow, place }];

    it('dates and makes the event of each week but the unread game\'s own, keeps that week\'s dates as they were, and takes them from the next slate read whole', async () => {
      const { league, slotIdOf } = await weekLeague([reg(5), reg(6)]);
      const slate: Parameters<typeof buildSync>[0] = { events: [weeks('2027-10-07T00:15:00Z')[0]] };
      const sync = buildSync(slate);
      await runSync(sync, league.id);

      // The week's first game is the one that could not be read, so the rest of them start later.
      Object.assign(slate, { events: weeks('2027-10-10T17:00:00Z'), unreadGames: unreadAt(reg(5)) });
      await runSync(sync, league.id);

      expect([await startOf(slotIdOf(reg(5))), await startOf(slotIdOf(reg(6)))]).toEqual([new Date('2027-10-07T00:15:00Z'), new Date('2027-10-14T00:15:00Z')]);
      expect((await eventsWithSlots(league.id)).map(({ slotIds, startDate }) => [slotIds, startDate])).toEqual([[[slotIdOf(reg(5))], new Date('2027-10-07T00:15:00Z')], [[slotIdOf(reg(6))], new Date('2027-10-14T00:15:00Z')]]);

      Object.assign(slate, { unreadGames: [] });
      await runSync(sync, league.id);
      expect(await startOf(slotIdOf(reg(5)))).toEqual(new Date('2027-10-10T17:00:00Z'));
    });

    it('makes no event and dates no slot while the unread game names no place, ending the run completed with item errors and raising it, then makes them once the slate reads whole', async () => {
      const { league, slotIdOf } = await weekLeague([reg(5), reg(6)]);
      const slate: Parameters<typeof buildSync>[0] = { events: weeks('2027-10-07T00:15:00Z'), unreadGames: unreadAt(null) };
      const sync = buildSync(slate);
      await runSync(sync, league.id);

      expect(await eventsWithSlots(league.id)).toEqual([]);
      expect([await startOf(slotIdOf(reg(5))), await startOf(slotIdOf(reg(6)))]).toEqual([null, null]);
      await expect(getPrisma().providerSyncRun.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { status: true, errorCount: true } })).resolves.toEqual({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 1 });
      await expect(getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { kind: true } })).resolves.toEqual([{ kind: ProviderSyncFindingKind.SYNC_ROWS_FAILED }]);

      Object.assign(slate, { unreadGames: [] });
      await runSync(sync, league.id);
      expect((await eventsWithSlots(league.id)).map(({ slotIds }) => slotIds)).toEqual([[slotIdOf(reg(5))], [slotIdOf(reg(6))]]);
    });
  });

  it('gives a synced week\'s feed scope as its provider league\'s code, its Season\'s provider id and its slot\'s code, for its feed jobs to ask by (#2182)', async () => {
    const { league, slotIdOf } = await weekLeague([reg(5), reg(6)]);
    await runSync(buildSync({ events: [slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), '2027-10-07T00:15:00Z', '2027-10-12T00:15:00Z')])] }), league.id);
    const { sportEventId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: slotIdOf(reg(5)) }, select: { sportEventId: true } });
    const events = integrationOwners().events.sportEvents;

    await expect(events.findFeedScope(sportEventId, ProviderCode.BALLDONTLIE, ProviderSyncKind.EVENTS)).resolves.toEqual({ providerLeague: NFL_WITH_ITS_PROVIDER, providerSeasonId: '2027', slotPlaces: [{ seasonSlotId: slotIdOf(reg(5)), place: reg(5) }], seasonTypes: [ProviderSeasonType.REGULAR_SEASON], eventGrouping: EventGrouping.EVENT_PER_SLOT, dateWindow: null, weeks: [], windows: [], gameExternalIds: [] });
    await expect(events.findFeedScope(randomUUID(), ProviderCode.BALLDONTLIE, ProviderSyncKind.EVENTS)).resolves.toBeNull();
  });

  describe('Slot dates: a slot whose event placed a Game is dated from its Games alone (#2689)', () => {
    /** The week's event, with one placed match whose Game 1 kicks off at `kickoff`, its lock not worked out yet. */
    async function weekWithGame(kickoff: string) {
      const { league, seasonId, slotIdOf } = await footballLeague([{ place: reg(5) }]);
      await runSync(buildSync({ events: [weekAt('2027-10-07T00:15:00Z')] }), league.id);
      const slotId = expectDefined(slotIdOf(reg(5)));
      const eventSlot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: slotId }, select: { id: true, sportEventId: true } });
      const round = await getPrisma().sportEventRound.findFirstOrThrow({ where: { sportEventSlotId: eventSlot.id }, select: { id: true } });
      const match = await createMatchRow(getPrisma(), { sportEventId: eventSlot.sportEventId, sportEventRoundId: round.id, sportEventSlotId: eventSlot.id, matchNumber: 1, teams: [null, null], isNeutralSite: false, scheduledDate: new Date(kickoff) });
      return { league, seasonId, slotId, sportEventId: eventSlot.sportEventId, eventSlotId: eventSlot.id, match };
    }
    const weekAt = (start: string) => slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), start, '2027-10-12T00:15:00Z')]);
    const datesOf = async (slotId: string) => {
      const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotId }, select: { startsAt: true, endsAt: true } });
      return [slot.startsAt, slot.endsAt];
    };
    const jobsOf = async (sportEventId: string) => (await getPrisma().backgroundJob.findMany({
      where: { sportEventId, type: { in: ['RECHECK_REMINDERS', 'REFRESH_EVENT_DERIVATIONS'] } },
      select: { type: true },
    })).map((job) => job.type).sort();
    /** The dates step alone, in a job's unit of work. */
    const slotDates = () => {
      const prisma = getAppPrisma();
      // Its moved dates queue the event pages' clear (#3884).
      return calledVia(integrationSeasonSlotDates(prisma, testDomainEvents({ queue: integrationBackgroundJobs(prisma).queue })), viaJobUnit);
    };

    /** The derivation a write of the event's games runs in its own unit (#3117). */
    const gamesChanged = (sportEventId: string) => integrationEventDerivations().afterWrite([sportEventId], [EventWrite.GAMES_CHANGED]);

    it('[late-data] moves the dated slot, and so its cutoff, to its Games\' kickoff when a game sync moves a kickoff later, with its lock in the same derivation (which rechecks reminders when a lock moves) and no derivations job, and moves nothing run again', async () => {
      const { slotId, sportEventId, match } = await weekWithGame('2027-10-07T00:15:00Z');
      await getPrisma().sportEventRoundMatch.update({ where: { id: match.id }, data: { scheduledDate: new Date('2027-10-07T03:30:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });

      await expect(slotDates().refreshFromGames([sportEventId])).resolves.toEqual({ changedCount: 1 });
      await expect(expectSecondRunWritesNothing(() => slotDates().refreshFromGames([sportEventId]))).resolves.toEqual({ changedCount: 0 });
      expect(await datesOf(slotId)).toEqual([new Date('2027-10-07T03:30:00Z'), new Date('2027-10-07T03:30:00Z')]);
      // The dating queues no job for the locks or the tiebreaker: the derivation it runs in works both out.
      expect(await jobsOf(sportEventId)).not.toEqual(expect.arrayContaining(['REFRESH_EVENT_DERIVATIONS']));

      await expect(gamesChanged(sportEventId)).resolves.toMatchObject({ dates: 0, locks: 2 });
      await expect(expectSecondRunWritesNothing(() => gamesChanged(sportEventId))).resolves.toMatchObject({ changedCount: 0 });
      expect(await jobsOf(sportEventId)).toEqual(['RECHECK_REMINDERS']);
    });

    it('[run-twice] dates the slot and works out the event\'s locks in one derivation when a Game\'s kickoff moves earlier, and a second run moves nothing and queues nothing', async () => {
      const { slotId, sportEventId, match } = await weekWithGame('2027-10-07T00:15:00Z');
      await getPrisma().sportEventRoundMatch.update({ where: { id: match.id }, data: { scheduledDate: new Date('2027-10-06T20:00:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });

      await expect(gamesChanged(sportEventId)).resolves.toMatchObject({ dates: 1, locks: 2 });
      await expect(expectSecondRunWritesNothing(() => gamesChanged(sportEventId))).resolves.toMatchObject({ changedCount: 0 });

      expect(await datesOf(slotId)).toEqual([new Date('2027-10-06T20:00:00Z'), new Date('2027-10-06T20:00:00Z')]);
      expect(await jobsOf(sportEventId)).toEqual(['RECHECK_REMINDERS']);
    });

    it('dates each of several events\' slots from its own Games in one pass, reading their kickoffs in the same statements as one event\'s, each event answering only its own slots', async () => {
      const one = await weekWithGame('2027-10-07T00:15:00Z');
      const two = await weekWithGame('2027-10-07T00:15:00Z');
      await getPrisma().sportEventRoundMatch.update({ where: { id: one.match.id }, data: { scheduledDate: new Date('2027-10-07T03:30:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });
      await getPrisma().sportEventRoundMatch.update({ where: { id: two.match.id }, data: { scheduledDate: new Date('2027-10-06T20:00:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });
      const { slotPlays } = integrationAdapters(getAppPrisma());

      const single = await recordStatements(() => slotPlays.findSlotKickoffs([one.sportEventId]));
      const both = await recordStatements(() => slotPlays.findSlotKickoffs([one.sportEventId, two.sportEventId]));

      expect(single.result.map((slot) => [slot.sportEventId, slot.seasonSlotId])).toEqual([[one.sportEventId, one.slotId]]);
      expect(both.result.map((slot) => [slot.sportEventId, slot.seasonSlotId])).toEqual(expect.arrayContaining([[one.sportEventId, one.slotId], [two.sportEventId, two.slotId]]));
      expect(both.result).toHaveLength(2);
      expect(statementCounts(both.statements)).toEqual(statementCounts(single.statements));
      await expect(slotPlays.findSlotKickoffs([])).resolves.toEqual([]);
      await expect(slotDates().refreshFromGames([one.sportEventId, two.sportEventId])).resolves.toEqual({ changedCount: 2 });
      expect(await datesOf(one.slotId)).toEqual([new Date('2027-10-07T03:30:00Z'), new Date('2027-10-07T03:30:00Z')]);
      expect(await datesOf(two.slotId)).toEqual([new Date('2027-10-06T20:00:00Z'), new Date('2027-10-06T20:00:00Z')]);
    });

    it('leaves the slot to its Games when an events sync\'s plays date it otherwise: the sync moves nothing and queues nothing, so the two never flap', async () => {
      const { league, slotId, sportEventId } = await weekWithGame('2027-10-07T00:15:00Z');
      await slotDates().refreshFromGames([sportEventId]);
      const dated = await datesOf(slotId);
      const before = await jobsOf(sportEventId);

      await runSync(buildSync({ events: [weekAt('2027-10-09T00:15:00Z')] }), league.id);
      await slotDates().refreshFromGames([sportEventId]);

      expect(await datesOf(slotId)).toEqual(dated);
      expect(await jobsOf(sportEventId)).toEqual(before);
    });

    it.each([
      ['Game 1 dated by its match', { matchKickoff: '2027-10-07T00:15:00Z', gameOneOwn: null, gameTwo: null, moved: false }, true],
      ['Game 1 whose match has no kickoff, though the Game row has one', { matchKickoff: null, gameOneOwn: '2027-10-07T00:15:00Z', gameTwo: null, moved: false }, false],
      ['a later series Game with its own kickoff beside an undated Game 1', { matchKickoff: null, gameOneOwn: null, gameTwo: '2027-10-09T00:15:00Z', moved: false }, true],
      ['a dated Game 1 moved to another Game', { matchKickoff: '2027-10-07T00:15:00Z', gameOneOwn: null, gameTwo: null, moved: true }, false],
    ] as const)('agrees between the events sync and the slot dates job on whether a slot is dated by its Games: %s', async (_case, games, dated) => {
      const week = await weekWithGame('2027-10-07T00:15:00Z');
      const prisma = getPrisma();
      const gameOne = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: week.match.id, gameNumber: 1 }, select: { id: true } });
      await prisma.sportEventRoundMatch.update({ where: { id: week.match.id }, data: { scheduledDate: games.matchKickoff === null ? null : new Date(games.matchKickoff), scheduledDatePrecision: timedPrecisionOf(games.matchKickoff === null ? null : new Date(games.matchKickoff)) } });
      await prisma.sportEventRoundMatchGame.update({ where: { id: gameOne.id }, data: { scheduledDate: games.gameOneOwn === null ? null : new Date(games.gameOneOwn), scheduledDatePrecision: timedPrecisionOf(games.gameOneOwn === null ? null : new Date(games.gameOneOwn)) } });
      if (games.gameTwo !== null) {
        await prisma.sportEventRoundMatchGame.create({ data: { sportEventId: week.sportEventId, sportEventRoundMatchId: week.match.id, sportEventSlotId: week.eventSlotId, gameNumber: 2, scheduledDate: new Date(games.gameTwo), scheduledDatePrecision: StartPrecision.DATE_TIME, isNeutralSite: false } });
      }
      if (games.moved) {
        const elsewhere = await prisma.sportEventRoundMatchGame.create({ data: { sportEventId: week.sportEventId, sportEventRoundMatchId: week.match.id, sportEventSlotId: week.eventSlotId, gameNumber: 3, scheduledDate: null, scheduledDatePrecision: null, isNeutralSite: false } });
        await prisma.sportEventRoundMatchGame.update({ where: { id: gameOne.id }, data: { movedToGameId: elsewhere.id } });
      }
      const { id: mappingId } = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: week.league.id }, select: { id: true } });

      const syncSlot = expectDefined((await integrationAdapters().syncSlots.findSyncSlots(week.seasonId, mappingId)).find((slot) => slot.seasonSlotId === week.slotId));
      const jobSlot = expectDefined((await integrationAdapters().slotPlays.findSlotKickoffs([week.sportEventId])).find((slot) => slot.seasonSlotId === week.slotId));

      expect(syncSlot.datedByGames).toBe(dated);
      expect(slotDatesFromKickoffs(jobSlot.kickoffs) !== null).toBe(dated);
    });

    it('keeps a COMPLETED slot\'s dates and a hand-made test slot\'s, whatever their Games\' kickoffs', async () => {
      const completed = await weekWithGame('2027-10-07T00:15:00Z');
      await setSlotStatusByHand(getPrisma(), [completed.slotId], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
      await getPrisma().sportEventRoundMatch.update({ where: { id: completed.match.id }, data: { scheduledDate: new Date('2027-10-08T00:15:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });
      const test = await weekWithGame('2027-10-07T00:15:00Z');
      await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: test.slotId }, data: { isTestData: true, label: 'Test week' } });
      await getPrisma().sportEventRoundMatch.update({ where: { id: test.match.id }, data: { scheduledDate: new Date('2027-10-08T00:15:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });

      await expect(slotDates().refreshFromGames([completed.sportEventId])).resolves.toEqual({ changedCount: 0 });
      await expect(slotDates().refreshFromGames([test.sportEventId])).resolves.toEqual({ changedCount: 0 });
      expect(await datesOf(completed.slotId)).toEqual([new Date('2027-10-07T00:15:00Z'), new Date('2027-10-12T00:15:00Z')]);
    });

    it('[late-data] dates a test slot loaded as documents from its Games\' fed kickoffs, in the same derivation as any fed slot, and its lock with it (#3706)', async () => {
      const prisma = getPrisma();
      // The PoolMaster provider names our keys, as the test data provider does; it is always seeded.
      const ourKeys = await prisma.provider.findUniqueOrThrow({ where: { code: ProviderCode.POOLMASTER }, select: { id: true } });
      const code = `td-${randomUUID().slice(0, 12)}`;
      const providerLeague = await prisma.providerLeague.create({
        data: {
          provider: { connect: { id: ourKeys.id } }, code, name: `Test data ${code}`, sport: { connect: { sport: Sport.FOOTBALL } },
          webhookEventSet: 'NONE', playoffSeeds: 'NOT_SENT', quietAfterMinutes: 240, typicalGameMinutes: 200, statCorrectionHours: 120,
        },
        select: { id: true },
      });
      try {
        const loaded = await weekWithGame('2027-10-07T00:15:00Z');
        await prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: loaded.slotId }, data: { isTestData: true, label: `Test ${code}` } });
        // Every sync of the league reads that provider, and the event's Game holds the id its load wrote, as the loader leaves a league with no feed.
        const mapping = await prisma.sportLeagueProviderMapping.create({ data: { sportLeagueId: loaded.league.id, providerLeagueId: providerLeague.id }, select: { id: true } });
        await selectSyncProvider(prisma, loaded.league.id, mapping.id);
        const game = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: loaded.match.id, gameNumber: 1 }, select: { id: true } });
        await prisma.sportEventRoundMatchGameProviderMapping.create({ data: { sportEventRoundMatchGameId: game.id, sportLeagueId: loaded.league.id, sportLeagueProviderMappingId: mapping.id, externalId: game.id } });
        // The fed first game moves a day earlier.
        await prisma.sportEventRoundMatch.update({ where: { id: loaded.match.id }, data: { scheduledDate: new Date('2027-10-06T00:15:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });

        await expect(gamesChanged(loaded.sportEventId)).resolves.toMatchObject({ dates: 1 });

        expect(await datesOf(loaded.slotId)).toEqual([new Date('2027-10-06T00:15:00Z'), new Date('2027-10-06T00:15:00Z')]);
        expect(await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: loaded.slotId }, select: { locksAt: true, lockSource: true } })).toEqual({ locksAt: new Date('2027-10-06T00:10:00Z'), lockSource: LockSource.START_TIME });
      } finally {
        await prisma.sportLeagueSyncProvider.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
        await prisma.sportEventRoundMatchGameProviderMapping.deleteMany({ where: { sportLeagueProviderMapping: { providerLeagueId: providerLeague.id } } });
        await prisma.sportLeagueProviderMapping.deleteMany({ where: { providerLeagueId: providerLeague.id } });
        await prisma.providerLeague.delete({ where: { id: providerLeague.id } });
      }
    });
  });

  describe('Event locks: each slot and Game locks five minutes before its start, and a passed lock never moves (#3077)', () => {
    /**
     * The week's event, its slot locked by its start in the sync that created it (#3117), with one
     * placed match whose Game 1 kicks off at `kickoff`, written by hand and not locked yet.
     */
    async function weekWithGame(kickoff: string) {
      const { league, slotIdOf } = await footballLeague([{ place: reg(5) }]);
      await runSync(buildSync({ events: [slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), '2027-10-07T00:15:00Z', '2027-10-12T00:15:00Z')])] }), league.id);
      const slotId = expectDefined(slotIdOf(reg(5)));
      const eventSlot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: slotId }, select: { id: true, sportEventId: true } });
      const round = await getPrisma().sportEventRound.findFirstOrThrow({ where: { sportEventSlotId: eventSlot.id }, select: { id: true } });
      const match = await createMatchRow(getPrisma(), { sportEventId: eventSlot.sportEventId, sportEventRoundId: round.id, sportEventSlotId: eventSlot.id, matchNumber: 1, teams: [null, null], isNeutralSite: false, scheduledDate: new Date(kickoff), locks: 'queued' });
      const game = await getPrisma().sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id, gameNumber: 1 }, select: { id: true } });
      return { slotId, sportEventId: eventSlot.sportEventId, match, gameId: game.id };
    }
    // The lock step alone, in a job's unit of work.
    const lockTimes = (now: Date) => calledVia(new LockTimeService({ years: integrationAdapters().championshipYears, seasons: integrationAdapters().sportLeagueSeasons, eventLocks: integrationAdapters().eventLocks, slotPlayWriter: integrationAdapters().slotPlayWriter, sportEvents: integrationAdapters(getAppPrisma()).sportEvents, schedule: integrationAdapters(getAppPrisma()).sportEvents, eventRows: integrationAdapters(getAppPrisma()).sportEvents, domainEvents: testDomainEvents(), toldOfLockMove: { lockMovedReach: unexercised('SportEventChangedNotice.lockMovedReach') }, now: () => now }), viaJobUnit);
    const locksOf = async (slotId: string, gameId: string) => {
      const [slot, game] = await Promise.all([
        getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotId }, select: { locksAt: true, lockSource: true } }),
        getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id: gameId }, select: { locksAt: true, lockSource: true } }),
      ]);
      return { slot, game };
    };
    const BEFORE = new Date('2027-10-01T00:00:00Z');

    it('[run-twice] locks the Game five minutes before the kickoff, its slot already locked there by the sync that created it, and a second run writes nothing', async () => {
      const { slotId, sportEventId, gameId } = await weekWithGame('2027-10-07T00:15:00Z');
      const lock = { locksAt: new Date('2027-10-07T00:10:00Z'), lockSource: LockSource.START_TIME };
      expect((await locksOf(slotId, gameId)).slot).toEqual(lock);

      await expect(lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], [])).resolves.toEqual({ changedCount: 1 });
      await expect(expectSecondRunWritesNothing(() => lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], []))).resolves.toEqual({ changedCount: 0 });

      expect(await locksOf(slotId, gameId)).toEqual({ slot: lock, game: lock });
    });

    it('[late-data] follows a kickoff the feed moves later before the lock, and keeps the lock once it has passed when the game is then postponed to another day', async () => {
      const { slotId, sportEventId, match, gameId } = await weekWithGame('2027-10-07T00:15:00Z');
      await lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], []);
      await getPrisma().sportEventRoundMatch.update({ where: { id: match.id }, data: { scheduledDate: new Date('2027-10-07T03:30:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });
      await lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], []);
      const moved = { locksAt: new Date('2027-10-07T03:25:00Z'), lockSource: LockSource.START_TIME };
      expect(await locksOf(slotId, gameId)).toEqual({ slot: moved, game: moved });

      await getPrisma().sportEventRoundMatch.update({ where: { id: match.id }, data: { scheduledDate: new Date('2027-10-09T00:15:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });
      await expect(lockTimes(new Date('2027-10-07T03:26:00Z')).refreshHeldEventLocks([sportEventId], [])).resolves.toEqual({ changedCount: 0 });

      expect(await locksOf(slotId, gameId)).toEqual({ slot: moved, game: moved });
    });

    it('[leaves-others] PrismaSportLeagueSeasonRepository.writeSlotLocks and PrismaSlotPlayWriter.writeGameLocks write only locks still ahead, leaving a lock that has passed and another event\'s locks as they were', async () => {
      const passed = await weekWithGame('2027-10-07T00:15:00Z');
      const other = await weekWithGame('2027-10-14T00:15:00Z');
      await lockTimes(BEFORE).refreshHeldEventLocks([passed.sportEventId], []);
      await lockTimes(BEFORE).refreshHeldEventLocks([other.sportEventId], []);
      const otherBefore = await locksOf(other.slotId, other.gameId);
      const later = { locksAt: new Date('2027-10-20T00:10:00Z'), lockSource: LockSource.START_TIME };

      // The lock step writes them, in its writer's unit of work (#3697).
      const now = new Date('2027-10-07T00:12:00Z');
      await asJobUnit(async () => {
        const { sportLeagueSeasons, slotPlayWriter } = integrationAdapters(getAppPrisma());
        await sportLeagueSeasons.writeSlotLocks({ slots: [{ seasonSlotId: passed.slotId, ...later }], now, jobs: [] });
        await slotPlayWriter.writeGameLocks({ games: [{ gameId: passed.gameId, ...later }], now });
      });

      const kept = { locksAt: new Date('2027-10-07T00:10:00Z'), lockSource: LockSource.START_TIME };
      expect(await locksOf(passed.slotId, passed.gameId)).toEqual({ slot: kept, game: kept });
      expect(await locksOf(other.slotId, other.gameId)).toEqual(otherBefore);
    });

    it('EventLocksReader.findEventLocks reads the events\' sport league time zones and lock profiles, and each one\'s slots and Games with their kickoff and locks, in the same number of reads for one event as for two, each event answering only its own', async () => {
      const { slotId, sportEventId, gameId } = await weekWithGame('2027-10-07T00:15:00Z');
      const other = await weekWithGame('2027-10-14T00:15:00Z');
      const { eventLocks } = integrationAdapters(getAppPrisma());

      const { result, statements } = await recordStatements(() => eventLocks.findEventLocks([sportEventId]));

      expect(result).toEqual([{
        sportEventId,
        timeZone: 'UTC',
        profile: result[0]?.profile,
        slots: [expect.objectContaining({ seasonSlotId: slotId, lock: { locksAt: new Date('2027-10-07T00:10:00Z'), lockSource: LockSource.START_TIME }, games: [{ gameId, status: MatchStatus.SCHEDULED, moved: false, kickoff: { at: new Date('2027-10-07T00:15:00Z'), precision: StartPrecision.DATE_TIME }, lock: null }] })],
      }]);
      expect(result[0]?.profile).toMatchObject({ leadMinutes: 5, fallbackDaysBefore: 0, fallbackMinuteOfDay: 720 });
      expect(statements.length).toBe(5);
      const both = await recordStatements(() => eventLocks.findEventLocks([sportEventId, other.sportEventId]));
      expect(both.result.map((event) => ({ sportEventId: event.sportEventId, slots: event.slots.map((slot) => slot.seasonSlotId) }))).toEqual(expect.arrayContaining([
        { sportEventId, slots: [slotId] },
        { sportEventId: other.sportEventId, slots: [other.slotId] },
      ]));
      expect(both.result).toHaveLength(2);
      expect(both.statements.length).toBe(statements.length);
      await expect(eventLocks.findEventLocks([randomUUID()])).resolves.toEqual([]);
    });

    it('EventLocksReader.findSlotLocks answers one slot\'s lock facts as the event\'s read does, without the event\'s other slots, and null for a slot the event does not play', async () => {
      const { slotId, sportEventId, gameId } = await weekWithGame('2027-10-07T00:15:00Z');
      const other = await weekWithGame('2027-10-14T00:15:00Z');
      const event = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { id: true, sportLeagueSeasonId: true } });
      await linkUndatedSyncedSlot(getPrisma(), event);
      const { eventLocks } = integrationAdapters(getAppPrisma());

      const found = await eventLocks.findSlotLocks({ sportEventId, seasonSlotId: slotId });

      const [whole] = await eventLocks.findEventLocks([sportEventId]);
      expect(whole.slots).toHaveLength(2);
      expect(found).toEqual({ ...whole, slots: whole.slots.filter((slot) => slot.seasonSlotId === slotId) });
      expect(found?.slots[0]?.games).toHaveLength(1);
      await expect(eventLocks.findSlotLocks({ sportEventId, seasonSlotId: other.slotId })).resolves.toBeNull();
      // Named by a Game played in it, the same slot; none for a Game of another event (#4124).
      await expect(eventLocks.findGameSlotLocks(sportEventId, gameId)).resolves.toEqual(found);
      await expect(eventLocks.findGameSlotLocks(sportEventId, other.gameId)).resolves.toBeNull();
    });

    it('PrismaSlotPlayReader.findLockGames, findLockGamesOfSlot and findLockGamesOfGame answer the slots an event plays with their Games, and PrismaSportLeagueSeasonRepository.findSlotLockFacts each slot\'s own start, window and lock with its league\'s time zone and lock profile', async () => {
      const { slotId, sportEventId, gameId } = await weekWithGame('2027-10-07T00:15:00Z');
      const other = await weekWithGame('2027-10-14T00:15:00Z');
      const { slotPlays, sportLeagueSeasons } = integrationAdapters(getAppPrisma());
      const { sportLeague: { timeZone, platformLockProfileId } } = await getPrisma().sportEvent.findUniqueOrThrow({ where: { id: sportEventId }, select: { sportLeague: { select: { timeZone: true, platformLockProfileId: true } } } });
      const { status, startsAt, startsAtPrecision, windowStartsAt } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotId } });

      const played = await slotPlays.findLockGames([sportEventId]);

      expect(played).toEqual([{ sportEventId, seasonSlotId: slotId, games: [{ gameId, status: MatchStatus.SCHEDULED, moved: false, kickoff: { at: new Date('2027-10-07T00:15:00Z'), precision: StartPrecision.DATE_TIME }, lock: null }] }]);
      await expect(slotPlays.findLockGames([])).resolves.toEqual([]);
      await expect(slotPlays.findLockGamesOfSlot({ sportEventId, seasonSlotId: slotId })).resolves.toEqual(played[0]);
      await expect(slotPlays.findLockGamesOfSlot({ sportEventId, seasonSlotId: other.slotId })).resolves.toBeNull();
      await expect(slotPlays.findLockGamesOfGame(sportEventId, gameId)).resolves.toEqual(played[0]);
      await expect(slotPlays.findLockGamesOfGame(sportEventId, other.gameId)).resolves.toBeNull();
      await expect(sportLeagueSeasons.findSlotLockFacts([slotId, randomUUID()])).resolves.toEqual(new Map([
        [slotId, { seasonSlotId: slotId, status, startsAt, startsAtPrecision, windowStartsAt, lock: { locksAt: new Date('2027-10-07T00:10:00Z'), lockSource: LockSource.START_TIME }, sportLeague: { timeZone, platformLockProfileId } }],
      ]));
      await expect(sportLeagueSeasons.findSlotLockFacts([])).resolves.toEqual(new Map());
    });

    it('PrismaSportLeagueSeasonRepository.findSlotDates answers the dates and status each slot asked for holds, by its id, leaving out an id no slot has, and none for none', async () => {
      const { slotId } = await weekWithGame('2027-10-07T00:15:00Z');
      const { startsAt, startsAtPrecision, endsAt, endsAtPrecision, status } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotId } });
      const { sportLeagueSeasons } = integrationAdapters(getAppPrisma());

      await expect(sportLeagueSeasons.findSlotDates([slotId, randomUUID()])).resolves.toEqual(new Map([[slotId, { startsAt, startsAtPrecision, endsAt, endsAtPrecision, status }]]));
      await expect(sportLeagueSeasons.findSlotDates([])).resolves.toEqual(new Map());
    });

    it('[late-data] locks a series slot at its earliest Game still to be played: each Game follows its own kickoff, and a Game cancelled before its lock hands the slot to the next one', async () => {
      const { slotId, sportEventId, match, gameId } = await weekWithGame('2027-10-07T00:15:00Z');
      const eventSlot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: slotId }, select: { id: true } });
      const game2 = await getPrisma().sportEventRoundMatchGame.create({
        data: { sportEventId, sportEventRoundMatchId: match.id, sportEventSlotId: eventSlot.id, gameNumber: 2, scheduledDate: new Date('2027-10-09T00:15:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME },
        select: { id: true },
      });
      const gameLock = (id: string) => getPrisma().sportEventRoundMatchGame.findUniqueOrThrow({ where: { id }, select: { locksAt: true, lockSource: true } });

      await lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], []);
      const game1Lock = { locksAt: new Date('2027-10-07T00:10:00Z'), lockSource: LockSource.START_TIME };
      expect(await locksOf(slotId, gameId)).toEqual({ slot: game1Lock, game: game1Lock });
      expect(await gameLock(game2.id)).toEqual({ locksAt: new Date('2027-10-09T00:10:00Z'), lockSource: LockSource.START_TIME });

      await getPrisma().sportEventRoundMatchGame.update({ where: { id: gameId }, data: { status: MatchStatus.CANCELLED } });
      await getPrisma().sportEventRoundMatchGame.update({ where: { id: game2.id }, data: { scheduledDate: new Date('2027-10-08T00:15:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });
      await lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], []);

      const game2Lock = { locksAt: new Date('2027-10-08T00:10:00Z'), lockSource: LockSource.START_TIME };
      expect(await locksOf(slotId, gameId)).toEqual({ slot: game2Lock, game: game1Lock });
      expect(await gameLock(game2.id)).toEqual(game2Lock);
    });

    it('locks a slot with no start yet by its sports league\'s profile in the league\'s own time zone (an early-start league\'s Thursday window locks at midnight Eastern going into it), then by the start once the feed sends one', async () => {
      const prisma = getPrisma();
      const { league, seasonId } = await footballLeague([]);
      const earlyStart = await prisma.platformLockProfile.findUniqueOrThrow({ where: { code: 'EARLY_START' }, select: { id: true } });
      await prisma.sportLeague.update({ where: { id: league.id }, data: { timeZone: 'America/New_York', platformLockProfileId: earlyStart.id } });
      // An event whose later slot is a whole-field slot the feed has dated only by its window, with no
      // start yet, and its game with no kickoff.
      const dated = await testSlotIdIn(prisma, league.id, seasonId, new Date('2027-10-01T00:15:00Z'), new Date('2027-10-01T03:15:00Z'), false);
      const slotId = await undatedSyncedSlotIdIn(prisma, league.id, seasonId);
      await asWriteRoute(() => integrationAdapters(getAppPrisma()).sportLeagueSeasons.setSlotWindow(slotId, { startsAt: new Date('2027-10-07T11:00:00Z'), endsAt: new Date('2027-10-11T00:00:00Z'), status: SlotWindowStatus.CONFIRMED }, []));
      const { id: sportEventId } = await createEventOnSlots(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, name: `Window Week ${randomUUID().slice(0, 8)}`, seasonSlotIds: [dated, slotId], rounds: 2 });
      const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId, eventSlot: { sportLeagueSeasonCompetitionSlotId: slotId } } });
      const match = await createMatchRow(prisma, { sportEventId, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, teams: [null, null], isNeutralSite: false });
      const { id: gameId } = await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventRoundMatchId: match.id }, select: { id: true } });

      await lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], []);
      expect(await locksOf(slotId, gameId)).toEqual({
        slot: { locksAt: new Date('2027-10-07T04:00:00Z'), lockSource: LockSource.WINDOW },
        game: { locksAt: null, lockSource: null },
      });

      await getPrisma().sportEventRoundMatch.update({ where: { id: match.id }, data: { scheduledDate: new Date('2027-10-07T11:45:00Z'), scheduledDatePrecision: StartPrecision.DATE_TIME } });
      await lockTimes(BEFORE).refreshHeldEventLocks([sportEventId], []);
      const timed = { locksAt: new Date('2027-10-07T11:40:00Z'), lockSource: LockSource.START_TIME };
      expect(await locksOf(slotId, gameId)).toEqual({ slot: timed, game: timed });
    });

    it('the reference data gives every sports league a lock profile, early-start for golf, cycling and running, and the database refuses a lock time without its source', async () => {
      const [{ finished_at: migratedAt }] = await getPrisma().$queryRawUnsafe<Array<{ finished_at: Date }>>(`SELECT "finished_at" FROM "_prisma_migrations" WHERE "migration_name" = '20271222000100_baseline_reference_data'`);
      // The leagues the reference data holds: later ones are each test's own, given a profile by the test.
      const leagues = await getPrisma().sportLeague.findMany({ where: { createdAt: { lte: migratedAt } }, select: { sport: { select: { sport: true } }, platformLockProfile: { select: { code: true } } } });
      expect(leagues.length).toBeGreaterThan(0);
      for (const league of leagues) {
        const early = ([Sport.GOLF, Sport.CYCLING, Sport.RUNNING] as Sport[]).includes(league.sport.sport);
        expect({ sport: league.sport.sport, code: league.platformLockProfile.code }).toEqual({ sport: league.sport.sport, code: early ? 'EARLY_START' : 'STANDARD' });
      }
      const { slotId } = await weekWithGame('2027-10-07T00:15:00Z');
      await expect(getPrisma().$executeRawUnsafe(`UPDATE "sport_league_season_competition_slots" SET "locks_at" = now(), "lock_source" = NULL WHERE "id" = '${slotId}'`)).rejects.toThrow();
    });
  });

  it('moves the slot\'s lock earlier in the sync\'s own write when a sync moves a slot earlier, which queues the reminder recheck and the go-live, and no derivations job (#2689, #3078, #3117)', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: reg(5) }]);
    const week = (start: string) => slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), start, '2027-10-12T00:15:00Z')]);
    await runSync(buildSync({ events: [week('2027-10-07T00:15:00Z')] }), league.id);
    const slotId = expectDefined(slotIdOf(reg(5)));
    const { sportEventId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: slotId }, select: { sportEventId: true } });
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });

    await runSync(buildSync({ events: [week('2027-10-06T00:15:00Z')] }), league.id);

    const typesQueued = async () => (await getPrisma().backgroundJob.findMany({ where: { sportEventId, type: { in: ['ACTIVATE_EVENT_CONTESTS', 'RECHECK_REMINDERS', 'REFRESH_EVENT_DERIVATIONS'] }, status: 'QUEUED' }, select: { type: true } })).map((job) => job.type).sort();
    expect(await typesQueued()).toEqual(['ACTIVATE_EVENT_CONTESTS', 'RECHECK_REMINDERS']);
    const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotId }, select: { locksAt: true, lockSource: true } });
    expect(slot).toEqual({ locksAt: new Date('2027-10-06T00:10:00Z'), lockSource: LockSource.START_TIME });
  });

  it('keeps a COMPLETED week\'s dates when the feed still codes a late game to it, and raises one WARNING SLOT_CHANGED_AFTER_COMPLETED naming the slot and its event, seen again on the next sync (#2351)', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: reg(5) }]);
    const week = (end: string) => slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), '2027-10-07T00:15:00Z', end)]);
    await runSync(buildSync({ events: [week('2027-10-12T00:15:00Z')] }), league.id);
    const slotId = slotIdOf(reg(5));
    await setSlotStatusByHand(getPrisma(), [expectDefined(slotId)], SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
    const { sportEventId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: slotId }, select: { sportEventId: true } });
    const sync = buildSync({ events: [week('2027-12-02T01:15:00Z')] });

    await runSync(sync, league.id);
    await runSync(sync, league.id);

    const slot = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotId } });
    expect([slot.startsAt, slot.endsAt]).toEqual([new Date('2027-10-07T00:15:00Z'), new Date('2027-10-12T00:15:00Z')]);
    const findings = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.SLOT_CHANGED_AFTER_COMPLETED } });
    expect(findings.map((finding) => [finding.sportEventId, finding.seasonSlotId, finding.severity, finding.providerId, finding.status, finding.seenCount])).toEqual([
      [sportEventId, slotId, ProviderSyncFindingSeverity.WARNING, null, ProviderSyncFindingStatus.OPEN, 2],
    ]);
  });

  it('puts a week a root admin started by hand back to SCHEDULED, with its Season competition and phase, and still updates the week after it, in one sync (#4068)', async () => {
    const { league, slotIdOf } = await weekLeague();
    const week = (place: ProviderPlace, start: string, end: string, venue: string | null = null): SlateEvent => ({ ...slateEvent(`nfl-2027-week-${String(weekNumberOf(place))}`, null, [play(place, start, end)]), venue });
    await runSync(buildSync({ events: [week(reg(1), '2027-10-07T00:15:00Z', '2027-10-12T00:15:00Z'), week(reg(2), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z')] }), league.id);
    const started = expectDefined(slotIdOf(reg(1)));
    await setSlotStatusByHand(getPrisma(), [started], SeasonSlotStatus.IN_PROGRESS, (await createTestUser({ isRootAdmin: true })).user.id);
    const { sportLeagueSeasonCompetitionId } = await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: started }, select: { sportLeagueSeasonCompetitionId: true } });
    await asJobUnit(() => integrationSeasonCompetitionStatuses().refreshCompetition(sportLeagueSeasonCompetitionId));
    const statuses = async () => {
      const row = await getPrisma().sportLeagueSeasonCompetition.findUniqueOrThrow({
        where: { id: sportLeagueSeasonCompetitionId }, select: { status: true, seasonPhase: { select: { status: true } }, slots: { select: { id: true, status: true } } },
      });
      return { slot: row.slots.find((slot) => slot.id === started)?.status, competition: row.status, phase: row.seasonPhase.status };
    };
    expect(await statuses()).toEqual({ slot: SeasonSlotStatus.IN_PROGRESS, competition: SeasonCompetitionStatus.IN_PROGRESS, phase: SeasonCompetitionStatus.IN_PROGRESS });

    // The first week moves a day, so the import derives it and its slot goes back; the second week's
    // event then takes its own row lock, after that derivation.
    const moved = buildSync({ events: [week(reg(1), '2027-10-08T00:15:00Z', '2027-10-12T00:15:00Z'), week(reg(2), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z', 'New Stadium')] });
    await runSync(moved, league.id);

    expect(await statuses()).toEqual({ slot: SeasonSlotStatus.SCHEDULED, competition: SeasonCompetitionStatus.SCHEDULED, phase: SeasonCompetitionStatus.SCHEDULED });
    await expect(getPrisma().sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { startDate: true, venue: true }, orderBy: { startDate: 'asc' } })).resolves.toEqual([
      { startDate: new Date('2027-10-08T00:15:00Z'), venue: null },
      { startDate: new Date('2027-10-14T00:15:00Z'), venue: 'New Stadium' },
    ]);
  });

  it('makes no event on a week a root admin cancelled before any event played it, raising one WARNING EVENT_LISTED_FOR_FINISHED_SLOT however often the feed lists it, and resolving it once the feed stops (#3505)', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: reg(5) }, { place: reg(6) }]);
    const finished = expectDefined(slotIdOf(reg(6)));
    await setSlotStatusByHand(getPrisma(), [finished], SeasonSlotStatus.CANCELLED, (await createTestUser({ isRootAdmin: true })).user.id);
    const weekFive = slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), '2027-10-07T00:15:00Z', '2027-10-12T00:15:00Z')]);
    const weekSix = slateEvent('nfl-2027-week-6', 'NFL Week 6', [play(reg(6), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z')]);
    const listed = () => getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.EVENT_LISTED_FOR_FINISHED_SLOT } });

    await runSync(buildSync({ events: [weekFive, weekSix] }), league.id);
    await runSync(buildSync({ events: [weekFive, weekSix] }), league.id);

    await expect(getPrisma().sportEventSlot.count({ where: { sportLeagueSeasonCompetitionSlotId: finished } })).resolves.toBe(0);
    await expect(getPrisma().sportEvent.count({ where: { sportLeagueId: league.id } })).resolves.toBe(1);
    await expect(getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: finished }, select: { status: true } })).resolves.toEqual({ status: SeasonSlotStatus.CANCELLED });
    expect((await listed()).map((finding) => [finding.seasonSlotId, finding.sportEventId, finding.severity, finding.status, finding.seenCount])).toEqual([
      [finished, null, ProviderSyncFindingSeverity.WARNING, ProviderSyncFindingStatus.OPEN, 2],
    ]);

    await runSync(buildSync({ events: [weekFive] }), league.id);

    expect((await listed()).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('reads and writes the same statements to sync completed weeks with late games, however many weeks there are (#2351)', async () => {
    const syncOver = async (weeks: number) => {
      const codes = Array.from({ length: weeks }, (_, index) => reg(index + 1));
      const { league } = await weekLeague(codes);
      const day = (index: number) => `2027-09-${String(10 + index).padStart(2, '0')}`;
      const slate = { events: [seasonSlateEvent('2027', codes.map((code, index) => play(code, `${day(index)}T00:20:00Z`, `${day(index)}T04:00:00Z`)))] };
      const sync = buildSync(slate);
      await runSync(sync, league.id);
      const slots = await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({ where: { sportLeagueId: league.id }, select: { id: true } });
      await setSlotStatusByHand(getPrisma(), slots.map((slot) => slot.id), SeasonSlotStatus.COMPLETED, (await createTestUser({ isRootAdmin: true })).user.id);
      slate.events = [seasonSlateEvent('2027', codes.map((code, index) => play(code, `${day(index)}T00:20:00Z`, '2027-12-02T04:00:00Z')))];
      return recordStatements(() => runSync(sync, league.id));
    };

    const few = await syncOver(2);
    const many = await syncOver(6);

    expect(statementCounts(many.statements)).toEqual(statementCounts(few.statements));
  });

  it('makes an event per week when the week slots\' competition groups an event per slot, and one event over both weeks when it groups one event (#2182)', async () => {
    // Both test leagues map the provider's one NFL league, so both slates carry one feed id: each
    // league links only its own events by it (#2182).
    const regularSeason = (externalId: string) => slateEvent(externalId, 'NFL Regular Season', [play(reg(1), '2027-09-10T00:20:00Z', '2027-09-14T00:15:00Z'), play(reg(2), '2027-09-17T00:15:00Z', '2027-09-21T00:15:00Z')]);
    const slotsOfEvents = async (eventGrouping: EventGrouping) => {
      const { league, slotIdOf } = await footballLeague([{ place: reg(1) }, { place: reg(2) }]);
      await getPrisma().sportLeagueCompetition.updateMany({ where: { phase: { sportLeagueId: league.id } }, data: { eventGrouping } });
      await runSync(buildSync({ events: [regularSeason('nfl-2027-regular')] }), league.id);
      const events = await eventsWithSlots(league.id);
      return { slots: events.map((event) => event.slotIds).sort((a, b) => a[0].localeCompare(b[0])), slotIdOf };
    };

    const perWeek = await slotsOfEvents(EventGrouping.EVENT_PER_SLOT);
    const whole = await slotsOfEvents(EventGrouping.ONE_EVENT);

    expect(perWeek.slots).toEqual([[perWeek.slotIdOf(reg(1)) ?? ''], [perWeek.slotIdOf(reg(2)) ?? '']].sort((a, b) => a[0].localeCompare(b[0])));
    expect(whole.slots).toEqual([[whole.slotIdOf(reg(1)) ?? '', whole.slotIdOf(reg(2)) ?? ''].sort()]);
  });

  it('makes one event per week from a Season\'s slate, each storing no name and read back as its league and week number (#2314), finds them by their slots on the next sync, and gives none of them a provider event id (#2182, #2338)', async () => {
    const { league } = await weekLeague();
    const season = seasonSlateEvent('2027', [play(reg(1), '2027-09-10T00:20:00Z', '2027-09-14T00:15:00Z'), play(reg(2), '2027-09-17T00:15:00Z', '2027-09-21T00:15:00Z')]);
    const sync = buildSync({ events: [season] });

    await runSync(sync, league.id);
    const first = await eventsWithSlots(league.id);
    await runSync(sync, league.id);

    expect(first.map((event) => event.name)).toEqual([null, null]);
    expect(await shownNames(league.id)).toEqual([
      { name: null, weekName: { league: league.name, weekNumber: 1 } },
      { name: null, weekName: { league: league.name, weekNumber: 2 } },
    ]);
    expect(await eventsWithSlots(league.id)).toEqual(first);
    expect(await linkedIds(league.id)).toEqual([]);
  });

  it('finds a week event linked by an old week id by its slot, storing no name for it (#2314), making no second event for it and deleting its old week id, which names nothing (#2182, #2338)', async () => {
    const { league, slotIdOf } = await weekLeague();
    await runSync(buildSync({ events: [slateEvent('nfl-2027-week-1', 'NFL Week 1', [play(reg(1), '2027-09-10T00:20:00Z', '2027-09-14T00:15:00Z')])] }), league.id);
    const [old] = await getPrisma().sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { id: true } });

    const season = seasonSlateEvent('2027', [play(reg(1), '2027-09-10T00:20:00Z', '2027-09-14T00:15:00Z'), play(reg(2), '2027-09-17T00:15:00Z', '2027-09-21T00:15:00Z')]);
    await runSync(buildSync({ events: [season] }), league.id);

    const events = await getPrisma().sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { id: true, name: true, slots: { select: { sportLeagueSeasonCompetitionSlotId: true } } }, orderBy: { startDate: 'asc' } });
    expect(events.map((event) => [event.name, event.slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId)])).toEqual([
      [null, [slotIdOf(reg(1))]],
      [null, [slotIdOf(reg(2))]],
    ]);
    expect(events[0].id).toBe(old.id);
    expect(await linkedIds(league.id)).toEqual([]);
  });

  it('makes the weeks an event each and the postseason one event over all its slots from a Season\'s slate, finding a postseason event linked by its old id by its slots, deleting that old id and giving no event the slate\'s id (#2182, #2338)', async () => {
    const { league, slotIdOf } = await footballLeague([
      { place: reg(1), weekNumber: 1 }, { place: reg(2), weekNumber: 2 },
      { place: post(1), competitionCode: 'PLAYOFFS' }, { place: post(2), competitionCode: 'PLAYOFFS' }, { place: post(3), competitionCode: 'PLAYOFFS' },
    ]);
    await getPrisma().sportLeagueCompetition.updateMany({ where: { phase: { sportLeagueId: league.id }, code: { not: 'PLAYOFFS' } }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
    await getPrisma().sportLeagueCompetition.updateMany({ where: { phase: { sportLeagueId: league.id }, code: 'PLAYOFFS' }, data: { eventGrouping: EventGrouping.ONE_EVENT } });
    const wildCard = play(post(1), '2028-01-08T21:30:00Z', '2028-01-10T01:15:00Z');
    await runSync(buildSync({ events: [slateEvent('nfl-2027-postseason', 'NFL Playoffs', [wildCard])] }), league.id);
    const [old] = await getPrisma().sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { id: true } });

    const season = seasonSlateEvent('2027', [
      play(reg(1), '2027-09-10T00:20:00Z', '2027-09-14T00:15:00Z'), play(reg(2), '2027-09-17T00:15:00Z', '2027-09-21T00:15:00Z'),
      wildCard, play(post(2), '2028-01-15T21:30:00Z', '2028-01-17T01:15:00Z'),
    ]);
    await runSync(buildSync({ events: [season] }), league.id);

    const events = await getPrisma().sportEvent.findMany({
      where: { sportLeagueId: league.id },
      select: { id: true, name: true, slots: { select: { sportLeagueSeasonCompetitionSlotId: true } }, _count: { select: { roundSchedule: true } } },
      orderBy: { startDate: 'asc' },
    });
    const postseasonSlots = [post(1), post(2), post(3)].map((place) => slotIdOf(place) ?? '').sort();
    expect(events.map((event) => [event.name, event.slots.map((slot) => slot.sportLeagueSeasonCompetitionSlotId).sort()])).toEqual([
      [null, [slotIdOf(reg(1))]],
      [null, [slotIdOf(reg(2))]],
      ['NFL Playoffs', postseasonSlots],
    ]);
    // One round per postseason slot, made with the event before any later round had a game.
    expect(events[2]._count.roundSchedule).toBe(3);
    expect(events[2].id).toBe(old.id);
    expect(await linkedIds(league.id)).toEqual([]);
  });

  it('keeps a slate\'s week event current by its slot with no provider event id, and nameless whatever the provider calls the week, so it reads as its league and week number (#2338, #2314)', async () => {
    const { league } = await weekLeague();
    const weekOne = (name: string | null) => slateEvent('2027', name, [play(reg(1), '2027-09-10T00:20:00Z', '2027-09-14T00:15:00Z')], ProviderEventIdKind.SEASON_SLATE);
    await runSync(buildSync({ events: [weekOne(null)] }), league.id);

    await runSync(buildSync({ events: [weekOne('NFL Kickoff Week')] }), league.id);

    expect((await eventsWithSlots(league.id)).map((event) => event.name)).toEqual([null]);
    expect(await shownNames(league.id)).toEqual([{ name: null, weekName: { league: league.name, weekNumber: 1 } }]);
    expect(await linkedIds(league.id)).toEqual([]);
  });

  it('gives a slate\'s week event, which holds no provider event id, its feed scope from its Season and slot (#2338)', async () => {
    const { league, slotIdOf } = await weekLeague([reg(5)]);
    await runSync(buildSync({ events: [seasonSlateEvent('2027', [play(reg(5), '2027-10-07T00:15:00Z', '2027-10-12T00:15:00Z')])] }), league.id);
    const [{ id: sportEventId }] = await getPrisma().sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { id: true } });
    const events = integrationOwners().events.sportEvents;

    await expect(events.findFeedScope(sportEventId, ProviderCode.BALLDONTLIE, ProviderSyncKind.EVENTS)).resolves.toEqual({ providerLeague: NFL_WITH_ITS_PROVIDER, providerSeasonId: '2027', slotPlaces: [{ seasonSlotId: slotIdOf(reg(5)), place: reg(5) }], seasonTypes: [ProviderSeasonType.REGULAR_SEASON], eventGrouping: EventGrouping.EVENT_PER_SLOT, dateWindow: null, weeks: [], windows: [], gameExternalIds: [] });
  });

  it('reads a fixed few statements to sync a Season\'s slate over its existing week events, however many weeks there are (#2338)', async () => {
    const importOver = async (weeks: number) => {
      const codes = Array.from({ length: weeks }, (_, index) => reg(index + 1));
      const { league } = await weekLeague(codes);
      const season = seasonSlateEvent('2027', codes.map((code, index) => play(code, `2027-09-${String(10 + index).padStart(2, '0')}T00:20:00Z`, `2027-09-${String(10 + index).padStart(2, '0')}T04:00:00Z`)));
      const sync = buildSync({ events: [season] });
      await runSync(sync, league.id);
      return recordStatements(() => runSync(sync, league.id));
    };

    const few = await importOver(2);
    const many = await importOver(6);

    expect(statementCounts(many.statements)).toEqual(statementCounts(few.statements));
  });

  it('creates no event for a slot no contest template lists, though the slot takes its games\' dates', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: reg(6), covered: false }]);
    const week = slateEvent('nfl-2027-week-6', 'NFL Week 6', [play(reg(6), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z')]);

    await runSync(buildSync({ events: [week] }), league.id);

    expect(await eventsWithSlots(league.id)).toEqual([]);
    expect((await getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotIdOf(reg(6)) } })).startsAt).toEqual(new Date('2027-10-14T00:15:00Z'));
  });

  it('makes a playoff event over every round\'s slot at its first game, and its dates follow as later rounds\' games arrive (#2182)', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: post(1) }, { place: post(2) }]);
    const roundOne = play(post(1), '2028-01-08T21:30:00Z', '2028-01-10T01:15:00Z');
    const slate = { events: [slateEvent('nfl-2027-postseason', 'NFL Playoffs', [roundOne])] };
    const sync = buildSync(slate);
    await runSync(sync, league.id);

    slate.events = [slateEvent('nfl-2027-postseason', 'NFL Playoffs', [roundOne, play(post(2), '2028-01-15T21:30:00Z', '2028-01-17T01:15:00Z')])];
    await runSync(sync, league.id);

    expect(await eventsWithSlots(league.id)).toEqual([{
      name: 'NFL Playoffs',
      startDate: new Date('2028-01-08T21:30:00Z'),
      endDate: new Date('2028-01-17T01:15:00Z'),
      slotIds: [slotIdOf(post(1)) ?? '', slotIdOf(post(2)) ?? ''].sort(),
    }]);
  });

  it('raises one INFO SLOT_VALUE_UNMAPPED finding per league and season place, by its typed season type and place, seen again on the next sync, and leaves a waived one waived', async () => {
    const { league } = await footballLeague([{ place: post(1) }]);
    const allStar = slateEvent('nfl-2027-postseason', 'NFL Playoffs', [play(post(1), '2028-01-08T21:30:00Z'), play(post(4), '2028-02-01T20:00:00Z')]);
    const unmappedWeek = slateEvent('nfl-2027-week-1', 'NFL Week 1', [play(reg(1), '2027-09-10T00:20:00Z')]);
    const sync = buildSync({ events: [allStar, unmappedWeek] });
    await runSync(sync, league.id);
    // The playoff is dated after the 2027 Season, which its own WARNING covers; this test is the places'.
    const findings = () => getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED }, orderBy: [{ providerSeasonType: 'asc' }, { providerPlace: 'asc' }] });
    const waived = (await findings()).find((finding) => finding.providerSeasonType === ProviderSeasonType.REGULAR_SEASON);
    await getPrisma().providerSyncFinding.update({ where: { id: waived?.id }, data: { status: ProviderSyncFindingStatus.WAIVED, waiveNote: 'The regular season is not played here.' } });

    await runSync(sync, league.id);

    expect((await findings()).map((finding) => [finding.kind, finding.severity, finding.providerValue, finding.providerSeasonType, finding.providerPlace, finding.providerValueName, finding.status, finding.seenCount])).toEqual([
      [ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, ProviderSyncFindingSeverity.INFO, null, ProviderSeasonType.REGULAR_SEASON, 1, 'NFL Week 1', ProviderSyncFindingStatus.WAIVED, 2],
      [ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, ProviderSyncFindingSeverity.INFO, null, ProviderSeasonType.POSTSEASON, 4, 'NFL Playoffs', ProviderSyncFindingStatus.OPEN, 2],
    ]);
    expect((await eventsWithSlots(league.id)).map((event) => event.name)).toEqual(['NFL Playoffs']);
  });

  it('raises and resolves a run\'s findings under the Provider row the sync read with its league, reading providers no more for each finding it raises (#3406)', async () => {
    const { league } = await footballLeague([{ place: post(1) }]);
    // Unmapped places and a playoff dated after the Season: findings of several kinds, each raised
    // and the league's others resolved, as every run does.
    const sync = buildSync({ events: [
      slateEvent('nfl-2027-postseason', 'NFL Playoffs', [play(post(1), '2028-01-08T21:30:00Z'), play(post(4), '2028-02-01T20:00:00Z')]),
      slateEvent('nfl-2027-week-1', 'NFL Week 1', [play(reg(1), '2027-09-10T00:20:00Z')]),
      slateEvent('nfl-2027-week-2', 'NFL Week 2', [play(reg(2), '2027-09-17T00:20:00Z')]),
    ] });

    const run = await recordStatements(() => runSync(sync, league.id));

    const raised = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } });
    expect(new Set(raised.map((finding) => finding.kind))).toEqual(new Set([ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED, ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON]));
    expect(new Set(raised.map((finding) => finding.providerId))).toEqual(new Set([PROVIDER_ROW_ID]));
    // The run's own reads of the league's selected mapping join its provider league and Provider
    // (#3366): those are its only reads of providers, and its event reads join theirs (#3290), as
    // its read of how the league's syncs are fed does; its Season import reads no mapping (#3981).
    // Before #3406 each findings call read its Provider again by the feed's code, 13 more here.
    expect(Object.fromEntries(statementCounts(run.statements))['SELECT providers']).toBe(3);
  });

  it('deletes nothing when a later page lists fewer events or games: the event keeps its slots and the missing event stays', async () => {
    const { league, slotIdOf } = await weekLeague([reg(7), reg(8)]);
    const slate = { events: [
      slateEvent('nfl-2027-week-7', 'NFL Week 7', [play(reg(7), '2027-10-21T00:15:00Z')]),
      slateEvent('nfl-2027-week-8', 'NFL Week 8', [play(reg(8), '2027-10-28T00:15:00Z')]),
    ] };
    const sync = buildSync(slate);
    await runSync(sync, league.id);
    const before = await eventsWithSlots(league.id);

    slate.events = [{ ...slate.events[0], providerSlots: [] }];
    await runSync(sync, league.id);

    expect(await eventsWithSlots(league.id)).toEqual(before);
    expect(before.flatMap((event) => event.slotIds)).toEqual([slotIdOf(reg(7)), slotIdOf(reg(8))]);
  });
});

/**
 * A college football league synced from BALLDONTLIE's NCAAF, its 2027 Season current, with a slot
 * placed by date window for each of `slots`: `window` its window, or none.
 */
async function windowedLeague(slots: ReadonlyArray<{ key: string; window: TestSlotWindow | undefined; restOfPhase?: boolean; competitionCode?: string; competitionPhase?: 'POSTSEASON' | 'POSTSEASON_CONFERENCE'; covered?: boolean }>) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.FOOTBALL },
    create: { sport: Sport.FOOTBALL, ...sportRowKeys(Sport.FOOTBALL) },
    update: {},
  });
  const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Window League ${randomUUID().slice(0, 8)}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'ncaaf');
  const [seasonId] = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027]);
  const slotIds = new Map<string, string>();
  for (const slot of slots) {
    const [id] = await syncSlotsFor(prisma, {
      sportLeagueId: league.id, sportLeagueProviderMappingId, place: null, seasonIds: [seasonId], window: slot.window,
      restOfPhase: slot.restOfPhase, competitionCode: slot.competitionCode, competitionPhase: slot.competitionPhase, covered: slot.covered,
    });
    slotIds.set(slot.key, id);
  }
  // Each one-event competition named, as the reference data names every one of a synced league: a
  // slate names none of its events (#2442).
  for (const competition of await prisma.sportLeagueCompetition.findMany({ where: { sportLeagueId: league.id, eventGrouping: EventGrouping.ONE_EVENT }, select: { id: true, code: true } })) {
    await prisma.sportLeagueCompetition.update({ where: { id: competition.id }, data: { name: `Test ${competition.code}` } });
  }
  return { league, seasonId, sportLeagueProviderMappingId, slotIds };
}

/** A game with no code, as the college football adapter sends it: its kickoff and its two teams' feed ids. */
/** One game with no code, as the college football adapter sends it, with its feed id where a test names one. */
const kickoff = (iso: string, teams: readonly string[] = ['bowl-a', 'bowl-b'], gameIds?: readonly string[]): { place: ProviderPlace | null; startsAt: Date; startsAtPrecision: StartPrecision; endsAt: Date; teams: readonly string[]; gameIds?: readonly string[], endsAtPrecision: StartPrecision; } => ({
  place: null, startsAt: new Date(iso), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(iso), endsAtPrecision: StartPrecision.DATE_TIME, teams, ...(gameIds !== undefined && { gameIds }),
});

/**
 * Places the seeds on the event's field, as the admin does: teams of the league with these
 * BALLDONTLIE feed ids, on the league's event, or on the one playing `seasonSlotId` where the slate
 * made several.
 */
async function placeSeeds(sportLeagueId: string, feedIds: readonly string[], seasonSlotId?: string) {
  const prisma = getPrisma();
  const event = await prisma.sportEvent.findFirstOrThrow({
    where: { sportLeagueId, ...(seasonSlotId !== undefined && { slots: { some: { sportLeagueSeasonCompetitionSlotId: seasonSlotId } } }) },
    select: { id: true },
  });
  for (const [index, externalId] of feedIds.entries()) {
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Seed ${externalId}`, participantType: 'TEAM' } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId } });
    await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: team.id, seedNumber: index + 1 } });
  }
}
/** Finding rows that lead with their Season slot's id, in that id's order. */
const bySlotId = (a: readonly unknown[], b: readonly unknown[]) => String(a[0]).localeCompare(String(b[0]));
const windowOf = (from: string, to: string, status: TestSlotWindow['status']): TestSlotWindow => ({ startsAt: new Date(from), endsAt: new Date(to), status });

/** A season's slate as the college football adapter sends it: every game a play with no code. */
function seasonSlate(plays: ReturnType<typeof kickoff>[]): SlateEvent {
  const starts = plays.map((each) => each.startsAt.getTime());
  // The Season's slate, named by the vendor's season id (10h.2d): its events are found by their slots.
  return { externalId: '2027', idKind: ProviderEventIdKind.SEASON_SLATE, name: null, venue: null, location: null, startDate: new Date(Math.min(...starts)), end: { at: new Date(Math.max(...starts)), precision: StartPrecision.DATE_TIME }, providerSlots: plays };
}

describe('The events sync asks for each week\'s poll (#2165)', () => {
  const WEEK_1 = seasonPlace(ProviderSeasonType.WHOLE_SEASON, 1);
  const KICKOFF = '2027-09-04T16:00:00Z';
  /** A college football league, its week 1 slot an event per slot, its provider league polling a top 25. */
  async function pollWeek() {
    const made = await footballLeague([{ place: WEEK_1, weekNumber: 1 }], 'ncaaf');
    await getPrisma().sportLeagueCompetition.updateMany({ where: { phase: { sportLeagueId: made.league.id } }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
    return made;
  }
  /** The events sync at `at`, its weekly poll read from a feed that has published `ranks` (by feed team id, best first), or none. */
  function pollSync(at: Date, ranks: readonly string[] | null = null) {
    const prisma = getAppPrisma();
    const adapters = integrationAdapters(prisma);
    const now = () => at;
    const weekPolls = new WeekPollSync({
      slots: adapters.syncSlots,
      pollSizes: adapters.leaguePollSizes,
      polls: adapters.weekPolls,
      schedule: { listWeekPolls: async (_league, _provider, _season, places) => places.map((place) => (ranks === null ? { place, published: false as const } : { place, published: true as const, ranks: ranks.map((externalId, index) => ({ externalId, rank: index + 1 })) })) },
      mappings: adapters.participantProviderMappings,
      writer: adapters.weekPollWriter,
      overrides: adapters.adminOverrides,
      findings: integrationSyncFindings(prisma, undefined, now),
      derivations: integrationEventDerivations(prisma),
      now,
    });
    return buildSync({ events: [seasonSlateEvent('2027', [play(WEEK_1, KICKOFF)])] }, now, weekPolls);
  }
  const pollMissing = (sportLeagueId: string) => getPrisma().providerSyncFinding.findMany({
    where: { sportLeagueId, kind: ProviderSyncFindingKind.POLL_MISSING },
    select: { severity: true, status: true, sportEventId: true, seasonSlotId: true },
  });

  it('raises one WARNING POLL_MISSING naming the week\'s event and Season slot once its poll is still unpublished within a day of its first game, and none while the game is further off', async () => {
    const { league, slotIdOf } = await pollWeek();
    await runSync(pollSync(NOW), league.id);
    const eventSlot = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: expectDefined(slotIdOf(WEEK_1)) }, select: { id: true, sportEventId: true } });
    const round = await getPrisma().sportEventRound.findFirstOrThrow({ where: { sportEventSlotId: eventSlot.id }, select: { id: true } });
    await createMatchRow(getPrisma(), { sportEventId: eventSlot.sportEventId, sportEventRoundId: round.id, sportEventSlotId: eventSlot.id, matchNumber: 1, teams: [null, null], isNeutralSite: false, scheduledDate: new Date(KICKOFF) });
    await runSync(pollSync(new Date('2027-09-01T16:00:00Z')), league.id);
    expect(await pollMissing(league.id)).toEqual([]);

    await runSync(pollSync(new Date('2027-09-04T04:00:00Z')), league.id);

    expect(await pollMissing(league.id)).toEqual([{ severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN, sportEventId: eventSlot.sportEventId, seasonSlotId: slotIdOf(WEEK_1) }]);
  });

  describe('a root admin\'s poll for the week (#3898)', () => {
    const LATE = new Date('2027-09-04T04:00:00Z');
    /** The week with its poll missing, the league's 25 teams each mapped from feed id `t<n>`, and a root admin. */
    async function missingPoll() {
      const prisma = getPrisma();
      const { league, slotIdOf } = await pollWeek();
      const seasonSlotId = expectDefined(slotIdOf(WEEK_1));
      await runSync(pollSync(NOW), league.id);
      const eventSlot = await prisma.sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { id: true, sportEventId: true } });
      const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventSlotId: eventSlot.id }, select: { id: true } });
      await createMatchRow(prisma, { sportEventId: eventSlot.sportEventId, sportEventRoundId: round.id, sportEventSlotId: eventSlot.id, matchNumber: 1, teams: [null, null], isNeutralSite: false, scheduledDate: new Date(KICKOFF) });
      await runSync(pollSync(LATE), league.id);
      const teams = [];
      for (let index = 1; index <= 25; index += 1) {
        const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: `Ranked ${String(index)}`, participantType: 'TEAM' } });
        await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId: league.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: `t${String(index)}` } });
        teams.push(team.id);
      }
      // A second game, between the poll's first two teams and earlier than the unranked one: the week's only ranked game.
      const [first, second] = await Promise.all(teams.slice(0, 2).map((participantId) => prisma.sportEventParticipant.create({ data: { sportEventId: eventSlot.sportEventId, participantId }, select: { id: true } })));
      await createMatchRow(prisma, { sportEventId: eventSlot.sportEventId, sportEventRoundId: round.id, sportEventSlotId: eventSlot.id, matchNumber: 2, teams: [expectDefined(first).id, expectDefined(second).id], isNeutralSite: false, scheduledDate: new Date('2027-09-04T12:00:00Z') });
      const gameOf = async (matchNumber: number) => (await prisma.sportEventRoundMatchGame.findFirstOrThrow({ where: { sportEventId: eventSlot.sportEventId, match: { matchNumber } }, select: { id: true } })).id;
      const tiebreaker = async () => (await prisma.sportEventSlot.findUniqueOrThrow({ where: { id: eventSlot.id }, select: { tiebreakerGameId: true } })).tiebreakerGameId;
      const admin = await createTestUser({ isRootAdmin: true });
      /** A ranked pick'em (top 25) on the week, and so on its poll. */
      const rankedContest = async () => createPickEmContestRow(prisma, { sportLeagueId: league.id, sportLeagueSeasonId: (await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: seasonSlotId }, select: { sportLeagueSeasonId: true } })).sportLeagueSeasonId, name: 'Top 25', status: ContestStatus.OPEN, rankedTopN: 25, seasonSlotIds: [seasonSlotId] });
      const lock = () => prisma.sportLeagueSeasonCompetitionSlot.update({ where: { id: seasonSlotId }, data: { locksAt: new Date('2026-01-01T00:00:00Z'), lockSource: LockSource.START_TIME } });
      const url = `/api/v1/events/season-slots/${seasonSlotId}/poll`;
      const ranks = teams.map((participantId, index) => ({ participantId, rank: index + 1 }));
      const enter = (body: { ranks: ReadonlyArray<{ participantId: string; rank: number }> } = { ranks }) => getApp().inject({ method: 'PUT', url, headers: admin.headers, payload: { ...body, note: 'The AP published it on its site.' } });
      const stored = async () => (await prisma.sportLeagueSeasonCompetitionSlotPollRank.findMany({ where: { seasonSlotId }, select: { participantId: true, rank: true }, orderBy: { rank: 'asc' } }));
      const fill = () => prisma.adminOverride.findFirstOrThrow({ where: { seasonSlotId, fact: 'WEEK_POLL' }, select: { id: true, kind: true, status: true, heldFeedValue: true } });
      const remove = async () => getApp().inject({ method: 'POST', url: `/api/v1/admin-overrides/${(await fill()).id}/removal`, headers: withoutJsonBodyHeaders(admin.headers) });
      return { league, seasonSlotId, admin, url, teams, ranks, enter, stored, fill, remove, gameOf, tiebreaker, rankedContest, lock };
    }

    it('previews the poll size and the week\'s contests, then stores the entered poll with a FILL override, resolving POLL_MISSING', async () => {
      const week = await missingPoll();
      expect(await pollMissing(week.league.id)).toHaveLength(1);

      const preview = await getApp().inject({ method: 'GET', url: week.url, headers: withoutJsonBodyHeaders(week.admin.headers) });
      expect(preview.statusCode).toBe(200);
      expect(zWeekPollFillConsequenceDto.parse(preview.json())).toEqual({ pollRankCount: 25, contestCount: 0 });
      expect(await week.stored()).toEqual([]);
      // Waiting for its poll, the week holds no tiebreaker on its ranked game.
      expect(await week.tiebreaker()).not.toBe(await week.gameOf(2));

      const entered = await week.enter();

      expect(entered.statusCode).toBe(200);
      // The poll set the week's slate, so its tiebreaker moved to its ranked game in the same write.
      expect(await week.tiebreaker()).toBe(await week.gameOf(2));
      expect(zWeekPollResponse.parse(entered.json())).toMatchObject({ seasonSlotId: week.seasonSlotId, ranks: week.ranks });
      expect(await week.stored()).toEqual(week.ranks);
      expect(await week.fill()).toMatchObject({ kind: 'FILL', status: 'OPEN', heldFeedValue: null });
      expect((await pollMissing(week.league.id)).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
    });

    it('refuses a second poll for the week with 409 WEEK_POLL_STORED, whoever wrote the first, and leaves the stored poll as it is', async () => {
      const week = await missingPoll();
      await week.enter();
      const reversed = week.ranks.map(({ participantId }, index) => ({ participantId, rank: 25 - index }));

      const again = await week.enter({ ranks: reversed });

      expect(again.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(again.json()).error.code).toBe('WEEK_POLL_STORED');
      expect(await week.stored()).toEqual(week.ranks);
    });

    it.each([
      ['a team ranked twice', 422, 'WEEK_POLL_TEAM_TWICE', (ranks: Array<{ participantId: string; rank: number }>) => [...ranks.slice(0, 24), { participantId: ranks[0].participantId, rank: 25 }]],
      ['a rank past the poll\'s 25', 422, 'WEEK_POLL_RANK_OUT_OF_RANGE', (ranks: Array<{ participantId: string; rank: number }>) => [...ranks.slice(0, 24), { participantId: ranks[24].participantId, rank: 26 }]],
      ['fewer teams than the poll ranks', 422, 'WEEK_POLL_INCOMPLETE', (ranks: Array<{ participantId: string; rank: number }>) => ranks.slice(0, 24)],
      ['a rank no tie takes up left out (1, 2, 4)', 422, 'WEEK_POLL_INCOMPLETE', (ranks: Array<{ participantId: string; rank: number }>) => ranks.map((rank) => (rank.rank === 3 ? { ...rank, rank: 4 } : rank))],
      ['a tie that does not skip the rank its teams take up (1, 2, 2, 3)', 422, 'WEEK_POLL_INCOMPLETE', (ranks: Array<{ participantId: string; rank: number }>) => ranks.map((rank) => (rank.rank > 2 ? { ...rank, rank: rank.rank - 1 } : rank))],
      ['a team of another league', 422, 'WEEK_POLL_TEAM_NOT_IN_LEAGUE', (ranks: Array<{ participantId: string; rank: number }>) => [...ranks.slice(0, 24), { participantId: randomUUID(), rank: 25 }]],
    ])('refuses a poll with %s, answering %i %s and storing nothing', async (_case, statusCode, code, ranksOf) => {
      const week = await missingPoll();

      const refused = await week.enter({ ranks: ranksOf(week.ranks) });

      expect(refused.statusCode).toBe(statusCode);
      expect(zErrorEnvelope.parse(refused.json()).error.code).toBe(code);
      expect(await week.stored()).toEqual([]);
    });

    it('refuses a poll for a week once it is under way with 409 WEEK_POLL_NOT_SCHEDULED, storing nothing', async () => {
      const week = await missingPoll();
      await getPrisma().sportLeagueSeasonCompetitionSlot.update({ where: { id: week.seasonSlotId }, data: { status: SeasonSlotStatus.IN_PROGRESS } });

      const refused = await week.enter();

      expect(refused.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(refused.json()).error.code).toBe('WEEK_POLL_NOT_SCHEDULED');
      expect(await week.stored()).toEqual([]);
    });

    it('refuses to preview or enter a poll for a league whose feed sends no weekly poll, with 422 WEEK_POLL_NOT_SENT', async () => {
      const { league, slotIdOf } = await footballLeague([{ place: WEEK_1, weekNumber: 1 }]);
      const admin = await createTestUser({ isRootAdmin: true });
      const url = `/api/v1/events/season-slots/${expectDefined(slotIdOf(WEEK_1))}/poll`;
      const team = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Unpolled', participantType: 'TEAM' } });

      const preview = await getApp().inject({ method: 'GET', url, headers: withoutJsonBodyHeaders(admin.headers) });
      const entry = await getApp().inject({ method: 'PUT', url, headers: admin.headers, payload: { ranks: [{ participantId: team.id, rank: 1 }], note: 'No poll here.' } });

      for (const refused of [preview, entry]) {
        expect(refused.statusCode).toBe(422);
        expect(zErrorEnvelope.parse(refused.json()).error.code).toBe('WEEK_POLL_NOT_SENT');
      }
    });

    it('accepts a tie that skips the ranks its teams take up, as a published poll ranks them (1, 2, 2, 4)', async () => {
      const week = await missingPoll();

      const entered = await week.enter({ ranks: week.ranks.map((rank) => (rank.rank === 3 ? { ...rank, rank: 2 } : rank)) });

      expect(entered.statusCode).toBe(200);
      expect(await week.stored()).toHaveLength(25);
    });

    it('accepts teams the poll ties sharing a rank, so 26 teams rank 1 to 25', async () => {
      const week = await missingPoll();
      const extra = await getPrisma().sportLeagueParticipant.create({ data: { sportLeagueId: week.league.id, name: 'Tied 25', participantType: 'TEAM' } });

      const entered = await week.enter({ ranks: [...week.ranks, { participantId: extra.id, rank: 25 }] });

      expect(entered.statusCode).toBe(200);
      expect(await week.stored()).toHaveLength(26);
    });

    it('closes the fill when the feed later publishes the same poll, writing no rank again', async () => {
      const week = await missingPoll();
      await week.enter();

      await runSync(pollSync(LATE, week.teams.map((_team, index) => `t${String(index + 1)}`)), week.league.id);

      expect(await week.fill()).toMatchObject({ status: 'CLOSED' });
      expect(await week.stored()).toEqual(week.ranks);
    });

    it('keeps the fill against a feed poll that differs: the stored ranks stay, the fill stands as it was and the feed-disagrees warning is raised', async () => {
      const week = await missingPoll();
      await week.enter();
      const swapped = week.teams.map((_team, index) => `t${String(index === 0 ? 2 : index === 1 ? 1 : index + 1)}`);

      await runSync(pollSync(LATE, swapped), week.league.id);

      const fill = await week.fill();
      expect(fill).toMatchObject({ status: 'OPEN' });
      expect(fill.heldFeedValue).toBeNull();
      expect(await week.stored()).toEqual(week.ranks);
      expect(await getPrisma().providerSyncFinding.count({ where: { adminOverrideId: fill.id, kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN } })).toBe(1);
    });

    it('removes the fill while no ranked contest on the week has locked or been entered, naming that contest in its confirm and clearing the poll, so the week waits for its feed again with no tiebreaker', async () => {
      const week = await missingPoll();
      await week.enter();
      expect(await week.tiebreaker()).toBe(await week.gameOf(2));
      await week.rankedContest();
      const offered = await getApp().inject({ method: 'GET', url: `/api/v1/admin-overrides/${(await week.fill()).id}`, headers: withoutJsonBodyHeaders(week.admin.headers) });
      // Remove's confirm names the contest on the week, whose ranked slate goes with the poll.
      expect(offered.statusCode).toBe(200);
      expect(offered.json<{ adminOverride: { actions: Array<{ action: string; contestCount?: number | null }> } }>().adminOverride.actions).toContainEqual(expect.objectContaining({ action: 'REMOVE_OVERRIDE', removal: 'CLEARS_VALUE', contestCount: 1 }));

      const removed = await week.remove();

      expect(removed.statusCode).toBe(200);
      expect(await week.stored()).toEqual([]);
      expect(await week.fill()).toMatchObject({ status: 'CLOSED' });
      // Waiting again, and not overdue by the app's clock, the week has no slate to choose a tiebreaker from.
      expect(await week.tiebreaker()).toBeNull();
    });

    it('refuses to remove the fill with 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED once a ranked contest on the week holds an entry, though the week has not locked, and keeps the poll', async () => {
      const week = await missingPoll();
      await week.enter();
      const contest = await week.rankedContest();
      const { leagueId } = await getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { leagueId: true } });
      const squad = await getPrisma().squad.create({ data: { leagueId, createdBy: week.admin.user.id, name: `Entered ${randomUUID().slice(0, 8)}` } });
      const entry = await getPrisma().contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Entry 1' } });
      const covered = await getPrisma().contestSeasonSlot.findFirstOrThrow({ where: { contestId: contest.id }, select: { id: true } });
      await getPrisma().contestEntrySlot.create({ data: { contestId: contest.id, contestEntryId: entry.id, contestSeasonSlotId: covered.id } });

      const removed = await week.remove();

      expect(removed.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(removed.json()).error.code).toBe('ADMIN_OVERRIDE_ACTION_NOT_OFFERED');
      expect(await week.stored()).toEqual(week.ranks);
    });

    it('makes a Remove wait for a first entry being made on a ranked contest of the week, then refuses it with 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED and keeps the poll', async () => {
      const week = await missingPoll();
      await week.enter();
      const contest = await week.rankedContest();
      const { leagueId } = await getPrisma().contest.findUniqueOrThrow({ where: { id: contest.id }, select: { leagueId: true } });
      const squad = await getPrisma().squad.create({ data: { leagueId, createdBy: week.admin.user.id, name: `Entering ${randomUUID().slice(0, 8)}` } });
      const covered = await getPrisma().contestSeasonSlot.findFirstOrThrow({ where: { contestId: contest.id }, select: { id: true } });
      // The entry is made under its contest's lock, as creating one takes it, and not yet committed when the Remove comes.
      const entering = holdContestLocks(getPrisma(), [contest.id], async (tx) => {
        const entry = await tx.contestEntry.create({ data: { contestId: contest.id, squadId: squad.id, entryNumber: 1, name: 'Entry 1' } });
        await tx.contestEntrySlot.create({ data: { contestId: contest.id, contestEntryId: entry.id, contestSeasonSlotId: covered.id } });
      });

      const removed = await waitsBehind(getPrisma(), entering, () => week.remove());

      expect(removed.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(removed.json()).error.code).toBe('ADMIN_OVERRIDE_ACTION_NOT_OFFERED');
      expect(await week.stored()).toEqual(week.ranks);
      expect(await week.fill()).toMatchObject({ status: 'OPEN' });
    });

    it('keeps the fill against a differing feed poll after the week has locked under a ranked contest: the ranks stay and the feed-disagrees warning is raised', async () => {
      const week = await missingPoll();
      await week.enter();
      await week.rankedContest();
      await week.lock();
      const swapped = week.teams.map((_team, index) => `t${String(index === 0 ? 2 : index === 1 ? 1 : index + 1)}`);

      await runSync(pollSync(LATE, swapped), week.league.id);

      const fill = await week.fill();
      expect(fill).toMatchObject({ status: 'OPEN', heldFeedValue: null });
      expect(await week.stored()).toEqual(week.ranks);
      expect(await getPrisma().providerSyncFinding.count({ where: { adminOverrideId: fill.id, kind: ProviderSyncFindingKind.FEED_DISAGREES_WITH_OVERRIDE, status: ProviderSyncFindingStatus.OPEN } })).toBe(1);
    });

    it('refuses to remove the fill with 409 ADMIN_OVERRIDE_ACTION_NOT_OFFERED once the week has locked under a ranked contest, and keeps the poll', async () => {
      const week = await missingPoll();
      await week.enter();
      await week.rankedContest();
      await week.lock();

      const removed = await week.remove();

      expect(removed.statusCode).toBe(409);
      expect(zErrorEnvelope.parse(removed.json()).error.code).toBe('ADMIN_OVERRIDE_ACTION_NOT_OFFERED');
      expect(await week.stored()).toEqual(week.ranks);
    });
  });
});

describe('The events sync times a day-only slot from its provider\'s first timed start (#2781)', () => {
  /** A tournament its feed dates by the day only, coded by the vendor's id for it. */
  const dayOnlyTournament = (code: string, firstDay: string, lastDay: string) => slateEvent(`tour-${code}`, `Tournament ${code}`, [
    { place: vendor(code), startsAt: new Date(`${firstDay}T00:00:00Z`), startsAtPrecision: StartPrecision.DATE, endsAt: new Date(`${lastDay}T00:00:00Z`), endsAtPrecision: StartPrecision.DATE },
  ]);
  /** A schedule whose provider times the codes in `teeTimes`, recording each set of codes it is asked for. */
  const timedSchedule = (events: () => SlateEvent[], teeTimes: () => ReadonlyMap<string, Date>) => {
    const asked: string[][] = [];
    return {
      asked,
      schedule: {
        listSeasonEvents: async () => allReadSlate(events()),
        listLeagueTeams: async () => allRead([]),
        listRegularSeasonGames: async () => allRead([]),
        readSeasonScheduleState: async () => null,
        listTimedStarts: async (_sportLeagueId: string, _providerCode: ProviderCode, _providerSeasonId: string, codes: readonly string[]) => {
          asked.push([...codes]);
          return codes.flatMap((code) => {
            const startsAt = teeTimes().get(code);
            return startsAt === undefined ? [] : [{ code, startsAt }];
          });
        },
      },
    };
  };
  // The import judges what is due by the app's clock: only Date is faked, so it reads the test's.
  const clockAt = (at: Date) => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask', 'hrtime', 'performance'] });
    jest.setSystemTime(at);
  };
  beforeEach(() => clockAt(NOW));
  afterEach(() => jest.useRealTimers());
  const slotStart = (seasonSlotId: string | undefined) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: expectDefined(seasonSlotId) }, select: { startsAt: true, startsAtPrecision: true, locksAt: true } });

  it('[late-data] asks for no slot before it has its day, then only for the next slot not yet due, takes its first tee time as a timed start, and keeps it when the feed sends only the day again once the slot is due', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: vendor('40') }, { place: vendor('41') }]);
    const { schedule, asked } = timedSchedule(
      () => [dayOnlyTournament('40', '2027-03-04', '2027-03-07'), dayOnlyTournament('41', '2027-03-11', '2027-03-14')],
      () => new Map([['40', new Date('2027-03-04T13:40:00Z')]]),
    );
    // A slot with no start yet is in no window: the first sync gives it its day.
    await runSync(buildSync(schedule), league.id);
    expect(asked).toEqual([]);
    expect(await slotStart(slotIdOf(vendor('40')))).toMatchObject({ startsAt: new Date('2027-03-04T00:00:00Z'), startsAtPrecision: StartPrecision.DATE });

    await runSync(buildSync(schedule), league.id);

    expect(asked).toEqual([['40']]);
    expect(await slotStart(slotIdOf(vendor('40')))).toMatchObject({ startsAt: new Date('2027-03-04T13:40:00Z'), startsAtPrecision: StartPrecision.DATE_TIME });
    expect(await slotStart(slotIdOf(vendor('41')))).toMatchObject({ startsAt: new Date('2027-03-11T00:00:00Z'), startsAtPrecision: StartPrecision.DATE });

    // After the tee time the slot is due: it is not asked for, the feed's day alone comes, and the time stands.
    clockAt(new Date('2027-03-04T14:00:00Z'));
    await runSync(buildSync(schedule, () => new Date('2027-03-04T14:00:00Z')), league.id);

    expect(asked).toEqual([['40'], ['41']]);
    expect(await slotStart(slotIdOf(vendor('40')))).toMatchObject({ startsAt: new Date('2027-03-04T13:40:00Z'), startsAtPrecision: StartPrecision.DATE_TIME });
  });

  it('[late-data] moves the start and the slot\'s lock with a first tee time that moves later, queuing one reminder recheck for the moved lock', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: vendor('40') }]);
    let teeTime = new Date('2027-03-04T13:40:00Z');
    const { schedule } = timedSchedule(() => [dayOnlyTournament('40', '2027-03-04', '2027-03-07')], () => new Map([['40', teeTime]]));
    // The first sync dates the slot, the second times it.
    await runSync(buildSync(schedule), league.id);
    await runSync(buildSync(schedule), league.id);
    const seasonSlotId = expectDefined(slotIdOf(vendor('40')));
    const { sportEventId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: seasonSlotId }, select: { sportEventId: true } });
    const firstLock = expectDefined((await slotStart(seasonSlotId)).locksAt);
    await getPrisma().backgroundJob.deleteMany({ where: { sportEventId } });

    teeTime = new Date('2027-03-04T15:10:00Z');
    await runSync(buildSync(schedule), league.id);

    const moved = await slotStart(seasonSlotId);
    expect(moved).toMatchObject({ startsAt: teeTime, startsAtPrecision: StartPrecision.DATE_TIME });
    expect(expectDefined(moved.locksAt).getTime() - firstLock.getTime()).toBe(90 * 60_000);
    expect(await getPrisma().backgroundJob.count({ where: { sportEventId, type: BackgroundJobType.RECHECK_REMINDERS } })).toBe(1);
  });

  it('[late-data] replaces a timed start with a day-only start on a date that cannot hold it in any zone: the tournament moved, so the slot is missing its time again', async () => {
    const { league, slotIdOf } = await footballLeague([{ place: vendor('40') }]);
    let events = [dayOnlyTournament('40', '2027-03-04', '2027-03-07')];
    let teeTimes = new Map([['40', new Date('2027-03-04T13:40:00Z')]]);
    const { schedule } = timedSchedule(() => events, () => teeTimes);
    await runSync(buildSync(schedule), league.id);
    await runSync(buildSync(schedule), league.id);
    expect(await slotStart(slotIdOf(vendor('40')))).toMatchObject({ startsAt: new Date('2027-03-04T13:40:00Z'), startsAtPrecision: StartPrecision.DATE_TIME });

    events = [dayOnlyTournament('40', '2027-03-06', '2027-03-09')];
    teeTimes = new Map();
    await runSync(buildSync(schedule), league.id);

    expect(await slotStart(slotIdOf(vendor('40')))).toMatchObject({ startsAt: new Date('2027-03-06T00:00:00Z'), startsAtPrecision: StartPrecision.DATE });
  });
});

describe('The events sync places games with no code by their Season slot\'s date window (#2012)', () => {
  const findingsOf = (sportLeagueId: string) => getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId } });

  it('places the season\'s slate on its windowed slots, and dates a slot and confirms its tentative window only by games between seeds on the event\'s field, never by another bowl in its dates', async () => {
    const prisma = getPrisma();
    const { league, slotIds } = await windowedLeague([
      { key: 'first', window: windowOf('2027-12-18T10:00:00Z', '2027-12-20T12:00:00Z', 'TENTATIVE') },
      { key: 'semi', window: windowOf('2027-12-27T10:00:00Z', '2027-12-29T12:00:00Z', 'CONFIRMED') },
    ]);
    const firstSlot = () => prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotIds.get('first') } });
    const regularSeason = kickoff('2027-09-04T16:00:00Z');
    const firstRound = [kickoff('2027-12-18T17:00:00Z', ['seed-1', 'seed-4']), kickoff('2027-12-19T01:00:00Z', ['seed-2', 'seed-3'])];
    // Another bowl on the first round's days, between two schools the playoff did not seed.
    const bowl = kickoff('2027-12-19T05:00:00Z');
    const slate = { events: [seasonSlate([regularSeason, ...firstRound, bowl])] };
    const sync = buildSync(slate);

    // Before the seeds are placed the event is made over the playoff's slots, but no game is its own.
    await runSync(sync, league.id);
    expect((await eventsWithSlots(league.id)).map((event) => event.slotIds)).toEqual([[slotIds.get('first') ?? '', slotIds.get('semi') ?? ''].sort()]);
    expect(await firstSlot()).toMatchObject({ windowStatus: 'TENTATIVE', startsAt: null, endsAt: null });

    await placeSeeds(league.id, ['seed-1', 'seed-2', 'seed-3', 'seed-4']);
    slate.events = [seasonSlate([regularSeason, ...firstRound, bowl, kickoff('2027-12-28T20:00:00Z', ['seed-1', 'seed-2'])])];
    await runSync(sync, league.id);

    expect((await eventsWithSlots(league.id)).map((event) => event.slotIds)).toEqual([[slotIds.get('first') ?? '', slotIds.get('semi') ?? ''].sort()]);
    expect(await firstSlot()).toMatchObject({ windowStatus: 'CONFIRMED', startsAt: new Date('2027-12-18T17:00:00Z'), endsAt: new Date('2027-12-19T01:00:00Z') });
    // The regular season's game is in no window; the first round's warning resolves once it is confirmed.
    expect((await findingsOf(league.id)).map((finding) => [finding.kind, finding.severity, finding.providerValue, finding.status])).toEqual([
      [ProviderSyncFindingKind.GAMES_UNPLACED, ProviderSyncFindingSeverity.INFO, '2027', ProviderSyncFindingStatus.OPEN],
      [ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingSeverity.WARNING, null, ProviderSyncFindingStatus.RESOLVED],
    ]);
  });

  it('finds a CFP event made under the old built id by its slots when the Season\'s slate comes under the season id, keeping its slots and field and deleting the old id (10h.2d)', async () => {
    const prisma = getPrisma();
    const { league, slotIds } = await windowedLeague([{ key: 'first', window: windowOf('2027-12-18T10:00:00Z', '2027-12-20T12:00:00Z', 'CONFIRMED') }]);
    const firstRound = [kickoff('2027-12-18T17:00:00Z', ['seed-1', 'seed-4'])];
    const slate: { events: SlateEvent[] } = { events: [{ ...seasonSlate(firstRound), externalId: 'ncaaf-2027-cfp', idKind: ProviderEventIdKind.EVENT }] };
    const sync = buildSync(slate);
    await runSync(sync, league.id);
    await placeSeeds(league.id, ['seed-1', 'seed-4']);
    const eventsOf = () => prisma.sportEvent.findMany({ where: { sportLeagueId: league.id }, select: { id: true, slots: { select: { sportLeagueSeasonCompetitionSlotId: true } } } });
    const [made] = await eventsOf();
    expect(await prisma.sportEventProviderMapping.count({ where: { sportEventId: made.id } })).toBe(1);

    slate.events = [seasonSlate(firstRound)];
    await runSync(sync, league.id);

    expect(await eventsOf()).toEqual([{ id: made.id, slots: [{ sportLeagueSeasonCompetitionSlotId: slotIds.get('first') }] }]);
    expect(await prisma.sportEventParticipant.count({ where: { sportEventId: made.id } })).toBe(2);
    expect(await prisma.sportEventProviderMapping.count({ where: { sportEventId: made.id } })).toBe(0);
  });

  it('confirms no tentative window, dates no slot and places nowhere a bowl between two unseeded schools in its dates, leaving it unplaced (#2349)', async () => {
    const prisma = getPrisma();
    const { league, slotIds } = await windowedLeague([{ key: 'first', window: windowOf('2027-12-18T10:00:00Z', '2027-12-20T12:00:00Z', 'TENTATIVE') }]);
    const sync = buildSync({ events: [seasonSlate([kickoff('2027-12-19T17:00:00Z')])] });
    await runSync(sync, league.id);
    await placeSeeds(league.id, ['seed-1', 'seed-2']);

    await runSync(sync, league.id);

    expect(await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotIds.get('first') } })).toMatchObject({ windowStatus: 'TENTATIVE', startsAt: null });
    expect((await findingsOf(league.id)).map((finding) => [finding.kind, finding.status]).sort(([one], [other]) => one.localeCompare(other))).toEqual([
      [ProviderSyncFindingKind.GAMES_UNPLACED, ProviderSyncFindingStatus.OPEN],
      [ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingStatus.OPEN],
    ]);
  });

  it('raises one WARNING for a windowed game dated after its Season ends, and still writes it', async () => {
    const { league, slotIds } = await windowedLeague([{ key: 'final', window: windowOf('2027-12-31T10:00:00Z', '2028-01-02T12:00:00Z', 'CONFIRMED') }]);

    await runSync(buildSync({ events: [seasonSlate([kickoff('2028-01-01T22:00:00Z')])] }), league.id);

    expect((await eventsWithSlots(league.id)).map((event) => event.slotIds)).toEqual([[slotIds.get('final')]]);
    expect((await findingsOf(league.id)).map((finding) => [finding.kind, finding.severity, finding.providerValue]))
      .toEqual([[ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON, ProviderSyncFindingSeverity.WARNING, null]]);
  });

  it('resolves the WARNING for a game dated after its Season ends once a corrected Season row holds it and a later full sync runs (#2537)', async () => {
    const { league, seasonId } = await windowedLeague([{ key: 'final', window: windowOf('2027-12-31T10:00:00Z', '2028-01-02T12:00:00Z', 'CONFIRMED') }]);
    let clock = NOW;
    const sync = buildSync({ events: [seasonSlate([kickoff('2028-01-01T22:00:00Z')])] }, () => clock);
    await runSync(sync, league.id);
    expect((await findingsOf(league.id)).map((finding) => [finding.kind, finding.status]))
      .toEqual([[ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON, ProviderSyncFindingStatus.OPEN]]);

    await getPrisma().sportLeagueSeason.update({ where: { id: seasonId }, data: { endsAt: new Date('2028-01-31T00:00:00Z') } });
    clock = new Date(NOW.getTime() + 60 * 60 * 1000);
    await runSync(sync, league.id);

    const outside = (await findingsOf(league.id)).filter((finding) => finding.kind === ProviderSyncFindingKind.SLOT_OUTSIDE_SEASON);
    expect(outside.map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  it('raises a WARNING about each date-window slot with no window or a tentative one, and resolves each once its window is confirmed', async () => {
    const { league, slotIds } = await windowedLeague([
      { key: 'first', window: windowOf('2027-12-18T10:00:00Z', '2027-12-20T12:00:00Z', 'TENTATIVE') },
      { key: 'final', window: undefined },
    ]);
    const sync = buildSync({ events: [] });
    await runSync(sync, league.id);
    expect((await findingsOf(league.id)).map((finding) => [finding.seasonSlotId, finding.kind, finding.severity, finding.status]).sort(bySlotId))
      .toEqual([...slotIds.values()].map((seasonSlotId) => [seasonSlotId, ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingSeverity.WARNING, ProviderSyncFindingStatus.OPEN]).sort(bySlotId));

    // A root admin enters each slot's window, and the sync confirms it once it places a game there.
    const seasons = eachCallAsWriteRoute(integrationAdapters(getAppPrisma()).sportLeagueSeasons, ['setSlotWindow', 'recordSyncedSlots']);
    await Promise.all([...slotIds.values()].map((seasonSlotId) => seasons.setSlotWindow(seasonSlotId, { startsAt: new Date('2027-12-18T10:00:00Z'), endsAt: new Date('2027-12-20T12:00:00Z'), status: SlotWindowStatus.TENTATIVE }, [])));
    await seasons.recordSyncedSlots({ slotDates: [], confirmedWindows: [...slotIds.values()], startFills: { at: new Date(), effects: [] }, jobs: [] });
    await runSync(sync, league.id);

    expect((await findingsOf(league.id)).map((finding) => [finding.kind, finding.status])).toEqual([
      [ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingStatus.RESOLVED],
      [ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingStatus.RESOLVED],
    ]);
  });

  it('resolves a Season\'s SLOT_DATES_NEEDED of the earlier shape, one naming no slot, on the Season\'s next sync', async () => {
    const { league } = await windowedLeague([{ key: 'final', window: windowOf('2027-12-18T10:00:00Z', '2027-12-20T12:00:00Z', 'CONFIRMED') }]);
    await getPrisma().providerSyncFinding.create({ data: {
      kind: ProviderSyncFindingKind.SLOT_DATES_NEEDED, severity: ProviderSyncFindingSeverity.WARNING, status: ProviderSyncFindingStatus.OPEN,
      sportLeagueId: league.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, providerValue: '2027', providerValueName: 'FINAL', firstSeenAt: NOW, lastSeenAt: NOW, statusChangedAt: NOW,
    } });

    await runSync(buildSync({ events: [] }), league.id);

    expect((await findingsOf(league.id)).map((finding) => [finding.kind, finding.status])).toEqual([[ProviderSyncFindingKind.SLOT_DATES_NEEDED, ProviderSyncFindingStatus.RESOLVED]]);
  });

  it('raises one WARNING SLOT_DATES_NEEDED per date-window slot still needing dates, about that slot, however many there are, and resolves each once its own window is confirmed', async () => {
    // Enough slots that their keys together run past any one column's length.
    const keys = Array.from({ length: 16 }, (_, index) => `tournament-${String(index)}`);
    const { league, slotIds } = await windowedLeague(keys.map((key) => ({ key, window: undefined })));
    const sync = buildSync({ events: [] });
    const datesNeeded = async () => (await findingsOf(league.id)).filter((finding) => finding.kind === ProviderSyncFindingKind.SLOT_DATES_NEEDED)
      .map((finding) => [finding.seasonSlotId, finding.severity, finding.providerValue, finding.providerValueName, finding.status]).sort(bySlotId);

    await runSync(sync, league.id);

    expect((await findingsOf(league.id)).filter((finding) => finding.kind === ProviderSyncFindingKind.SYNC_FAILED)).toEqual([]);
    expect(await datesNeeded()).toEqual([...slotIds.values()].map((seasonSlotId) => [seasonSlotId, ProviderSyncFindingSeverity.WARNING, null, null, ProviderSyncFindingStatus.OPEN]).sort(bySlotId));

    const dated = expectDefined(slotIds.get('tournament-0'));
    // A root admin sets and confirms this one slot's window, as the window route writes it.
    await asWriteRoute(() => integrationAdapters(getAppPrisma()).sportLeagueSeasons.setSlotWindow(dated, { startsAt: new Date('2027-12-18T10:00:00Z'), endsAt: new Date('2027-12-20T12:00:00Z'), status: SlotWindowStatus.CONFIRMED }, []));
    await runSync(sync, league.id);

    expect(await datesNeeded()).toEqual([...slotIds.values()].map((seasonSlotId) => [seasonSlotId, ProviderSyncFindingSeverity.WARNING, null, null, seasonSlotId === dated ? ProviderSyncFindingStatus.RESOLVED : ProviderSyncFindingStatus.OPEN]).sort(bySlotId));
  });

  it('places any number of windowed games in the same number of statements', async () => {
    const importInto = async (plays: ReturnType<typeof kickoff>[]) => {
      const { league, seasonId, sportLeagueProviderMappingId } = await windowedLeague([
        { key: 'first', window: windowOf('2027-12-18T10:00:00Z', '2027-12-20T12:00:00Z', 'TENTATIVE') },
        { key: 'semi', window: windowOf('2027-12-27T10:00:00Z', '2027-12-29T12:00:00Z', 'TENTATIVE') },
      ]);
      const { sportEvents } = integrationSportEventServices(getAppPrisma());
      return recordStatements(() => sportEvents.importProviderSeason({
        sportLeagueId: league.id, sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, sportLeagueProviderMappingId, providerEvents: [{ ...seasonSlate(plays), externalId: `ncaaf-cfp-${randomUUID()}` }],
      }));
    };

    const few = await importInto([kickoff('2027-12-18T17:00:00Z'), kickoff('2027-12-28T20:00:00Z')]);
    const many = await importInto(Array.from({ length: 12 }, (_, index) => kickoff(`2027-12-${index < 6 ? '18' : '28'}T${String(10 + index).padStart(2, '0')}:00:00Z`)));

    // One read of the Season's slots, the event in one insert, and the slot links, dates and
    // confirmed windows in one transaction: the two slots' date updates and one window update.
    expect(many.result.created).toHaveLength(1);
    expect(statementCounts(many.statements)).toEqual(statementCounts(few.statements));
  });
});

/** Confirms `gameIds` on the Season slot, as a root admin's confirmation writes them (#2349). */
async function confirmGames(sportLeagueId: string, sportLeagueProviderMappingId: string, seasonSlotId: string | undefined, gameIds: readonly string[]) {
  await getPrisma().sportLeagueSeasonCompetitionSlotGameProviderMapping.createMany({
    data: gameIds.map((externalId) => ({ sportLeagueId, sportLeagueProviderMappingId, sportLeagueSeasonCompetitionSlotId: seasonSlotId ?? '', externalId })),
  });
}

/** Each confirmed game of the league as [its slot, its id], by id. */
const confirmedIn = async (sportLeagueId: string) => (await getPrisma().sportLeagueSeasonCompetitionSlotGameProviderMapping.findMany({
  where: { sportLeagueId },
  select: { sportLeagueSeasonCompetitionSlotId: true, externalId: true },
  orderBy: { externalId: 'asc' },
})).map((row) => [row.sportLeagueSeasonCompetitionSlotId, row.externalId]);

describe('The events sync places a game with no code only on the slot a root admin confirmed it on, never by its date (#2349)', () => {
  const slotOf = (id: string | undefined) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id } });
  const findingsOf = (sportLeagueId: string) => getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId }, orderBy: { kind: 'asc' } });
  const bowlsAndPlayoff = () => windowedLeague([
    { key: 'quarterfinal', window: windowOf('2027-12-30T10:00:00Z', '2028-01-02T12:00:00Z', 'CONFIRMED'), competitionCode: 'CFP' },
    { key: 'bowls', window: windowOf('2027-12-13T10:00:00Z', '2028-01-26T12:00:00Z', 'TENTATIVE'), restOfPhase: true, competitionCode: 'BOWLS' },
  ]);

  it('leaves a conference title game and an Army-Navy game in the title weekend\'s window unplaced, with an open finding, until the title game is confirmed, then places that alone', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await windowedLeague([
      { key: 'titles', window: windowOf('2027-12-03T10:00:00Z', '2027-12-12T12:00:00Z', 'TENTATIVE'), restOfPhase: true, competitionCode: 'CONFERENCE_CHAMPIONSHIPS' },
    ]);
    const sync = buildSync({ events: [seasonSlate([
      kickoff('2027-12-04T21:00:00Z', ['sec-1', 'sec-2'], ['sec-title']),
      kickoff('2027-12-11T20:00:00Z', ['army', 'navy'], ['army-navy']),
    ])] });

    await runSync(sync, league.id);
    expect(await eventsWithSlots(league.id)).toEqual([]);
    expect(await slotOf(slotIds.get('titles'))).toMatchObject({ startsAt: null, endsAt: null, windowStatus: 'TENTATIVE' });
    // The title weekend is placed by confirmed games, never by its window, so it needs no dates (#2771).
    expect((await findingsOf(league.id)).map((finding) => [finding.kind, finding.status])).toEqual([
      [ProviderSyncFindingKind.GAMES_UNPLACED, ProviderSyncFindingStatus.OPEN],
    ]);

    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('titles'), ['sec-title']);
    await runSync(sync, league.id);

    expect((await eventsWithSlots(league.id)).map((event) => event.slotIds)).toEqual([[slotIds.get('titles')]]);
    expect(await slotOf(slotIds.get('titles'))).toMatchObject({ startsAt: new Date('2027-12-04T21:00:00Z'), endsAt: new Date('2027-12-04T21:00:00Z') });
    // Army-Navy is still in no slot.
    expect((await findingsOf(league.id)).filter((finding) => finding.kind === ProviderSyncFindingKind.GAMES_UNPLACED).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.OPEN]);
    expect(await confirmedIn(league.id)).toEqual([[slotIds.get('titles'), 'sec-title']]);
  });

  it('raises no SLOT_DATES_NEEDED for bowl and title-game slots placed by confirmed games, which take no window, and names only a date-window slot with none (#2771)', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await windowedLeague([
      { key: 'titles', window: undefined, restOfPhase: true, competitionCode: 'CONFERENCE_CHAMPIONSHIPS' },
      { key: 'bowls', window: undefined, restOfPhase: true, competitionCode: 'BOWLS' },
      { key: 'quarterfinal', window: windowOf('2027-12-30T10:00:00Z', '2028-01-02T12:00:00Z', 'CONFIRMED'), competitionCode: 'CFP' },
      { key: 'final', window: undefined, competitionCode: 'CFP' },
    ]);
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('titles'), ['sec-title']);
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('bowls'), ['bowl-1']);
    const sync = buildSync({ events: [seasonSlate([
      kickoff('2027-12-04T21:00:00Z', ['sec-1', 'sec-2'], ['sec-title']),
      kickoff('2027-12-20T20:00:00Z', ['bowl-a', 'bowl-b'], ['bowl-1']),
    ])] });

    await runSync(sync, league.id);

    expect((await findingsOf(league.id)).filter((finding) => finding.kind === ProviderSyncFindingKind.SLOT_DATES_NEEDED).map((finding) => [finding.status, finding.seasonSlotId]))
      .toEqual([[ProviderSyncFindingStatus.OPEN, slotIds.get('final')]]);
  });

  it('reads a slot placed by confirmed games from the sync slot list as not placed by window and with no window, though its row holds window dates, and a date-window slot with its window (#2771)', async () => {
    const { seasonId, sportLeagueProviderMappingId, slotIds } = await windowedLeague([
      { key: 'bowls', window: windowOf('2027-12-13T10:00:00Z', '2028-01-26T12:00:00Z', 'TENTATIVE'), restOfPhase: true, competitionCode: 'BOWLS' },
      { key: 'quarterfinal', window: windowOf('2027-12-30T10:00:00Z', '2028-01-02T12:00:00Z', 'CONFIRMED'), competitionCode: 'CFP' },
    ]);

    const slots = await integrationAdapters().syncSlots.findSyncSlots(seasonId, sportLeagueProviderMappingId);

    const slotFor = (key: string) => expectDefined(slots.find((slot) => slot.seasonSlotId === slotIds.get(key)));
    expect(slotFor('bowls')).toMatchObject({ placedByWindow: false, restOfPhase: true, window: null });
    expect(slotFor('quarterfinal')).toMatchObject({ placedByWindow: true, restOfPhase: false, window: { startsAt: new Date('2027-12-30T10:00:00Z'), endsAt: new Date('2028-01-02T12:00:00Z'), status: 'CONFIRMED' } });
  });

  it('places a feed week a slot maps on its week slot, and a feed week no slot maps as a game with no place: a confirmed week-15 title game on its slot, an unconfirmed week-16 Army-Navy game unplaced, never an unmapped value (#2165)', async () => {
    const { league, seasonId, sportLeagueProviderMappingId, slotIds } = await windowedLeague([
      { key: 'titles', window: windowOf('2027-12-03T10:00:00Z', '2027-12-12T12:00:00Z', 'TENTATIVE'), restOfPhase: true, competitionCode: 'CONFERENCE_CHAMPIONSHIPS' },
    ]);
    const [week14] = await syncSlotsFor(getPrisma(), { sportLeagueId: league.id, sportLeagueProviderMappingId, place: seasonPlace(ProviderSeasonType.WHOLE_SEASON, 14), seasonIds: [seasonId], weekNumber: 14 });
    // The regular season an event per week, as the reference data groups it.
    await getPrisma().sportLeagueCompetition.updateMany({ where: { sportLeagueId: league.id, leaguePhase: 'REGULAR' }, data: { eventGrouping: EventGrouping.EVENT_PER_SLOT } });
    const feedWeek = (week: number, iso: string, teams: readonly string[], gameId: string) => ({ ...kickoff(iso, teams, [gameId]), place: seasonPlace(ProviderSeasonType.WHOLE_SEASON, week) });
    const sync = buildSync({ events: [seasonSlate([
      feedWeek(14, '2027-11-27T17:00:00Z', ['ohio-state', 'michigan'], 'the-game'),
      feedWeek(15, '2027-12-04T21:00:00Z', ['sec-1', 'sec-2'], 'sec-title'),
      feedWeek(16, '2027-12-11T20:00:00Z', ['army', 'navy'], 'army-navy'),
    ])] });
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('titles'), ['sec-title']);

    await runSync(sync, league.id);

    expect(new Set((await eventsWithSlots(league.id)).map((event) => event.slotIds.join()))).toEqual(new Set([week14, slotIds.get('titles')]));
    expect(await slotOf(week14)).toMatchObject({ startsAt: new Date('2027-11-27T17:00:00Z'), endsAt: new Date('2027-11-27T17:00:00Z') });
    expect((await findingsOf(league.id)).map((finding) => finding.kind)).not.toContain(ProviderSyncFindingKind.SLOT_VALUE_UNMAPPED);
    expect((await findingsOf(league.id)).filter((finding) => finding.kind === ProviderSyncFindingKind.GAMES_UNPLACED).map((finding) => finding.status)).toEqual([ProviderSyncFindingStatus.OPEN]);
  });

  it('makes the confirmed bowls an event of their own beside the CFP event, dated by the bowls alone, and the CFP event never takes the bowls slot', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await bowlsAndPlayoff();
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('bowls'), ['early-bowl', 'new-year-bowl']);
    const sync = buildSync({ events: [seasonSlate([
      kickoff('2027-12-20T17:00:00Z', undefined, ['early-bowl']),
      kickoff('2027-12-31T17:00:00Z', ['bowl-c', 'bowl-d'], ['new-year-bowl']),
      kickoff('2027-12-31T21:00:00Z', ['seed-1', 'seed-4'], ['quarterfinal']),
    ])] });
    await runSync(sync, league.id);
    await placeSeeds(league.id, ['seed-1', 'seed-4'], slotIds.get('quarterfinal'));

    await runSync(sync, league.id);

    expect((await eventsWithSlots(league.id)).map((event) => event.slotIds.join(',')).sort()).toEqual([slotIds.get('bowls'), slotIds.get('quarterfinal')].map(String).sort());
    expect(await slotOf(slotIds.get('quarterfinal'))).toMatchObject({ startsAt: new Date('2027-12-31T21:00:00Z'), endsAt: new Date('2027-12-31T21:00:00Z') });
    // The bowls are dated by their confirmed games; their window, which places nothing, is left as it was (#2771).
    expect(await slotOf(slotIds.get('bowls'))).toMatchObject({ startsAt: new Date('2027-12-20T17:00:00Z'), endsAt: new Date('2027-12-31T17:00:00Z'), windowStatus: 'TENTATIVE' });
  });

  it('never gives one event slots of two competitions, though one provider event\'s games reach both, so any of an event\'s slots names its competition for its feed scope', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await bowlsAndPlayoff();
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('bowls'), ['early-bowl']);
    const sync = buildSync({ events: [seasonSlate([kickoff('2027-12-20T17:00:00Z', undefined, ['early-bowl']), kickoff('2027-12-31T21:00:00Z', ['seed-1', 'seed-4'], ['quarterfinal'])])] });

    await runSync(sync, league.id);
    await placeSeeds(league.id, ['seed-1', 'seed-4'], slotIds.get('quarterfinal'));
    await runSync(sync, league.id);

    const events = await getPrisma().sportEvent.findMany({
      where: { sportLeagueId: league.id },
      select: { slots: { select: { seasonSlot: { select: { seasonCompetition: { select: { competition: { select: { code: true } } } } } } } } },
    });
    const competitionsPerEvent = events.map((event) => [...new Set(event.slots.map((slot) => slot.seasonSlot.seasonCompetition.competition.code))]);
    expect(competitionsPerEvent.map((codes) => codes.join(',')).sort((a, b) => a.localeCompare(b))).toEqual(['BOWLS', 'CFP']);
  });

  it('places a CFP game synced before its seats are set in no slot, so Bowl Games never takes it, then in its round once both teams are on the CFP field', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await bowlsAndPlayoff();
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('bowls'), ['early-bowl']);
    const sync = buildSync({ events: [seasonSlate([kickoff('2027-12-20T17:00:00Z', undefined, ['early-bowl']), kickoff('2027-12-31T21:00:00Z', ['seed-1', 'seed-4'], ['quarterfinal'])])] });

    await runSync(sync, league.id);
    expect(await slotOf(slotIds.get('bowls'))).toMatchObject({ startsAt: new Date('2027-12-20T17:00:00Z'), endsAt: new Date('2027-12-20T17:00:00Z') });
    expect(await slotOf(slotIds.get('quarterfinal'))).toMatchObject({ startsAt: null, endsAt: null });

    await placeSeeds(league.id, ['seed-1', 'seed-4'], slotIds.get('quarterfinal'));
    await runSync(sync, league.id);

    expect(await slotOf(slotIds.get('bowls'))).toMatchObject({ startsAt: new Date('2027-12-20T17:00:00Z'), endsAt: new Date('2027-12-20T17:00:00Z') });
    expect(await slotOf(slotIds.get('quarterfinal'))).toMatchObject({ startsAt: new Date('2027-12-31T21:00:00Z') });
    expect(await confirmedIn(league.id)).toEqual([[slotIds.get('bowls'), 'early-bowl']]);
  });

  it('writes no placement of its own and never moves a confirmed game: a bowl confirmed by mistake on a game the CFP later seats stays on the bowls, with a WARNING naming the game', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await bowlsAndPlayoff();
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('bowls'), ['early-bowl', 'quarterfinal']);
    const sync = buildSync({ events: [seasonSlate([
      kickoff('2027-12-20T17:00:00Z', undefined, ['early-bowl']),
      kickoff('2027-12-31T21:00:00Z', ['seed-1', 'seed-4'], ['quarterfinal']),
      kickoff('2027-12-22T17:00:00Z', ['bowl-e', 'bowl-f'], ['unconfirmed-bowl']),
    ])] });
    await runSync(sync, league.id);
    await placeSeeds(league.id, ['seed-1', 'seed-4'], slotIds.get('quarterfinal'));

    await runSync(sync, league.id);
    await runSync(sync, league.id);

    expect(await confirmedIn(league.id)).toEqual([[slotIds.get('bowls'), 'early-bowl'], [slotIds.get('bowls'), 'quarterfinal']]);
    expect(await slotOf(slotIds.get('bowls'))).toMatchObject({ startsAt: new Date('2027-12-20T17:00:00Z'), endsAt: new Date('2027-12-31T21:00:00Z') });
    const conflicts = (await findingsOf(league.id)).filter((finding) => finding.kind === ProviderSyncFindingKind.GAME_PLACEMENT_CONFLICT);
    expect(conflicts.map((finding) => [finding.severity, finding.providerValue, finding.status])).toEqual([[ProviderSyncFindingSeverity.WARNING, 'quarterfinal', ProviderSyncFindingStatus.OPEN]]);
  });

  it('places any number of confirmed games in the same number of statements', async () => {
    const importInto = async (kickoffs: ReturnType<typeof kickoff>[]) => {
      const plays = kickoffs.map((play) => ({ ...play, gameIds: [randomUUID()] }));
      const { league, seasonId, sportLeagueProviderMappingId, slotIds } = await bowlsAndPlayoff();
      await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('bowls'), plays.flatMap((play) => play.gameIds));
      const { sportEvents } = integrationSportEventServices(getAppPrisma());
      return recordStatements(() => sportEvents.importProviderSeason({
        sportLeagueId: league.id, sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, sportLeagueProviderMappingId, providerEvents: [{ ...seasonSlate(plays), externalId: `ncaaf-${randomUUID()}` }],
      }));
    };

    const few = await importInto([kickoff('2027-12-20T17:00:00Z'), kickoff('2027-12-31T20:00:00Z')]);
    const many = await importInto(Array.from({ length: 12 }, (_, index) => kickoff(`2027-12-${index < 6 ? '20' : '31'}T${String(10 + index).padStart(2, '0')}:00:00Z`)));

    expect(many.result.created).toHaveLength(2);
    expect(statementCounts(many.statements)).toEqual(statementCounts(few.statements));
  });
});

describe('The events sync places only a conference\'s teams in its conference\'s competition (#2052)', () => {
  /**
   * A league with two conference tournaments in its POSTSEASON_CONFERENCE phase, each a
   * rest-of-phase slot over the same week, and teams holding those conferences this Season by
   * their BALLDONTLIE feed ids.
   */
  async function conferenceTournaments(teamsOf: Record<'ACC' | 'SEC', readonly string[]>, restOfPhase = true) {
    const prisma = getPrisma();
    const window = windowOf('2027-03-10T10:00:00Z', '2027-03-16T12:00:00Z', 'TENTATIVE');
    const fixture = await windowedLeague([
      { key: 'ACC', window, restOfPhase, competitionCode: 'ACC_TOURNAMENT', competitionPhase: 'POSTSEASON_CONFERENCE' },
      { key: 'SEC', window, restOfPhase, competitionCode: 'SEC_TOURNAMENT', competitionPhase: 'POSTSEASON_CONFERENCE' },
    ]);
    const sportLeagueId = fixture.league.id;
    for (const [index, code] of (['ACC', 'SEC'] as const).entries()) {
      const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId, code, name: `${code} name`, description: `The ${code}, a test conference.`, displayOrder: index + 1 } });
      await prisma.sportLeagueCompetition.update({ where: { sportLeagueId_code: { sportLeagueId, code: `${code}_TOURNAMENT` } }, data: { conferenceId: conference.id } });
      for (const externalId of teamsOf[code]) {
        const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Team ${externalId}`, participantType: 'TEAM' } });
        await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId } });
        await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId, sportLeagueSeasonId: fixture.seasonId, participantId: team.id, conferenceId: conference.id } });
      }
    }
    return fixture;
  }
  const slotOf = (id: string | undefined) => getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id } });

  it('places each confirmed game in its tournament when both its teams hold the tournament\'s conference, and leaves one confirmed there with another conference\'s team unplaced as an INFO finding', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await conferenceTournaments({ ACC: ['duke', 'unc'], SEC: ['auburn', 'florida'] });
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('ACC'), ['acc-game', 'cross-game']);
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('SEC'), ['sec-game']);

    await runSync(buildSync({ events: [seasonSlate([
      kickoff('2027-03-12T23:00:00Z', ['duke', 'unc'], ['acc-game']),
      kickoff('2027-03-13T01:00:00Z', ['auburn', 'florida'], ['sec-game']),
      kickoff('2027-03-13T17:00:00Z', ['duke', 'florida'], ['cross-game']),
    ])] }), league.id);

    expect(await slotOf(slotIds.get('ACC'))).toMatchObject({ startsAt: new Date('2027-03-12T23:00:00Z'), endsAt: new Date('2027-03-12T23:00:00Z') });
    expect(await slotOf(slotIds.get('SEC'))).toMatchObject({ startsAt: new Date('2027-03-13T01:00:00Z'), endsAt: new Date('2027-03-13T01:00:00Z') });
    const findings = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id }, select: { kind: true, severity: true } });
    expect(findings).toEqual([{ kind: ProviderSyncFindingKind.GAMES_UNPLACED, severity: ProviderSyncFindingSeverity.INFO }]);
  });

  it('places a game in a conference tournament\'s windowed round by its seated teams alone, even with another tournament\'s round in the same days, and leaves a non-conference game in those days unplaced (#2155)', async () => {
    const { league, slotIds } = await conferenceTournaments({ ACC: ['duke', 'unc'], SEC: ['auburn', 'florida'] }, false);
    const sync = buildSync({ events: [seasonSlate([
      kickoff('2027-03-12T23:00:00Z', ['duke', 'unc'], ['acc-game']),
      kickoff('2027-03-13T01:00:00Z', ['auburn', 'florida'], ['sec-game']),
      kickoff('2027-03-13T17:00:00Z', ['duke', 'gonzaga'], ['non-conference-game']),
    ])] });
    await runSync(sync, league.id);
    // Before the seats are set, no game is placed: the window holds only the tournament's event.
    expect(await slotOf(slotIds.get('ACC'))).toMatchObject({ startsAt: null, endsAt: null });

    // The conference's teams are seated on each tournament's event, as a root admin seats them.
    for (const [key, feedIds] of [['ACC', ['duke', 'unc']], ['SEC', ['auburn', 'florida']]] as const) {
      const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.id, slots: { some: { sportLeagueSeasonCompetitionSlotId: slotIds.get(key) } } }, select: { id: true } });
      const teams = await getPrisma().sportLeagueParticipantProviderMapping.findMany({ where: { sportLeagueId: league.id, externalId: { in: [...feedIds] } }, select: { participantId: true } });
      await getPrisma().sportEventParticipant.createMany({ data: teams.map((team, index) => ({ sportEventId: event.id, participantId: team.participantId, seedNumber: index + 1 })) });
    }
    await runSync(sync, league.id);

    expect(await slotOf(slotIds.get('ACC'))).toMatchObject({ startsAt: new Date('2027-03-12T23:00:00Z'), endsAt: new Date('2027-03-12T23:00:00Z') });
    expect(await slotOf(slotIds.get('SEC'))).toMatchObject({ startsAt: new Date('2027-03-13T01:00:00Z'), endsAt: new Date('2027-03-13T01:00:00Z') });
    const unplaced = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.GAMES_UNPLACED, status: 'OPEN' }, select: { severity: true } });
    expect(unplaced).toHaveLength(1);
  });

  it('raises one SEASON_TEAMS_UNSOURCED warning for a Season whose slate and regular season name none of the listed teams, writing them no row, and resolves it on the sync whose regular-season read names one (#2907)', async () => {
    const prisma = getPrisma();
    const { league, seasonId } = await weekLeague();
    const team = (externalId: string): ProviderParticipant => ({ externalId, providerCode: SYNCED_PROVIDER_CODE, sport: Sport.FOOTBALL, name: `Team ${externalId}`, status: SportEventParticipantStatus.ACTIVE });
    const regularSeason: Array<{ providerGameId: string; startsAt: Date; completed: boolean; startsAtPrecision: StartPrecision; teams: readonly [string, string] }> = [];
    const sync = buildSync({ listSeasonEvents: async () => allReadSlate([]), listLeagueTeams: async () => allRead([team('folded-1'), team('folded-2')]), listRegularSeasonGames: async () => allRead(regularSeason), listTimedStarts: async () => [], readSeasonScheduleState: async () => null });
    const unsourced = () => prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.SEASON_TEAMS_UNSOURCED }, select: { severity: true, providerValue: true, status: true } });

    await runSync(sync, league.id);

    expect(await unsourced()).toEqual([{ severity: ProviderSyncFindingSeverity.WARNING, providerValue: '2027', status: ProviderSyncFindingStatus.OPEN }]);
    expect(await prisma.sportLeagueSeasonTeam.count({ where: { sportLeagueSeasonId: seasonId } })).toBe(0);

    regularSeason.push({ providerGameId: 'g1', startsAt: new Date('2027-01-10T18:00:00Z'), startsAtPrecision: StartPrecision.DATE_TIME, completed: true, teams: ['folded-1', 'other'] });
    await runSync(sync, league.id);

    expect((await unsourced()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
    expect(await prisma.sportLeagueSeasonTeam.findMany({ where: { sportLeagueSeasonId: seasonId }, select: { team: { select: { name: true } } } })).toEqual([{ team: { name: 'Team folded-1' } }]);
  });

  it('raises a CONFERENCE_TEAMS_MISSING warning about the slot of the tournament whose conference has no team this Season, and resolves it on the sync after a team holds that conference (#2686)', async () => {
    const prisma = getPrisma();
    const { league, seasonId, slotIds } = await conferenceTournaments({ ACC: ['duke', 'unc'], SEC: [] });
    const sync = buildSync({ events: [] });
    const missing = () => prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.CONFERENCE_TEAMS_MISSING }, select: { severity: true, seasonSlotId: true, providerValue: true, providerValueName: true, status: true } });

    await runSync(sync, league.id);
    await runSync(sync, league.id);
    expect(await missing()).toEqual([{ severity: ProviderSyncFindingSeverity.WARNING, seasonSlotId: slotIds.get('SEC'), providerValue: null, providerValueName: null, status: ProviderSyncFindingStatus.OPEN }]);

    const conference = await prisma.sportLeagueConference.findFirstOrThrow({ where: { sportLeagueId: league.id, code: 'SEC' } });
    const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId: league.id, name: 'Team auburn', participantType: 'TEAM' } });
    await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId: league.id, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId: 'auburn' } });
    await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId: league.id, sportLeagueSeasonId: seasonId, participantId: team.id, conferenceId: conference.id } });
    await runSync(sync, league.id);

    expect((await missing()).map((row) => row.status)).toEqual([ProviderSyncFindingStatus.RESOLVED]);
  });

  /** Seats each tournament's conference teams on its event, as a root admin seats them. */
  async function seat(sportLeagueId: string, slotIds: Map<string, string>, teamsOf: ReadonlyArray<readonly ['ACC' | 'SEC', readonly string[]]>) {
    for (const [key, feedIds] of teamsOf) {
      const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId, slots: { some: { sportLeagueSeasonCompetitionSlotId: slotIds.get(key) } } }, select: { id: true } });
      const teams = await getPrisma().sportLeagueParticipantProviderMapping.findMany({ where: { sportLeagueId, externalId: { in: [...feedIds] } }, select: { participantId: true } });
      await getPrisma().sportEventParticipant.createMany({ data: teams.map((team, index) => ({ sportEventId: event.id, participantId: team.participantId, seedNumber: index + 1 })) });
    }
  }

  it('raises no GAMES_UNPLACED for a game in a tournament\'s days between two teams of a conference with no tournament here, another conference\'s tournament game (#2155)', async () => {
    const { league, slotIds } = await conferenceTournaments({ ACC: ['duke', 'unc'], SEC: ['auburn', 'florida'] }, false);
    const sync = buildSync({ events: [seasonSlate([
      kickoff('2027-03-12T23:00:00Z', ['duke', 'unc'], ['acc-game']),
      kickoff('2027-03-12T20:00:00Z', ['san-diego-state', 'utah-state'], ['mountain-west-game']),
    ])] });
    await runSync(sync, league.id);
    await seat(league.id, slotIds, [['ACC', ['duke', 'unc']]]);
    // The first sync, before the seats, rightly found the ACC game unplaced; the sync after them is the one read.
    await getPrisma().providerSyncFinding.deleteMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.GAMES_UNPLACED } });

    await runSync(sync, league.id);

    expect(await slotOf(slotIds.get('ACC'))).toMatchObject({ startsAt: new Date('2027-03-12T23:00:00Z'), endsAt: new Date('2027-03-12T23:00:00Z') });
    await expect(getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncFindingKind.GAMES_UNPLACED } })).resolves.toEqual([]);
  });

  it('places no NCAA Tournament game read from the feed\'s games on a conference tournament\'s round, though both its teams are seated there: every conference window ends before the First Four (#2155)', async () => {
    const { league, slotIds } = await conferenceTournaments({ ACC: ['duke', 'unc'], SEC: [] }, false);
    const sync = buildSync({ events: [seasonSlate([
      kickoff('2027-03-12T23:00:00Z', ['duke', 'unc'], ['acc-game']),
      // A First Four game the day after the conference windows end, between the same seated teams.
      kickoff('2027-03-17T23:40:00Z', ['duke', 'unc'], ['first-four-game']),
    ])] });
    await runSync(sync, league.id);
    await seat(league.id, slotIds, [['ACC', ['duke', 'unc']]]);

    await runSync(sync, league.id);

    expect(await slotOf(slotIds.get('ACC'))).toMatchObject({ startsAt: new Date('2027-03-12T23:00:00Z'), endsAt: new Date('2027-03-12T23:00:00Z') });
  });

  it('reads a tournament event\'s games by the span of its windowed rounds, and the Season\'s slate by the span of all of them (#2155)', async () => {
    const { league, sportLeagueProviderMappingId, slotIds } = await conferenceTournaments({ ACC: ['duke', 'unc'], SEC: [] }, false);
    await runSync(buildSync({ events: [seasonSlate([kickoff('2027-03-12T23:00:00Z', ['duke', 'unc'], ['acc-game'])])] }), league.id);
    const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.id, slots: { some: { sportLeagueSeasonCompetitionSlotId: slotIds.get('ACC') } } }, select: { id: true } });
    const span = { startsAt: new Date('2027-03-10T10:00:00Z'), endsAt: new Date('2027-03-16T12:00:00Z') };

    const scope = await integrationOwners().events.sportEvents.findFeedScope(event.id, ProviderCode.BALLDONTLIE, ProviderSyncKind.EVENTS);

    expect(scope?.dateWindow).toEqual({ span });
    await expect(integrationAdapters(getAppPrisma()).sportLeagueSeasons.findDateWindowSpan(sportLeagueProviderMappingId, '2027')).resolves.toEqual(span);
    await expect(integrationAdapters(getAppPrisma()).sportLeagueSeasons.findDateWindowSpan(sportLeagueProviderMappingId, '1999')).resolves.toBeNull();
  });

  it('answers a date window with no span for an event whose windowed rounds have no window yet, so its games are not asked for by date', async () => {
    const { league, slotIds } = await conferenceTournaments({ ACC: ['duke', 'unc'], SEC: [] }, false);
    await runSync(buildSync({ events: [seasonSlate([kickoff('2027-03-12T23:00:00Z', ['duke', 'unc'], ['acc-game'])])] }), league.id);
    const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.id, slots: { some: { sportLeagueSeasonCompetitionSlotId: slotIds.get('ACC') } } }, select: { id: true } });
    await getPrisma().sportLeagueSeasonCompetitionSlot.updateMany({ where: { eventSlot: { sportEventId: event.id } }, data: { windowStartsAt: null, windowEndsAt: null, windowStatus: null } });

    const scope = await integrationOwners().events.sportEvents.findFeedScope(event.id, ProviderCode.BALLDONTLIE, ProviderSyncKind.EVENTS);

    expect(scope).toMatchObject({ dateWindow: { span: null }, windows: [] });
  });

  it('places any number of confirmed conference games in the same number of statements', async () => {
    const importInto = async (games: number) => {
      const teams = Array.from({ length: games * 2 }, (_, index) => `acc-${String(index)}`);
      const { league, seasonId, sportLeagueProviderMappingId, slotIds } = await conferenceTournaments({ ACC: teams, SEC: [] });
      const plays = Array.from({ length: games }, (_, index) => ({ ...kickoff(`2027-03-12T${String(10 + index).padStart(2, '0')}:00:00Z`, [teams[2 * index], teams[2 * index + 1]]), gameIds: [randomUUID()] }));
      await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('ACC'), plays.flatMap((play) => play.gameIds));
      const { sportEvents } = integrationSportEventServices(getAppPrisma());
      return recordStatements(() => sportEvents.importProviderSeason({
        sportLeagueId: league.id, sportLeagueSeasonId: seasonId, providerCode: ProviderCode.BALLDONTLIE, sportLeagueProviderMappingId, providerEvents: [{ ...seasonSlate(plays), externalId: `ncaab-${randomUUID()}` }],
      }));
    };

    const few = await importInto(2);
    const many = await importInto(12);

    expect(statementCounts(many.statements)).toEqual(statementCounts(few.statements));
  });
});

/** The Season's feed as the root admin routes read it from the provider now: whatever the test sets. */
class SeasonFeedProvider implements SportDataProvider {
  readonly providerCode = SYNCED_PROVIDER_CODE;
  readonly providerName = 'BALLDONTLIE';
  events: SportEvent[] = [];

  hasReaderFor(): boolean {
    return true;
  }

  async getUpcomingEvents(): Promise<ProviderSeasonEvents> {
    return allReadSlate(this.events);
  }

  async getEventDetails(): Promise<SportEventDetail | null> {
    return null;
  }

  async getLiveScores(eventId: string): Promise<ProviderLiveScores> {
    return { category: 'GOLF', notStartedExternalIds: [], failedRows: [], externalEventId: eventId, rounds: [] };
  }
}

describe('A root admin confirms a Season slot\'s games through the API, and the syncs place exactly those (#2349)', () => {
  const feed = new SeasonFeedProvider();
  beforeAll(() => getProviderRegistry().register(feed));

  /** Sets the provider's feed to the season's slate of `plays`, as the college football adapter sends it. */
  const feedOf = (plays: ReturnType<typeof kickoff>[]) => {
    const slate = seasonSlate(plays);
    feed.events = [{ ...feedSlate(slate), providerCode: SYNCED_PROVIDER_CODE, sport: Sport.FOOTBALL, providerLeagueCode: 'ncaaf', venue: undefined, location: undefined, end: slate.end ?? undefined }];
    return slate;
  };
  const titleWeekend = () => windowedLeague([
    { key: 'titles', window: windowOf('2027-12-03T10:00:00Z', '2027-12-12T12:00:00Z', 'TENTATIVE'), restOfPhase: true, competitionCode: 'CONFERENCE_CHAMPIONSHIPS' },
    { key: 'quarterfinal', window: windowOf('2027-12-30T10:00:00Z', '2028-01-02T12:00:00Z', 'CONFIRMED'), competitionCode: 'CFP' },
  ]);
  const put = (seasonSlotId: string | undefined, gameIds: readonly string[], viewer: TestUserResult) =>
    getApp().inject({ method: 'PUT', url: `/api/v1/events/season-slots/${seasonSlotId ?? ''}/games`, headers: viewer.headers, payload: { gameIds } });
  const game = (id: string, home: string, away: string) => ({ games: [{ providerGameId: id, gameNumber: 1 }], teams: { homeExternalId: home, awayExternalId: away }, scheduledAt: timed(new Date('2027-12-04T21:00:00Z')) });
  const team = (externalId: string) => ({ externalId, providerCode: SYNCED_PROVIDER_CODE, sport: Sport.FOOTBALL, name: `Team ${externalId}`, status: SportEventParticipantStatus.ACTIVE });

  it('lists the Season\'s feed games with no code, proposing those in the slot\'s window, confirms the one listed, and the events sync then the field sync hand the slot\'s event exactly that game', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { league, slotIds } = await titleWeekend();
    const slate = feedOf([
      kickoff('2027-12-04T21:00:00Z', ['sec-1', 'sec-2'], ['sec-title']),
      kickoff('2027-12-11T20:00:00Z', ['army', 'navy'], ['army-navy']),
      kickoff('2027-12-31T21:00:00Z', ['seed-1', 'seed-4'], ['quarterfinal']),
    ]);

    const read = await get(`/api/v1/events/season-slots/${slotIds.get('titles') ?? ''}/games`, rootAdmin);
    expect(read.statusCode).toBe(200);
    const listed = SeasonSlotGamesResponseSchema.parse(read.json()).slot;
    expect([listed.confirmable, listed.editable]).toEqual([true, true]);
    expect(listed.games.map((each) => [each.gameId, each.proposed, each.seasonSlotId])).toEqual([['sec-title', true, null], ['army-navy', true, null], ['quarterfinal', false, null]]);

    const confirmed = okBody(await put(slotIds.get('titles'), ['sec-title'], rootAdmin), SeasonSlotGamesResponseSchema).slot;
    expect(confirmed.games.filter((each) => each.seasonSlotId !== null).map((each) => [each.gameId, each.seasonSlotId])).toEqual([['sec-title', slotIds.get('titles')]]);
    expect(listed.findings).toEqual([]);
    await runSync(buildSync({ events: [slate] }), league.id);
    // The sync leaves the game no slot holds unplaced: the slot's games read shows that finding (#2375).
    const afterSync = SeasonSlotGamesResponseSchema.parse((await get(`/api/v1/events/season-slots/${slotIds.get('titles') ?? ''}/games`, rootAdmin)).json()).slot;
    expect(afterSync.findings.map((finding) => [finding.kind, finding.status])).toEqual([['GAMES_UNPLACED', 'OPEN']]);
    const event = await getPrisma().sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.id, slots: { some: { sportLeagueSeasonCompetitionSlotId: slotIds.get('titles') } } }, select: { id: true } });
    const persistence = calledVia(new IngestionPersistence(integrationAdapters(getAppPrisma()), testDomainEvents({ queue: integrationBackgroundJobs().queue }), () => new Date()), viaFieldSyncUnit);
    const { games } = await persistence.persistEventDetailWithDiagnostics({
      failedRows: [], unreadGames: [],
      ...feedSlate(slate), providerCode: SYNCED_PROVIDER_CODE, sport: Sport.FOOTBALL, venue: undefined, location: undefined, end: undefined,
      participants: ['sec-1', 'sec-2', 'army', 'navy', 'seed-1', 'seed-4'].map(team),
      games: [game('sec-title', 'sec-1', 'sec-2'), game('army-navy', 'army', 'navy'), game('quarterfinal', 'seed-1', 'seed-4')],
    }, { sportEventId: event.id, providerRowId: PROVIDER_ROW_ID });

    // The games the field sync hands its event's slate, in the same unit of work (#3061).
    expect((games ?? []).map((each) => each.games[0].providerGameId)).toEqual(['sec-title']);
  });

  it('refuses a game that is not one of the Season\'s feed games with no code (422), and a slot placed by seats rather than confirmation (409), changing nothing', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { league, slotIds } = await titleWeekend();
    feedOf([kickoff('2027-12-04T21:00:00Z', ['sec-1', 'sec-2'], ['sec-title'])]);

    const unknown = await put(slotIds.get('titles'), ['sec-title', 'not-a-game'], rootAdmin);
    const seated = await put(slotIds.get('quarterfinal'), ['sec-title'], rootAdmin);

    expect([unknown.statusCode, unknown.json<{ error: { code: string } }>().error.code]).toEqual([422, 'SEASON_SLOT_GAME_NOT_IN_FEED']);
    expect([seated.statusCode, seated.json<{ error: { code: string } }>().error.code]).toEqual([422, 'SEASON_SLOT_TAKES_NO_CONFIRMED_GAMES']);
    expect(await confirmedIn(league.id)).toEqual([]);
  });

  it('refuses with 409 SPORT_EVENT_GAMES_LOCKED, changing nothing, a game that would leave a slot whose event is released', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    const { league, sportLeagueProviderMappingId, slotIds } = await windowedLeague([
      { key: 'titles', window: windowOf('2027-12-03T10:00:00Z', '2027-12-12T12:00:00Z', 'TENTATIVE'), restOfPhase: true, competitionCode: 'CONFERENCE_CHAMPIONSHIPS' },
      { key: 'bowls', window: windowOf('2027-12-13T10:00:00Z', '2028-01-26T12:00:00Z', 'TENTATIVE'), restOfPhase: true, competitionCode: 'BOWLS' },
    ]);
    const slate = feedOf([kickoff('2027-12-04T21:00:00Z', ['sec-1', 'sec-2'], ['sec-title'])]);
    await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('titles'), ['sec-title']);
    await runSync(buildSync({ events: [slate] }), league.id);
    await getPrisma().sportEvent.updateMany({ where: { sportLeagueId: league.id, slots: { some: { sportLeagueSeasonCompetitionSlotId: slotIds.get('titles') } } }, data: { status: SportEventStatus.SCHEDULED } });

    const moved = await put(slotIds.get('bowls'), ['sec-title'], rootAdmin);

    expect([moved.statusCode, moved.json<{ error: { code: string } }>().error.code]).toEqual([409, 'SPORT_EVENT_GAMES_LOCKED']);
    expect(await confirmedIn(league.id)).toEqual([[slotIds.get('titles'), 'sec-title']]);
  });

  it('confirms 20 games in the same statements as 2', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await expectSameStatementCount({
      seed: async (rows) => {
        const { slotIds } = await titleWeekend();
        const gameIds = Array.from({ length: rows }, () => randomUUID());
        feedOf(gameIds.map((gameId, index) => kickoff(`2027-12-04T${String(index).padStart(2, '0')}:00:00Z`, [`home-${gameId}`, `away-${gameId}`], [gameId])));
        return { seasonSlotId: slotIds.get('titles'), gameIds };
      },
      call: async ({ seasonSlotId, gameIds }) => okBody(await put(seasonSlotId, gameIds, rootAdmin), SeasonSlotGamesResponseSchema),
      rowsShown: (body) => body.slot.games.filter((each) => each.seasonSlotId !== null).length,
    });
  });

  it('GET a Season slot\'s games: the same statements for 2 feed games, each with its teams and the slot it is confirmed on, as for 20', async () => {
    const rootAdmin = await createTestUser({ isRootAdmin: true });
    await expectConstantQueries({
      route: 'GET /api/v1/events/season-slots/{seasonSlotId}/games',
      seed: async (rows) => {
        const { league, sportLeagueProviderMappingId, slotIds } = await titleWeekend();
        const gameIds = Array.from({ length: rows }, () => randomUUID());
        feedOf(gameIds.map((gameId, index) => kickoff(`2027-12-04T${String(index).padStart(2, '0')}:00:00Z`, [`home-${gameId}`, `away-${gameId}`], [gameId])));
        await confirmGames(league.id, sportLeagueProviderMappingId, slotIds.get('titles'), gameIds);
        return { seasonSlotId: slotIds.get('titles') ?? '' };
      },
      call: async ({ seasonSlotId }) => okBody(await get(`/api/v1/events/season-slots/${seasonSlotId}/games`, rootAdmin), SeasonSlotGamesResponseSchema),
      rowsShown: (body) => body.slot.games.filter((each) => each.seasonSlotId !== null).length,
    });
  });
});

describe('The events sync places a series playoffs\' games by the bracket match their two teams hold (#2182)', () => {
  /** A series game as the series adapters send it, on its Season's slate: the postseason with no round (#3214), its two teams by feed id. */
  const series = (teams: readonly [string, string], start: string, end = start) => ({ place: post(), startsAt: new Date(start), startsAtPrecision: StartPrecision.DATE_TIME, endsAt: new Date(end), endsAtPrecision: StartPrecision.DATE_TIME, teams });
  const slate = (plays: ReturnType<typeof series>[]) => {
    const starts = plays.map((each) => each.startsAt.getTime());
    const ends = plays.map((each) => each.endsAt.getTime());
    return { externalId: '2026', idKind: ProviderEventIdKind.SEASON_SLATE, name: 'NBA Playoffs', venue: null, location: null, startDate: new Date(Math.min(...starts)), end: { at: new Date(Math.max(...ends)), precision: StartPrecision.DATE_TIME }, providerSlots: plays };
  };

  /**
   * A league whose playoffs are POST:1 and POST:2 slots of one competition, with `matches` first-round
   * matches of seats in one league-wide seed group, and a team for each feed id in `teams`, mapped at
   * BALLDONTLIE. A seat's team is set by `seat`.
   */
  async function seriesLeague(matches: number, teams: readonly string[]) {
    const prisma = getPrisma();
    const fixture = await footballLeague([{ place: post(1) }, { place: post(2) }]);
    const sportLeagueId = fixture.league.id;
    const firstRoundId = fixture.slotIdOf(post(1)) ?? '';
    const firstRound = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({
      where: { id: firstRoundId },
      select: { sportLeagueCompetitionSlotId: true, sportLeagueSeasonCompetitionId: true, isTestData: true, definition: { select: { sportLeagueCompetitionId: true } } },
    });
    const competitionId = firstRound.definition.sportLeagueCompetitionId;
    const group = await prisma.sportLeagueCompetitionSeedGroup.create({
      data: { sportLeagueId, sportLeagueCompetitionId: competitionId, code: 'LEAGUE', name: 'Series League', description: 'The whole league, seeded as one.', orderIndex: 1, namedPerSeason: false },
    });
    const seatIds: string[] = [];
    for (let seed = 1; seed <= matches * 2; seed += 1) {
      const definitionSeat = await prisma.sportLeagueCompetitionSlotBracketSeat.create({
        data: { sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: firstRound.sportLeagueCompetitionSlotId, seedGroupId: group.id, seed, matchNumber: Math.ceil(seed / 2), startingSideNumber: 2 - (seed % 2) },
      });
      const seat = await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.create({
        data: {
          sportLeagueId, sportLeagueCompetitionId: competitionId, sportLeagueCompetitionSlotId: firstRound.sportLeagueCompetitionSlotId, sportLeagueSeasonCompetitionSlotId: firstRoundId, sportLeagueSeasonId: fixture.seasonId,
          sportLeagueSeasonCompetitionId: firstRound.sportLeagueSeasonCompetitionId, isTestData: firstRound.isTestData,
          definitionSeatId: definitionSeat.id, seedGroupId: group.id, seed, matchNumber: definitionSeat.matchNumber, startingSideNumber: definitionSeat.startingSideNumber,
        },
      });
      seatIds.push(seat.id);
    }
    const participantOf = new Map<string, string>();
    const seasonTeamOf = new Map<string, string>();
    // The Season's teams, each in its conference: the teams a root admin can seat (#2053).
    const conference = await prisma.sportLeagueConference.create({ data: { sportLeagueId, code: 'ALL', name: 'All teams', description: 'Every team of the test league.', displayOrder: 1 } });
    for (const externalId of teams) {
      const team = await prisma.sportLeagueParticipant.create({ data: { sportLeagueId, name: `Team ${externalId}`, participantType: 'TEAM' } });
      await prisma.sportLeagueParticipantProviderMapping.create({ data: { participantId: team.id, sportLeagueId, providerId: BALLDONTLIE_TEST_PROVIDER_ID, participantType: 'TEAM', externalId } });
      const seasonTeam = await prisma.sportLeagueSeasonTeam.create({ data: { sportLeagueId, sportLeagueSeasonId: fixture.seasonId, participantId: team.id, conferenceId: conference.id } });
      participantOf.set(externalId, team.id);
      seasonTeamOf.set(externalId, seasonTeam.id);
    }
    /** Seats each feed id's team in the seat of its seed, 1 first, as a root admin does from the published bracket. */
    const seat = async (bySeed: readonly string[]) => {
      for (const [index, externalId] of bySeed.entries()) {
        await prisma.sportLeagueSeasonCompetitionSlotBracketSeat.update({ where: { id: seatIds[index] }, data: { seasonTeamId: seasonTeamOf.get(externalId) ?? null } });
      }
    };
    return { ...fixture, sportLeagueId, seat, participantOf };
  }

  /** The Season slots the league's one event plays; none while it has no event. */
  const eventSlots = async (sportLeagueId: string) => (await eventsWithSlots(sportLeagueId)).flatMap((event) => event.slotIds);

  it('places a first-round series in the slot of the seats its teams hold, in either home and away order, and dates the slot from its series\' first game to its last', async () => {
    const league = await seriesLeague(2, ['1', '2', '3', '4']);
    await league.seat(['1', '4', '2', '3']);
    const sync = buildSync({ events: [slate([series(['4', '1'], '2027-04-18T19:00:00Z', '2027-04-28T23:00:00Z'), series(['2', '3'], '2027-04-19T19:00:00Z', '2027-05-01T23:00:00Z')])] });

    await runSync(sync, league.sportLeagueId);

    const firstRoundId = league.slotIdOf(post(1)) ?? '';
    expect(await eventSlots(league.sportLeagueId)).toEqual([firstRoundId, league.slotIdOf(post(2)) ?? ''].sort());
    await expect(getPrisma().sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: firstRoundId }, select: { startsAt: true, endsAt: true } }))
      .resolves.toEqual({ startsAt: new Date('2027-04-18T19:00:00Z'), endsAt: new Date('2027-05-01T23:00:00Z') });
  });

  it('makes no event while the seats are empty, then makes it and places round 1 on the sync after a root admin sets the Season\'s seats before any event exists', async () => {
    const league = await seriesLeague(1, ['1', '2']);
    const sync = buildSync({ events: [slate([series(['2', '1'], '2027-04-18T19:00:00Z')])] });

    await runSync(sync, league.sportLeagueId);
    expect(await eventSlots(league.sportLeagueId)).toEqual([]);

    // The Season route: no event plays the slot yet, so its choices are the Season's teams.
    const { seats } = integrationSportEventServices(getAppPrisma());
    const firstRoundId = league.slotIdOf(post(1)) ?? '';
    const open = await seats.seasonSlotSeats(firstRoundId);
    expect(open.editable).toBe(true);
    expect(new Set(open.teams.map((team) => team.participantId))).toEqual(new Set([league.participantOf.get('1'), league.participantOf.get('2')]));
    await asRootAdminRequest(() => seats.setSeasonSlotSeats(firstRoundId, open.seats.map((each) => ({ seatId: each.id, participantId: league.participantOf.get(String(each.seed)) ?? null, seedGroupId: null })), 'root-admin'));
    await runSync(sync, league.sportLeagueId);
    expect(await eventSlots(league.sportLeagueId)).toContain(league.slotIdOf(post(1)));
  });

  it('places a first-round series that starts in the last regular-season week in no week while its seats are empty, then in the first round once they are seated (#3214)', async () => {
    const league = await seriesLeague(1, ['1', '2']);
    // The regular season's first game on a Thursday: week 1 runs Monday 12 April to Monday 19 April, and the series starts that Saturday.
    const lastWeekId = await calendarWeekSlotFor(getPrisma(), {
      sportLeagueId: league.sportLeagueId, sportLeagueProviderMappingId: league.sportLeagueProviderMappingId, seasonId: league.seasonId, weekNumber: 1, firstGameAt: new Date('2027-04-15T23:00:00Z'),
    });
    const sync = buildSync({ events: [slate([series(['2', '1'], '2027-04-17T19:00:00Z', '2027-04-24T23:00:00Z')])] });

    await runSync(sync, league.sportLeagueId);
    const beforeSeats = await eventSlots(league.sportLeagueId);
    await league.seat(['1', '2']);
    await runSync(sync, league.sportLeagueId);

    expect({ beforeSeats, afterSeats: await eventSlots(league.sportLeagueId) })
      .toEqual({ beforeSeats: [], afterSeats: [league.slotIdOf(post(1)) ?? '', league.slotIdOf(post(2)) ?? ''].sort() });
    expect((await eventSlots(league.sportLeagueId)).includes(lastWeekId)).toBe(false);
  });

  it('leaves a second-round series unplaced until its teams hold a stored match of the second round, then places it there, never by counting rounds', async () => {
    const prisma = getPrisma();
    const league = await seriesLeague(2, ['1', '2', '3', '4']);
    await league.seat(['1', '4', '2', '3']);
    const roundOne = [series(['1', '4'], '2027-04-18T19:00:00Z', '2027-04-28T23:00:00Z'), series(['2', '3'], '2027-04-19T19:00:00Z', '2027-04-30T23:00:00Z')];
    const feed = { events: [slate(roundOne)] };
    const sync = buildSync(feed);
    await runSync(sync, league.sportLeagueId);
    const secondRoundId = league.slotIdOf(post(2)) ?? '';

    feed.events = [slate([...roundOne, series(['2', '1'], '2027-05-05T19:00:00Z', '2027-05-12T23:00:00Z')])];
    await runSync(sync, league.sportLeagueId);
    await expect(prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: secondRoundId }, select: { startsAt: true } })).resolves.toEqual({ startsAt: null });

    // The second round's match holds the first round's winners, as a bracket load writes it.
    const event = await prisma.sportEvent.findFirstOrThrow({ where: { sportLeagueId: league.sportLeagueId }, select: { id: true } });
    const round = await prisma.sportEventRound.findFirstOrThrow({ where: { sportEventId: event.id, eventSlot: { sportLeagueSeasonCompetitionSlotId: secondRoundId } }, select: { id: true, sportEventSlotId: true } });
    const winners = [];
    for (const externalId of ['1', '2']) {
      winners.push((await prisma.sportEventParticipant.create({ data: { sportEventId: event.id, participantId: league.participantOf.get(externalId) ?? '' } })).id);
    }
    await createMatchRow(prisma, {
      sportEventId: event.id, sportEventRoundId: round.id, sportEventSlotId: round.sportEventSlotId, matchNumber: 1, isNeutralSite: false,
      teams: [winners[0] ?? null, winners[1] ?? null],
    });
    await runSync(sync, league.sportLeagueId);

    await expect(prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: secondRoundId }, select: { startsAt: true, endsAt: true } }))
      .resolves.toEqual({ startsAt: new Date('2027-05-05T19:00:00Z'), endsAt: new Date('2027-05-12T23:00:00Z') });
  });

  it('places any number of series in the same number of statements', async () => {
    const run = async (matches: number) => {
      const teams = Array.from({ length: matches * 2 }, (_, index) => String(index + 1));
      const league = await seriesLeague(matches, teams);
      await league.seat(teams);
      const plays = Array.from({ length: matches }, (_, index) => series([teams[index * 2 + 1], teams[index * 2]], `2027-04-${String(18 + index)}T19:00:00Z`));
      const sync = buildSync({ events: [slate(plays)] });
      await runSync(sync, league.sportLeagueId);
      const { statements } = await recordStatements(() => runSync(sync, league.sportLeagueId));
      return statements.length;
    };

    expect(await run(4)).toBe(await run(2));
  });
});

describe('The events sync\'s findings name the Provider by its row', () => {
  it('raises SEASON_MISSING against the league\'s Provider row when its last mapped Season has ended, and still syncs', async () => {
    const prisma = getPrisma();
    const { league, seasonId } = await footballLeague([]);
    await prisma.sportLeagueSeason.update({ where: { id: seasonId }, data: { endsAt: new Date('2027-02-01T00:00:00Z') } });

    const outcome = await runSync(buildSync({ events: [] }), league.id);

    const provider = await prisma.provider.findFirstOrThrow({ where: { code: 'BALLDONTLIE' }, select: { id: true } });
    expect((await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((finding) => [finding.kind, finding.providerId]))
      .toEqual([[ProviderSyncFindingKind.SEASON_MISSING, provider.id]]);
    expect(outcome).toMatchObject({ changedCount: 0 });
  });
});

describe('The season types a league\'s games are read by follow its slot mappings (#2442)', () => {
  /** The games URLs BALLDONTLIE is asked for while the league's Season is read through the real adapter, each answered with no games. */
  async function gamesRequested(sportLeagueId: string): Promise<string[]> {
    const requests: string[] = [];
    const originalFetch = global.fetch;
    global.fetch = (input) => {
      requests.push(decodeURIComponent(String(input instanceof Request ? input.url : input)));
      return Promise.resolve(new Response(JSON.stringify({ data: [], meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } }));
    };
    try {
      const registry = new ProviderRegistry();
      registry.register(new BalldontlieAdapter({
        tuning: TEST_PROVIDER_CALL_TUNING,
        now: () => new Date(),
        apiKey: new Credential('test-api-key'),
      }));
      await integrationSeasonSchedule(getAppPrisma(), registry).listSeasonEvents(sportLeagueId, '2027');
    } finally {
      global.fetch = originalFetch;
    }
    return requests.map((url) => url.replace('https://api.balldontlie.io', ''));
  }

  it('a changed competition slot mapping changes the games requested, with no code change: the regular season while only a week is mapped, the postseason once that mapping names it, and both once both are mapped', async () => {
    const prisma = getPrisma();
    const { league, slotIdOf } = await footballLeague([{ place: reg(5) }]);
    expect(await gamesRequested(league.id)).toEqual(['/nfl/v1/games?seasons[]=2027&season_types[]=2&per_page=100']);

    const { sportLeagueCompetitionSlotId } = await prisma.sportLeagueSeasonCompetitionSlot.findUniqueOrThrow({ where: { id: slotIdOf(reg(5)) }, select: { sportLeagueCompetitionSlotId: true } });
    await prisma.sportLeagueCompetitionSlotProviderMapping.updateMany({ where: { sportLeagueCompetitionSlotId }, data: { providerSeasonType: ProviderSeasonType.POSTSEASON, providerPlace: 1 } });
    expect(await gamesRequested(league.id)).toEqual(['/nfl/v1/games?seasons[]=2027&season_types[]=3&per_page=100']);

    const { sportLeagueProviderMappingId } = await prisma.sportLeagueCompetitionSlotProviderMapping.findFirstOrThrow({ where: { sportLeagueCompetitionSlotId }, select: { sportLeagueProviderMappingId: true } });
    const [seasonId] = (await prisma.sportLeagueSeason.findMany({ where: { sportLeagueId: league.id }, select: { id: true } })).map((season) => season.id);
    await syncSlotsFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, place: reg(6), seasonIds: [seasonId] });
    expect(await gamesRequested(league.id)).toEqual(['/nfl/v1/games?seasons[]=2027&season_types[]=2&season_types[]=3&per_page=100']);
  });

  it('asks the provider for something for every reference league mapping: no league\'s endpoint takes a season-type filter its slot mappings leave empty, so none syncs no games without a word', async () => {
    const prisma = getPrisma();
    const mappings = await prisma.sportLeagueProviderMapping.findMany({
      where: { providerLeague: { provider: { code: ProviderCode.BALLDONTLIE } } },
      select: { id: true, providerLeague: { select: { code: true } }, sportLeague: { select: { sport: { select: { sport: true } } } } },
    });
    const adapter = new BalldontlieAdapter({ tuning: TEST_PROVIDER_CALL_TUNING, now: () => new Date(), apiKey: new Credential('test-api-key') });
    const requestsOf = async (mapping: (typeof mappings)[number]) => {
      const requests: string[] = [];
      const originalFetch = global.fetch;
      global.fetch = (input) => {
        requests.push(String(input instanceof Request ? input.url : input));
        return Promise.resolve(new Response(JSON.stringify({ data: [], meta: {} }), { status: 200, headers: { 'content-type': 'application/json' } }));
      };
      try {
        const seasonTypes = await integrationAdapters().providerDefinitionMappings.findSeasonTypes(mapping.id);
        // A read whose empty answer a league's schema refuses still asked: the asking is what is checked.
        await adapter.getUpcomingEvents(mapping.sportLeague.sport.sport, undefined, { providerLeague: balldontlieLeague(mapping.providerLeague.code), providerSeasonId: '2027', seasonTypes }).catch(() => undefined);
      } finally {
        global.fetch = originalFetch;
      }
      return requests.length;
    };

    const asked = [];
    for (const mapping of mappings) asked.push([mapping.providerLeague.code, await requestsOf(mapping) > 0]);

    expect(mappings.length).toBeGreaterThan(0);
    expect(asked.filter(([, any]) => !any)).toEqual([]);
  });

  it('asks a league with no season place mapping for its games unfiltered, once', async () => {
    const { league } = await windowedLeague([{ key: 'bowl', window: undefined }]);

    expect(await gamesRequested(league.id)).toEqual(['/ncaaf/v1/games?seasons[]=2027&per_page=100']);
  });
});

describe('The events sync reads only a league its provider reads (#2005)', () => {
  it('raises one PROVIDER_LEAGUE_UNKNOWN ERROR finding against the Provider row, and the failed run\'s SYNC_FAILED finding, reads nothing and answers not one Season done, when the mapping\'s provider league is switched off as the sync runs', async () => {
    const prisma = getPrisma();
    const { league } = await footballLeague([{ place: reg(5) }]);
    // The league's mapping names BALLDONTLIE's NFL league, whose row is switched off while the sync runs: the read finds it off.
    const requests: string[] = [];
    const originalFetch = global.fetch;
    global.fetch = (input) => { requests.push(String(input instanceof Request ? input.url : input)); return Promise.reject(new Error('no request expected')); };
    const restoreLeague = await switchOffMappedProviderLeague(league.id);
    try {
      const registry = new ProviderRegistry();
      registry.register(new BalldontlieAdapter({ tuning: TEST_PROVIDER_CALL_TUNING, now: () => new Date(), apiKey: new Credential('test-api-key') }));
      const sync = buildSync(integrationSeasonSchedule(getAppPrisma(), registry));

      // Not one Season was done: the answer names each as a failed item, which the runner ends FAILED.
      await expect(runSync(sync, league.id)).resolves.toMatchObject({ itemErrors: { done: 0, failed: [{ name: 'season', error: expect.stringContaining('reads no enabled league with the code') as unknown }] } });
      await expect(runSync(sync, league.id)).resolves.toMatchObject({ itemErrors: { done: 0 } });
    } finally {
      global.fetch = originalFetch;
      await restoreLeague();
    }

    const provider = await prisma.provider.findFirstOrThrow({ where: { code: 'BALLDONTLIE' }, select: { id: true } });
    expect((await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((finding) => [finding.kind, finding.severity, finding.providerId, finding.seenCount]))
      .toEqual(expect.arrayContaining([
        [ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN, ProviderSyncFindingSeverity.ERROR, provider.id, 2],
        [ProviderSyncFindingKind.SYNC_FAILED, ProviderSyncFindingSeverity.ERROR, provider.id, 2],
      ]));
    expect(await prisma.providerSyncFinding.count({ where: { sportLeagueId: league.id } })).toBe(2);
    expect(requests).toEqual([]);
    expect(await eventsWithSlots(league.id)).toEqual([]);
  });
  it('resolves the league\'s open PROVIDER_LEAGUE_UNKNOWN and SYNC_FAILED findings when a later events sync of it completes', async () => {
    const prisma = getPrisma();
    const { league } = await footballLeague([{ place: reg(5) }]);
    const provider = await prisma.provider.findFirstOrThrow({ where: { code: 'BALLDONTLIE' }, select: { id: true } });
    const registry = new ProviderRegistry();
    registry.register(new BalldontlieAdapter({ tuning: TEST_PROVIDER_CALL_TUNING, now: () => new Date(), apiKey: new Credential('test-api-key') }));
    const restoreLeague = await switchOffMappedProviderLeague(league.id);
    try {
      await expect(runSync(buildSync(integrationSeasonSchedule(getAppPrisma(), registry)), league.id)).resolves.toMatchObject({ itemErrors: { done: 0 } });
    } finally {
      await restoreLeague();
    }

    await runSync(buildSync({ events: [] }), league.id);

    expect((await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((finding) => [finding.kind, finding.providerId, finding.status]))
      .toEqual(expect.arrayContaining([
        [ProviderSyncFindingKind.PROVIDER_LEAGUE_UNKNOWN, provider.id, ProviderSyncFindingStatus.RESOLVED],
        [ProviderSyncFindingKind.SYNC_FAILED, provider.id, ProviderSyncFindingStatus.RESOLVED],
      ]));
    expect(await prisma.providerSyncFinding.count({ where: { sportLeagueId: league.id } })).toBe(2);
  });
});

/**
 * A golf tour synced from BALLDONTLIE's PGA TOUR, with its 2027 Season current, and a tournament
 * slot definition for each pattern in `patterns`, each matched by name and
 * listed by a template, with no Season slot yet.
 */
async function golfTour(patterns: readonly string[]) {
  const prisma = getPrisma();
  const sport = await prisma.sport.upsert({
    where: { sport: Sport.GOLF },
    create: { sport: Sport.GOLF, ...sportRowKeys(Sport.GOLF) },
    update: {},
  });
  const league = await prisma.sportLeague.create({ data: { timeZone: 'UTC', ...(await sportLeagueRowDefaults(prisma)), ...sportPlay(sport.sport), sportId: sport.id, name: `Name Tour ${randomUUID().slice(0, 8)}` } });
  const sportLeagueProviderMappingId = await syncLeagueTo(prisma, league.id, 'pga');
  const [seasonId] = await syncSeasonsTo(prisma, league.id, sportLeagueProviderMappingId, [2027]);
  const definitionIds: string[] = [];
  for (const pattern of patterns) {
    definitionIds.push(await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId, pattern, seasonIds: [seasonId] }));
  }
  return { league, seasonId, definitionIds };
}

/** The tour's Season slots with their definition and the provider codes linked to them. */
async function seasonSlotsOf(sportLeagueId: string) {
  return (await getPrisma().sportLeagueSeasonCompetitionSlot.findMany({
    where: { sportLeagueId },
    select: { id: true, sportLeagueCompetitionSlotId: true, startsAt: true, providerLinks: { select: { providerValue: true } } },
  })).map((slot) => ({ id: slot.id, definitionId: slot.sportLeagueCompetitionSlotId, startsAt: slot.startsAt, codes: slot.providerLinks.map((link) => link.providerValue) }));
}

describe('The events sync matches golf tournaments to slots by name (#2011)', () => {
  it('creates the Season slot when a tournament\'s normalized name first matches, links its id, and puts the event on it', async () => {
    const { league, definitionIds } = await golfTour(['the memorial tournament']);
    const memorial = tournament('pga-31', 'The Memorial Tournament presented by Workday', [play(vendor('31'), '2027-06-03T12:00:00Z', '2027-06-06T23:00:00Z')]);

    await runSync(buildSync({ events: [memorial] }), league.id);

    const slots = await seasonSlotsOf(league.id);
    expect(slots.map((slot) => [slot.definitionId, slot.codes, slot.startsAt])).toEqual([[definitionIds[0], ['31'], new Date('2027-06-03T12:00:00Z')]]);
    expect(await eventsWithSlots(league.id)).toEqual([{
      name: 'The Memorial Tournament presented by Workday', startDate: new Date('2027-06-03T12:00:00Z'), endDate: new Date('2027-06-06T23:00:00Z'), slotIds: [slots[0].id],
    }]);
    // A tournament's id names one event, so the import links the event by it, unlike a Season slate's id.
    expect((await getPrisma().sportEventProviderMapping.findMany({ where: { sportEvent: { sportLeagueId: league.id } }, select: { externalId: true } })).map((row) => row.externalId)).toEqual(['pga-31']);
    expect(await getPrisma().providerSyncFinding.count({ where: { sportLeagueId: league.id } })).toBe(0);
  });

  it('matches a linked tournament by its id on the next sync after the provider renames it: no second slot and no finding', async () => {
    const { league } = await golfTour(['the memorial tournament']);
    const slate = { events: [tournament('pga-31', 'The Memorial Tournament', [play(vendor('31'), '2027-06-03T12:00:00Z', '2027-06-06T23:00:00Z')])] };
    const sync = buildSync(slate);
    await runSync(sync, league.id);
    const [slot] = await seasonSlotsOf(league.id);

    slate.events = [tournament('pga-31', 'Jack\'s Invitational', [play(vendor('31'), '2027-06-04T12:00:00Z', '2027-06-07T23:00:00Z')])];
    await runSync(sync, league.id);

    expect((await seasonSlotsOf(league.id)).map((each) => [each.id, each.codes, each.startsAt])).toEqual([[slot.id, ['31'], new Date('2027-06-04T12:00:00Z')]]);
    expect((await eventsWithSlots(league.id)).map((event) => event.slotIds)).toEqual([[slot.id]]);
    expect(await getPrisma().providerSyncFinding.count({ where: { sportLeagueId: league.id } })).toBe(0);
  });

  it('creates nothing for a tournament no pattern names and raises one INFO SLOT_NAME_UNMATCHED finding by its normalized name, seen again on the next sync', async () => {
    const { league } = await golfTour(['the memorial tournament']);
    const sync = buildSync({ events: [tournament('pga-77', 'Zurich Classic of New Orleans 2027', [play(vendor('77'), '2027-04-22T12:00:00Z', '2027-04-25T23:00:00Z')])] });

    await runSync(sync, league.id);
    await runSync(sync, league.id);

    expect(await seasonSlotsOf(league.id)).toEqual([]);
    expect(await eventsWithSlots(league.id)).toEqual([]);
    expect((await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((finding) => [finding.kind, finding.severity, finding.providerValue, finding.providerValueName, finding.status, finding.seenCount]))
      .toEqual([[ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, ProviderSyncFindingSeverity.INFO, 'zurich classic of new orleans', 'Zurich Classic of New Orleans 2027', ProviderSyncFindingStatus.OPEN, 2]]);
  });

  it('links nothing for a second tournament whose name matches a slot already linked to another, and raises an ERROR SLOT_NAME_AMBIGUOUS finding', async () => {
    const { league } = await golfTour(['u.s. open']);
    const open = tournament('pga-50', 'U.S. Open', [play(vendor('50'), '2027-06-17T12:00:00Z', '2027-06-20T23:00:00Z')]);
    const slate = { events: [open] };
    const sync = buildSync(slate);
    await runSync(sync, league.id);
    const before = await seasonSlotsOf(league.id);

    slate.events = [open, tournament('pga-51', 'U.S. Open', [play(vendor('51'), '2027-06-24T12:00:00Z', '2027-06-27T23:00:00Z')])];
    await runSync(sync, league.id);

    expect(await seasonSlotsOf(league.id)).toEqual(before);
    expect(before.map((slot) => slot.codes)).toEqual([['50']]);
    expect((await eventsWithSlots(league.id)).map((event) => event.startDate)).toEqual([new Date('2027-06-17T12:00:00Z')]);
    expect((await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((finding) => [finding.kind, finding.severity, finding.providerValue]))
      .toEqual([[ProviderSyncFindingKind.SLOT_NAME_AMBIGUOUS, ProviderSyncFindingSeverity.ERROR, 'u.s. open']]);
  });

  it('creates no slot and raises an ERROR SLOT_SEASON_COMPETITION_MISSING finding for a tournament whose matched slot has no competition (nor phase) in the Season', async () => {
    const prisma = getPrisma();
    const { league } = await golfTour([]);
    const mapping = await prisma.sportLeagueProviderMapping.findFirstOrThrow({ where: { sportLeagueId: league.id }, select: { id: true } });
    // The definition's competition, and its phase, exist in no Season.
    await nameSlotDefinitionFor(prisma, { sportLeagueId: league.id, sportLeagueProviderMappingId: mapping.id, pattern: 'the memorial tournament', seasonIds: [] });

    await runSync(buildSync({ events: [tournament('pga-31', 'The Memorial Tournament', [play(vendor('31'), '2027-06-03T12:00:00Z', '2027-06-06T23:00:00Z')])] }), league.id);

    expect(await seasonSlotsOf(league.id)).toEqual([]);
    expect(await eventsWithSlots(league.id)).toEqual([]);
    expect((await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((finding) => [finding.kind, finding.severity, finding.providerValue]))
      .toEqual([[ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING, ProviderSyncFindingSeverity.ERROR, 'the memorial tournament']]);
  });

  it('creates no slot and raises an ERROR SLOT_SEASON_COMPETITION_MISSING finding when the Season has the slot\'s phase but not its competition', async () => {
    const prisma = getPrisma();
    const { league, seasonId } = await golfTour(['the memorial tournament']);
    // The Season keeps its regular phase; only the definition's competition goes from it.
    await prisma.sportLeagueSeasonCompetition.deleteMany({ where: { sportLeagueSeasonId: seasonId } });
    expect(await prisma.sportLeagueSeasonPhase.count({ where: { sportLeagueSeasonId: seasonId } })).toBe(1);

    await runSync(buildSync({ events: [tournament('pga-31', 'The Memorial Tournament', [play(vendor('31'), '2027-06-03T12:00:00Z', '2027-06-06T23:00:00Z')])] }), league.id);

    expect(await seasonSlotsOf(league.id)).toEqual([]);
    expect((await prisma.providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((finding) => [finding.kind, finding.severity, finding.providerValue]))
      .toEqual([[ProviderSyncFindingKind.SLOT_SEASON_COMPETITION_MISSING, ProviderSyncFindingSeverity.ERROR, 'the memorial tournament']]);
  });

  it('links a tournament on the next sync once "link to existing" adds its name to a slot, resolving its finding', async () => {
    const { league, definitionIds } = await golfTour(['the memorial tournament']);
    const sync = buildSync({ events: [tournament('pga-31', 'Memorial Tournament presented by Workday', [play(vendor('31'), '2027-06-03T12:00:00Z', '2027-06-06T23:00:00Z')])] });
    await runSync(sync, league.id);
    const [finding] = await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } });
    const { user: admin } = await createTestUser({ isRootAdmin: true });

    await asWriteRoute(() => integrationSyncFindings(getAppPrisma()).linkSlot(finding.id, { slotDefinitionId: definitionIds[0], userId: admin.id }));
    await runSync(sync, league.id);

    expect((await seasonSlotsOf(league.id)).map((slot) => [slot.definitionId, slot.codes])).toEqual([[definitionIds[0], ['31']]]);
    expect((await eventsWithSlots(league.id)).map((event) => event.name)).toEqual(['Memorial Tournament presented by Workday']);
    expect((await getPrisma().providerSyncFinding.findMany({ where: { sportLeagueId: league.id } })).map((each) => [each.kind, each.status]))
      .toEqual([[ProviderSyncFindingKind.SLOT_NAME_UNMATCHED, ProviderSyncFindingStatus.RESOLVED]]);
  });
});

/**
 * The events, field and games jobs run twice (rules/testing-rules.md §8A): each job runs, then
 * runs again over the same feed, and the second run writes nothing more than the sync run each
 * try records.
 */
describe('the sync jobs run twice over the same feed', () => {
  const weekFive = (start = '2027-10-07T00:15:00Z') => slateEvent('nfl-2027-week-5', 'NFL Week 5', [play(reg(5), start, '2027-10-12T00:15:00Z')]);
  const team = (externalId: string): ProviderParticipant => ({ externalId, providerCode: SYNCED_PROVIDER_CODE, sport: Sport.FOOTBALL, name: `Team ${externalId}`, status: SportEventParticipantStatus.ACTIVE });
  /** Week 5's detail as the feed sends it: four teams and two games coded to the week. */
  const weekFiveDetail = (externalId: string): SportEventDetail => ({
    failedRows: [], unreadGames: [],
    ...weekFive(), idKind: ProviderEventIdKind.EVENT, externalId, providerCode: SYNCED_PROVIDER_CODE, sport: Sport.FOOTBALL, name: 'NFL Week 5', venue: undefined, location: undefined, end: undefined,
    participants: ['kc', 'buf', 'bal', 'pit'].map(team),
    games: [
      { games: [{ providerGameId: 'g-kc-buf', gameNumber: 1 }], slotPlace: reg(5), teams: { homeExternalId: 'buf', awayExternalId: 'kc' }, scheduledAt: timed(new Date('2027-10-07T00:15:00Z')) },
      { games: [{ providerGameId: 'g-bal-pit', gameNumber: 1 }], slotPlace: reg(5), teams: { homeExternalId: 'pit', awayExternalId: 'bal' }, scheduledAt: timed(new Date('2027-10-10T17:00:00Z')) },
    ],
  });
  /** A league whose week 5 the events sync made, and that week's event with the provider id it is linked by. */
  async function syncedWeek() {
    const { league, slotIdOf } = await weekLeague([reg(5)]);
    await runSync(buildSync({ events: [weekFive()] }), league.id);
    const { sportEventId } = await getPrisma().sportEventSlot.findFirstOrThrow({ where: { sportLeagueSeasonCompetitionSlotId: slotIdOf(reg(5)) }, select: { sportEventId: true } });
    const { externalId } = await getPrisma().sportEventProviderMapping.findFirstOrThrow({ where: { sportEventId }, select: { externalId: true } });
    return { league, sportEventId, externalId };
  }

  describe('SYNC_LEAGUE_EVENTS job', () => {
    it('[run-twice] a retry over the same slate makes no second event, slot link or provider id, and moves no date', async () => {
      const { league } = await weekLeague([reg(5), reg(6)]);
      const sync = buildSync({ events: [weekFive(), slateEvent('nfl-2027-week-6', 'NFL Week 6', [play(reg(6), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z')])] });
      const jobId = randomUUID();
      const run = (attempt: number) => endJobAnswer(() => inPartsWithItems(sync.parts({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.id }, { jobId, attempt, renewLease: async () => true, trigger: JobTrigger.SCHEDULE }), integrationJobUnitOfWork(getAppPrisma())));

      await run(1);
      expect((await eventsWithSlots(league.id)).map((event) => event.startDate)).toEqual([new Date('2027-10-07T00:15:00Z'), new Date('2027-10-14T00:15:00Z')]);

      await expectSecondRunWritesNothing(() => run(2), { addsOnly: SYNC_RUN_PER_TRY });
    });

    it('undoes all of a Season\'s events unit when its last write fails: no event it imported stays, and with not one Season done its run is FAILED naming the Season as its failed item and the job answers the same', async () => {
      const { league, seasonId } = await weekLeague([reg(5), reg(6)]);
      const weekSix = slateEvent('nfl-2027-week-6', 'NFL Week 6', [play(reg(6), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z')]);
      const run = (sync: LeagueEventsSync) => inPartsWithItems(sync.parts({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.id }, { jobId: randomUUID(), attempt: 1, renewLease: async () => true, trigger: JobTrigger.SCHEDULE }), integrationJobUnitOfWork(getAppPrisma()));
      await endJobAnswer(() => run(buildSync({ events: [weekFive()] })));
      const before = await eventsWithSlots(league.id);

      // The Season's progress on its run is the last write of its events unit, after its import.
      const answer = await whileTableRefuses(getPrisma(), 'provider_sync_runs', 'UPDATE', () => run(buildSync({ events: [weekFive(), weekSix] })), "OLD.status = 'IN_PROGRESS' AND NEW.status = 'IN_PROGRESS'");

      expect(answer).toMatchObject({ itemErrors: { done: 0, failed: [{ name: 'season', subjectId: seasonId, error: expect.stringContaining('test refuses UPDATE on provider_sync_runs') as unknown }] } });
      expect(await eventsWithSlots(league.id)).toEqual(before);
      // Both runs start at the test's one instant: the first COMPLETED, the second FAILED.
      const runs = await getPrisma().providerSyncRun.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncKind.EVENTS }, select: { status: true, errorCount: true, detailsJson: true } });
      expect(runs.map((row) => row.status).sort()).toEqual([ProviderSyncRunStatus.COMPLETED, ProviderSyncRunStatus.FAILED]);
      const failed = expectDefined(runs.find((row) => row.status === ProviderSyncRunStatus.FAILED));
      expect(failed.errorCount).toBe(1);
      expect(keptItemErrorsIn(failed.detailsJson)).toMatchObject({ count: 1, items: [{ name: 'season', subjectId: seasonId }] });
    });

    it('[stopped-halfway] a try stopped after any number of its parts committed leaves nothing a clean run cannot finish: the next run makes each event once, and a run after that writes nothing', async () => {
      const slate = { events: [weekFive(), slateEvent('nfl-2027-week-6', 'NFL Week 6', [play(reg(6), '2027-10-14T00:15:00Z', '2027-10-19T00:15:00Z')])] };
      const context = (jobId: string, attempt: number) => ({ jobId, attempt, renewLease: async () => true, trigger: JobTrigger.SCHEDULE });
      const partsOf = (sportLeagueId: string, jobId: string, attempt: number) => buildSync(slate).parts({ of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId }, context(jobId, attempt));
      const { partCount } = await inPartsStoppedAfter(partsOf((await weekLeague([reg(5), reg(6)])).league.id, randomUUID(), 1), 0);
      expect(partCount).toBeGreaterThan(2);

      for (let committed = 1; committed <= partCount; committed += 1) {
        const { league } = await weekLeague([reg(5), reg(6)]);
        const jobId = randomUUID();
        const unit = integrationJobUnitOfWork(getAppPrisma());
        // The task stops: these parts are saved, and the rest and the closing write never run.
        await inPartsStoppedAfter(partsOf(league.id, jobId, 1), committed, unit);
        const clean = (attempt: number) => endJobAnswer(() => inPartsWithItems(partsOf(league.id, jobId, attempt), unit));

        await clean(2);

        expect({ committed, starts: (await eventsWithSlots(league.id)).map((event) => event.startDate) }).toEqual({ committed, starts: [new Date('2027-10-07T00:15:00Z'), new Date('2027-10-14T00:15:00Z')] });
        // The stopped try's run was left in progress; the next try ends it interrupted and completes its own.
        const runs = await getPrisma().providerSyncRun.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncKind.EVENTS }, select: { status: true } });
        expect(runs.map((row) => row.status).sort()).toEqual([ProviderSyncRunStatus.COMPLETED, ProviderSyncRunStatus.FAILED]);
        await expectSecondRunWritesNothing(() => clean(3), { addsOnly: SYNC_RUN_PER_TRY });
      }
    });

    describe('through the job runner, with one Season the provider cannot read', () => {
      /** A league with two Seasons to sync, and a sync whose provider fails the reads of the Seasons named. */
      async function twoSeasonLeague(failingProviderSeasonIds: readonly string[]) {
        const { league, seasonId, sportLeagueProviderMappingId } = await weekLeague([reg(5)]);
        const [nextSeasonId] = await syncSeasonsTo(getPrisma(), league.id, sportLeagueProviderMappingId, [2028]);
        // The first Season stays the current one: the sync reads it and the later one.
        await getPrisma().sportLeague.update({ where: { id: league.id }, data: { currentSeasonId: seasonId } });
        const sync = buildSync({
          listSeasonEvents: async (_sportLeagueId, providerSeasonId) => {
            if (failingProviderSeasonIds.includes(providerSeasonId)) throw new Error(`The provider did not answer for Season ${providerSeasonId}`);
            return allReadSlate(providerSeasonId === '2027' ? [weekFive()] : []);
          },
          listLeagueTeams: async () => allRead([]), listRegularSeasonGames: async () => allRead([]), listTimedStarts: async () => [], readSeasonScheduleState: async () => null,
        });
        const { queue, runWith } = integrationBackgroundJobs(getAppPrisma());
        const runner = runWith({ SYNC_LEAGUE_EVENTS: { parts: (payload, jobContext) => sync.parts(payload, jobContext) } });
        const runJob = async () => {
          await asJobUnit(() => queue.enqueueAll([viaSweep(() => syncLeagueEventsJob(queue, { of: SyncLeagueEventsOf.ALL_SEASONS, sportLeagueId: league.id }, {}))]));
          await runner.drain();
          const jobs = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: league.id } });
          const runs = await getPrisma().providerSyncRun.findMany({ where: { sportLeagueId: league.id, kind: ProviderSyncKind.EVENTS } });
          return { job: expectDefined(jobs[0]), jobCount: jobs.length, run: expectDefined(runs[0]), runCount: runs.length };
        };
        return { league, seasonId, nextSeasonId: expectDefined(nextSeasonId), runJob };
      }

      it('ends the job and its run completed with item errors: the other Season\'s events are saved, the failed Season is named once on both, and nothing queues the job again', async () => {
        const { league, nextSeasonId, runJob } = await twoSeasonLeague(['2028']);

        const { job, jobCount, run, runCount } = await runJob();

        const failedSeason = { name: 'season', subjectId: nextSeasonId, errorType: JobErrorType.OTHER, error: 'The provider did not answer for Season 2028' };
        expect((await eventsWithSlots(league.id)).map((event) => event.startDate)).toEqual([new Date('2027-10-07T00:15:00Z')]);
        expect({ jobCount, runCount }).toEqual({ jobCount: 1, runCount: 1 });
        expect(job).toMatchObject({ status: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, attempts: 1, itemErrorCount: 1, lastError: null, errorType: null });
        expect(job.completedAt).not.toBeNull();
        expect(keptItemErrorsIn(job.result)).toEqual({ count: 1, items: [failedSeason] });
        expect(run).toMatchObject({ status: ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS, errorCount: 1, errorMessage: null, backgroundJobId: job.id });
        expect(run.completedAt).not.toBeNull();
        expect(keptItemErrorsIn(run.detailsJson)).toEqual({ count: 1, items: [failedSeason] });
        await getPrisma().backgroundJob.deleteMany({ where: { sportLeagueId: league.id } });
      });

      it('fails the try and its run when the provider answers for not one Season, keeping each failed Season and their count on the run, and queues the job for the next try the queue gives it', async () => {
        const { league, seasonId, nextSeasonId, runJob } = await twoSeasonLeague(['2027', '2028']);

        const { job, jobCount, run } = await runJob();

        expect(await eventsWithSlots(league.id)).toEqual([]);
        expect(jobCount).toBe(1);
        expect(job).toMatchObject({ status: BackgroundJobStatus.QUEUED, attempts: 1, errorType: JobErrorType.NO_ITEM_DONE });
        expect(keptItemErrorsIn(run.detailsJson)?.items.map((item) => item.subjectId)).toEqual([seasonId, nextSeasonId]);
        expect(run).toMatchObject({ status: ProviderSyncRunStatus.FAILED, errorCount: 2, errorMessage: 'The provider did not answer for Season 2027' });
        expect(keptItemErrorsIn(run.detailsJson)?.count).toBe(2);
        await getPrisma().backgroundJob.deleteMany({ where: { sportLeagueId: league.id } });
      });
    });
  });

  describe('SYNC_EVENT_FIELD job', () => {
    /** The field sync job over a provider that sends each detail in turn, its write the app's (#3061). */
    function fieldSync(details: SportEventDetail[], options: Parameters<typeof integrationEventDetailWrite>[1] = {}) {
      let reads = 0;
      const getEventDetails = jest.fn(async () => details[Math.min(++reads, details.length) - 1]);
      const provider = fakeSportDataProvider({ providerCode: SYNCED_PROVIDER_CODE, getEventDetails });
      const write = integrationEventDetailWrite(getAppPrisma(), options);
      const jobs = integrationEventSyncJobs(registryWith(provider), {
        onEventDetail: (detail, scope) => write.write(detail, scope),
        onLiveScores: () => Promise.reject(new Error('a field job reads no live scores')),
      }, { findings: integrationSyncFindings(getAppPrisma()) });
      return (sportEventId: string, jobId = randomUUID(), attempt = 1) => fetchThenWrite(jobs.fetchField({ of: EventSyncOf.OWN_RUN, sportEventId }, { jobId, attempt, trigger: JobTrigger.SCHEDULE }), integrationJobUnitOfWork());
    }
    const kickoffsOf = async (sportEventId: string) => (await getPrisma().sportEventRoundMatch.findMany({ where: { sportEventId }, select: { scheduledDate: true }, orderBy: { scheduledDate: 'asc' } })).map((match) => match.scheduledDate);
    const gamesNotSynced = (sportEventId: string) => getPrisma().providerSyncFinding.findMany({ where: { sportEventId, kind: ProviderSyncFindingKind.GAMES_NOT_SYNCED }, select: { status: true } });
    const lastRunStatus = async (sportEventId: string) => (await getPrisma().providerSyncRun.findFirstOrThrow({ where: { sportEventId, kind: ProviderSyncKind.FIELD }, orderBy: { createdAt: 'desc' }, select: { status: true } })).status;

    it('[run-twice] a retry that reads the same field writes no field row, team, mapping or Game again, and queues no second tiers and prices job', async () => {
      const { sportEventId, externalId } = await syncedWeek();
      const run = fieldSync([weekFiveDetail(externalId)]);
      const jobId = randomUUID();

      await run(sportEventId, jobId, 1);
      await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(4);
      await expect(getPrisma().sportEventRoundMatchGame.count({ where: { sportEventId } })).resolves.toBe(2);
      await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.VALUE_SYNCED_FIELD, sportEventId } })).resolves.toBe(1);

      await expectSecondRunWritesNothing(() => run(sportEventId, jobId, 2), { addsOnly: SYNC_RUN_PER_TRY, ignoreColumns: { sport_league_participant_provider_mappings: LAST_LISTED } });
    });

    it('stores the newer games when the event syncs again before the tiers and prices job runs: each sync writes its own games, none wait in a job', async () => {
      const { sportEventId, externalId } = await syncedWeek();
      const first = weekFiveDetail(externalId);
      const moved = new Date('2027-10-07T20:20:00Z');
      const second = { ...first, games: (first.games ?? []).map((each) => (each.games[0].providerGameId === 'g-kc-buf' ? { ...each, scheduledAt: timed(moved) } : each)) };
      const run = fieldSync([first, second]);

      await run(sportEventId);
      await run(sportEventId);

      await expect(kickoffsOf(sportEventId)).resolves.toEqual([moved, new Date('2027-10-10T17:00:00Z')]);
      await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.VALUE_SYNCED_FIELD, sportEventId } })).resolves.toBe(1);
    });

    it('writes neither the field nor its games when writing the games throws, failing the job and its sync run so the next try writes both', async () => {
      const { sportEventId, externalId } = await syncedWeek();
      const { providerGames } = integrationSportEventServices(getAppPrisma());
      const run = fieldSync([weekFiveDetail(externalId)], {
        providerGames: { syncGames: async (input) => { await providerGames.syncGames(input); throw new Error('The connection dropped after the games were written'); } },
      });

      await expect(run(sportEventId)).rejects.toThrow('The connection dropped after the games were written');

      await expect(lastRunStatus(sportEventId)).resolves.toBe(ProviderSyncRunStatus.FAILED);
      await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(0);
      await expect(getPrisma().sportEventRoundMatchGame.count({ where: { sportEventId } })).resolves.toBe(0);
      await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.VALUE_SYNCED_FIELD, sportEventId } })).resolves.toBe(0);
    });

    it('keeps no field row, game or valuation job when the run cannot be marked COMPLETED, the job\'s last write, and leaves the run FAILED', async () => {
      const { sportEventId, externalId } = await syncedWeek();
      const run = fieldSync([weekFiveDetail(externalId)]);

      await expect(whileTableRefuses(getPrisma(), 'provider_sync_runs', 'UPDATE', () => run(sportEventId), 'NEW.status = \'COMPLETED\'')).rejects.toThrow('test refuses UPDATE on provider_sync_runs');

      await expect(lastRunStatus(sportEventId)).resolves.toBe(ProviderSyncRunStatus.FAILED);
      await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(0);
      await expect(getPrisma().sportEventRoundMatchGame.count({ where: { sportEventId } })).resolves.toBe(0);
      await expect(getPrisma().backgroundJob.count({ where: { type: BackgroundJobType.VALUE_SYNCED_FIELD, sportEventId } })).resolves.toBe(0);
    });

    it('raises one GAMES_NOT_SYNCED finding in the same commit as the field while a domain rule refuses the games, keeping the field and undoing every game write, and resolves it on the sync that takes them', async () => {
      const { sportEventId, externalId } = await syncedWeek();
      const detail = weekFiveDetail(externalId);
      // A game that pairs a team with itself: no bracket takes it (BRACKET_INVALID).
      const refused = { ...detail, games: [...(detail.games ?? []), { games: [{ providerGameId: 'g-kc-kc', gameNumber: 1 }], slotPlace: reg(5), teams: { homeExternalId: 'kc', awayExternalId: 'kc' }, scheduledAt: timed(new Date('2027-10-11T00:15:00Z')) }] };

      await fieldSync([refused])(sportEventId);

      await expect(lastRunStatus(sportEventId)).resolves.toBe(ProviderSyncRunStatus.COMPLETED);
      await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(4);
      await expect(getPrisma().sportEventRoundMatch.count({ where: { sportEventId } })).resolves.toBe(0);
      await expect(gamesNotSynced(sportEventId)).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);

      // A second refused sync sees the same finding again, raising no second one (#2686).
      await fieldSync([refused])(sportEventId);
      await expect(getPrisma().sportEventParticipant.count({ where: { sportEventId } })).resolves.toBe(4);
      await expect(getPrisma().sportEventRoundMatch.count({ where: { sportEventId } })).resolves.toBe(0);
      await expect(gamesNotSynced(sportEventId)).resolves.toEqual([{ status: ProviderSyncFindingStatus.OPEN }]);

      // The next sync whose games are taken resolves it.
      await fieldSync([detail])(sportEventId);
      await expect(getPrisma().sportEventRoundMatchGame.count({ where: { sportEventId } })).resolves.toBe(2);
      await expect(gamesNotSynced(sportEventId)).resolves.toEqual([{ status: ProviderSyncFindingStatus.RESOLVED }]);
    });

    it('keeps a refused slate\'s reason on its run as a GAMES_NOT_SYNCED warning naming the refusal, and the run\'s API answer carries it (#3433)', async () => {
      const { sportEventId, externalId } = await syncedWeek();
      const detail = weekFiveDetail(externalId);
      // A game that pairs a team with itself: no bracket takes it (BRACKET_INVALID).
      const refused = { ...detail, games: [...(detail.games ?? []), { games: [{ providerGameId: 'g-kc-kc', gameNumber: 1 }], slotPlace: reg(5), teams: { homeExternalId: 'kc', awayExternalId: 'kc' }, scheduledAt: timed(new Date('2027-10-11T00:15:00Z')) }] };

      await fieldSync([refused])(sportEventId);

      const run = await getPrisma().providerSyncRun.findFirstOrThrow({ where: { sportEventId, kind: ProviderSyncKind.FIELD }, orderBy: { createdAt: 'desc' }, select: { id: true } });
      const rootAdmin = await createTestUser({ displayName: 'Refused Slate Reader', isRootAdmin: true });
      const answer = okBody(await get(`/api/v1/ingestion/sync-runs/${run.id}`, rootAdmin), ProviderSyncRunDetailDtoSchema);
      const warnings = answer.details?.jobPayload?.warnings ?? [];
      expect(warnings.map(({ code, reasonCode }) => ({ code, reasonCode }))).toEqual([{ code: ProviderSyncFindingKind.GAMES_NOT_SYNCED, reasonCode: 'BRACKET_INVALID' }]);
    });

    it('stores no warning on a run whose slate was taken', async () => {
      const { sportEventId, externalId } = await syncedWeek();

      await fieldSync([weekFiveDetail(externalId)])(sportEventId);

      const run = await getPrisma().providerSyncRun.findFirstOrThrow({ where: { sportEventId, kind: ProviderSyncKind.FIELD }, orderBy: { createdAt: 'desc' }, select: { detailsJson: true } });
      expect(ProviderSyncRunDetailsDtoSchema.parse(run.detailsJson).jobPayload?.warnings).toEqual([]);
    });
  });

  describe('VALUE_SYNCED_FIELD job', () => {
    it('[run-twice] a second run over the same field rewrites no tier or price', async () => {
      const { sportEventId, externalId } = await syncedWeek();
      await integrationEventDetailWrite(getAppPrisma()).write(weekFiveDetail(externalId), { sportEventId, providerRowId: PROVIDER_ROW_ID });
      const [job] = await getPrisma().backgroundJob.findMany({ where: { type: BackgroundJobType.VALUE_SYNCED_FIELD, sportEventId }, select: { payload: true } });
      const services = integrationSportEventServices(getAppPrisma());
      const valuation = calledVia(new SyncedFieldValuationService({ sportEvents: integrationOwners().events.sportEvents, tiers: services.tiers, findings: integrationSyncFindings(getAppPrisma()) }), viaFieldSyncUnit);
      const payload = ValueSyncedFieldJobPayloadSchema.parse(job.payload);

      await valuation.run(payload);

      // A field the feed gives no odds, seeds or ranks is raised as FIELD_HAS_NO_ORDER again, as each run checks it afresh.
      await expectSecondRunWritesNothing(() => valuation.run(payload), { ignoreColumns: FINDING_SEEN_AGAIN });
    });
  });
});
