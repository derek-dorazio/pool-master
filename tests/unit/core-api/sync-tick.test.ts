/**
 * Unit tests: the sync tick (#2009), the one scheduler of provider syncs. Each tick queues the due
 * events, field and scores syncs as jobs, paced by each subject's latest job, with fake reads of
 * the slots and Games and an in-memory job table.
 */

import { randomUUID } from 'node:crypto';
import type { BoxScoreGameView, EventSyncedLeague, LiveEventView, ProviderLeaguePace, SeasonSpanView, SyncedLeagueRef } from '@poolmaster/shared/db';
import type { SyncDueWorkReads } from '../../../packages/core-api/src/modules/ingestion/sync-due-work-reader';
import { JobSchedule, JobStartedAs, BackgroundJobType, JobTrigger, MatchStatus, ProviderCode, StartPrecision, ProviderSyncKind, ProviderSyncStart, ProviderWebhookEventSet, type FieldWindowSlot, type SportLeagueSyncProviders, type SportLeagueProviderMapping } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { SyncTick, type NotifiedProviderCadence } from '../../../packages/core-api/src/modules/ingestion/sync-tick';
import { eventSyncJob, EventSyncWait } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { buildEventSyncedLeague, buildProviderMapping } from '../../factories';
import { callsLogging, fakeLogger } from '../../support/fake-logger';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { inMemoryBackgroundJobs, testCurrentJobStart, calledVia, viaSweep, viaJobHandler } from '../../support/in-memory-background-jobs';
import { heldElsewhere, heldHere } from '../../support/job-locks';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { EventSyncOf } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { runnableSweep } from '../../support/runnable-sweep';
import { TEST_TUNING } from '../../support/system-config';
import { scheduleDoorOf } from '../../support/job-schedule-doors';

const NOW = new Date('2026-11-27T18:00:00.000Z');
const minutes = (count: number) => count * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

/** A golf provider league's quiet window: a round's wait for its first finisher is hours, a game's minutes. */
const PGA_PACE = { quietAfterMinutes: 240 };
/** A provider league subscribed to no webhook events (its set is NONE): synced on the schedule only. */
const SCHEDULE_ONLY_PACE = { webhookEventSet: ProviderWebhookEventSet.NONE };
const STAT_CORRECTION_HOURS = 120;
const seasonal = (inSeason: Record<string, number>, offseason: Record<string, number>) => ({ IN_SEASON: inSeason, OFFSEASON: offseason });

const SCHEDULE = {
  EVENTS: { enabled: true, intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
  FIELD: { intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
  SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 300 }, { intervalSeconds: 300 }) },
  ROSTER: { intervals: seasonal({ intervalMinutes: 1440 }, { intervalMinutes: 1440 }) },
  BOX_SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 600 }, { intervalSeconds: 600 }) },
  seasonLeadDays: 0,
  nextSeasonLeadDays: 60,
};

/** A synced league as the tick reads it, with its provider league's pace (#3384). */
function league(overrides: Partial<SportLeagueSyncProviders> & { eventsMapping?: SportLeagueProviderMapping } = {}, pace: Partial<ProviderLeaguePace> = {}): EventSyncedLeague {
  return buildEventSyncedLeague({
    id: randomUUID(),
    isActive: true,
    eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl' }),
    ...overrides,
  }, { statCorrectionHours: STAT_CORRECTION_HOURS, ...pace });
}

/** Those of `ids` among the leagues asked about. */
function askedOf(input: { leagues: readonly SyncedLeagueRef[] }, ids: readonly string[] = []): Set<string> {
  return new Set(ids.filter((id) => input.leagues.some((league) => league.sportLeagueId === id)));
}

/** A league's sync rows naming `mapping` for every kind but `missing`, as the migration leaves a league whose provider did not offer that kind (#3288). */
function syncRowsExcept(mapping: SportLeagueProviderMapping, missing: ProviderSyncKind): SportLeagueSyncProviders['syncProviders'] {
  return Object.values(ProviderSyncKind).filter((syncKind) => syncKind !== missing).map((syncKind) => ({ syncKind, mapping }));
}

function liveEvent(sportLeagueId: string, overrides: Partial<LiveEventView> = {}): LiveEventView {
  return {
    sportEventId: randomUUID(),
    sportLeagueId,
    timeZone: 'UTC',
    games: [{ status: MatchStatus.SCHEDULED, kickoff: { at: at(-minutes(30)), precision: StartPrecision.DATE_TIME }, playStartedAt: null, playedAsField: false }],
    lastHeardAt: null,
    lastScoresChangedAt: null,
    ...overrides,
  };
}

function tickOf(options: {
  leagues: EventSyncedLeague[];
  slots?: FieldWindowSlot[];
  live?: LiveEventView[];
  schedule?: typeof SCHEDULE;
  cadence?: NotifiedProviderCadence;
  running?: boolean;
  lock?: 'here' | 'elsewhere';
  /** The leagues' Seasons not yet ended; by default each league has one under way, so it is in season. */
  seasons?: SeasonSpanView[];
  /** The leagues with a roster: by default none. */
  rostered?: string[];
  /** The leagues offering a contest that picks players: by default none. */
  playerPick?: string[];
  /** The Games whose box scores are due: by default none. */
  boxScoreGames?: BoxScoreGameView[];
  /** Other providers running here besides BALLDONTLIE. */
  onLoadProviders?: ProviderCode[];
}) {
  let now = NOW;
  const jobs = inMemoryBackgroundJobs(() => now);
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: () => new Date(), jobs, currentStart: testCurrentJobStart });
  const dueWork: SyncDueWorkReads = {
    findSeasonSpans: jest.fn(async ({ leagues }) => options.seasons
      ?? leagues.map((tickLeague) => ({ sportLeagueId: tickLeague.sportLeagueId, startsAt: at(-minutes(60 * 24 * 30)), endsAt: at(minutes(60 * 24 * 30)) }))),
    findNextSlots: jest.fn(async () => options.slots ?? []),
    findLiveEvents: jest.fn(async () => options.live ?? []),
    // Like the reader, each answers only of the leagues it is asked about.
    findRosteredLeagueIds: jest.fn(async (input: { leagues: readonly SyncedLeagueRef[] }) => askedOf(input, options.rostered)),
    findOverdueGames: jest.fn(async () => []),
    findCoveredSlotsWithoutGames: jest.fn(async () => []),
    findCoveredSlotsWithoutStart: jest.fn(async () => []),
    findCoveredSlotsAwaitingSettle: jest.fn(async () => []),
    findCompletedFieldEvents: jest.fn(async () => []),
    findUndatedCoveredGames: jest.fn(async () => []),
    findGamesPastKickoff: jest.fn(async () => []),
    findPlayerPickLeagueIds: jest.fn(async (input: { leagues: readonly SyncedLeagueRef[] }) => askedOf(input, options.playerPick)),
    findBoxScoreGames: jest.fn(async () => options.boxScoreGames ?? []),
    findLeaguesWithSlotInProgress: jest.fn(async () => []),
    findSeasonsWithNoSlotToStart: jest.fn(async () => []),
    findSlotsNoEventPlays: jest.fn(async () => []),
  };
  const sportLeagues = { findEventSynced: jest.fn(async () => options.leagues) };
  const logger = fakeLogger();
  const tick = runnableSweep((sweeps) => calledVia(new SyncTick({ recheckMs: TEST_TUNING.checkEvery.fastMs, sweeps,
    unitOfWork: passThroughUnitOfWork,
    sportLeagues,
    dueWork,
    jobHistory: jobs,
    jobs: scheduleDoorOf(queue, JobSchedule.SYNC_TICK),
    registry: registryWith(
      options.running === false ? null : fakeSportDataProvider(),
      ...(options.onLoadProviders ?? []).map((providerCode) => fakeSportDataProvider({ providerCode })),
    ),
    schedule: { getConfig: async () => options.schedule ?? SCHEDULE },
    notifiedProviderCadence: () => Promise.resolve(options.cadence ?? new Map()),
    jobLock: options.lock === 'elsewhere' ? heldElsewhere() : heldHere(),
    now: () => now,
    logger,
  }), viaSweep));
  const syncRows = () => jobs.rows.filter((row) => row.type !== BackgroundJobType.CHECK_PROVIDER_FINDINGS);
  return {
    tick,
    jobs,
    queue,
    dueWork,
    logger,
    advance: (ms: number) => { now = new Date(now.getTime() + ms); },
    /** Every sync job's type and subject, as queued: the findings checks each tick queues have tests of their own. */
    queued: () => syncRows().map((row) => ({ type: row.type, sportLeagueId: row.sportLeagueId, sportEventId: row.sportEventId })),
    syncRows,
    /** The tick's jobs run and finish, releasing their dedupe keys, as the runner would. */
    finishAll: () => { for (const row of jobs.rows) Object.assign(row, { status: 'SUCCEEDED', dedupeKey: undefined }); },
  };
}

describe('SyncTick', () => {
  it("queues each synced league's events sync, the field of each event in its next slot, and the scores of each event with a Game in play, in one tick", async () => {
    const nfl = league();
    const fieldEvent = randomUUID();
    const live = liveEvent(nfl.id);
    const { tick, queued } = tickOf({
      leagues: [nfl],
      slots: [{ sportLeagueId: nfl.id, startsAt: at(minutes(60)), sportEventId: fieldEvent }],
      live: [live],
    });

    // Its three syncs, and its provider's findings check.
    expect(await tick.tick()).toBe(4);

    expect(queued()).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: nfl.id, sportEventId: undefined },
      { type: BackgroundJobType.SYNC_EVENT_FIELD, sportLeagueId: undefined, sportEventId: fieldEvent },
      { type: BackgroundJobType.SYNC_EVENT_SCORES, sportLeagueId: undefined, sportEventId: live.sportEventId },
    ]));
  });

  it('queues no sync by the clock for a league of a provider whose syncs start on a load, only that provider\'s findings check, and still syncs the other leagues', async () => {
    const scheduled = league();
    const loaded = league(
      { eventsMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.POOLMASTER }) },
      { provider: { syncStart: ProviderSyncStart.ON_LOAD, hasPlayerStats: false } },
    );
    const live = liveEvent(loaded.id);
    const { tick, queued, jobs } = tickOf({
      leagues: [scheduled, loaded],
      slots: [{ sportLeagueId: loaded.id, startsAt: at(minutes(60)), sportEventId: randomUUID() }],
      live: [live],
      rostered: [loaded.id],
      onLoadProviders: [ProviderCode.POOLMASTER],
    });

    await tick.tick();

    expect(queued()).toEqual([{ type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: scheduled.id, sportEventId: undefined }]);
    expect(jobs.rows.filter((row) => row.type === BackgroundJobType.CHECK_PROVIDER_FINDINGS).map((row) => row.payload)).toEqual([
      { providerCode: ProviderCode.BALLDONTLIE },
      { providerCode: ProviderCode.POOLMASTER },
    ]);
  });

  it('queues the roster sync of each league with a roster, and none for a league without one', async () => {
    const nfl = league();
    const nba = league();
    const { tick, queued, dueWork } = tickOf({ leagues: [nfl, nba], rostered: [nfl.id] });

    await tick.tick();

    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_LEAGUE_ROSTER)).toEqual([
      { type: BackgroundJobType.SYNC_LEAGUE_ROSTER, sportLeagueId: nfl.id, sportEventId: undefined },
    ]);
    expect(dueWork.findRosteredLeagueIds).toHaveBeenCalledTimes(1);
  });

  it('queues no roster sync for a league whose mapping names position codes but which has no roster sync row, and reads positions only under a roster row\'s mapping (#3288)', async () => {
    const mapping = buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl' });
    const withoutRoster = league({ eventsMapping: mapping, syncProviders: syncRowsExcept(mapping, ProviderSyncKind.ROSTER) });
    const rostered = league();
    const { tick, queued, dueWork } = tickOf({ leagues: [withoutRoster, rostered], rostered: [withoutRoster.id, rostered.id] });

    await tick.tick();

    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_LEAGUE_ROSTER)).toEqual([
      { type: BackgroundJobType.SYNC_LEAGUE_ROSTER, sportLeagueId: rostered.id, sportEventId: undefined },
    ]);
    expect(dueWork.findRosteredLeagueIds).toHaveBeenCalledWith({ leagues: [{ sportLeagueId: rostered.id, sportLeagueProviderMappingId: rostered.eventsMapping.id }] });
  });

  it('queues no box score job for a league offering a contest that picks players but which has no box scores sync row, and reads its templates not at all (#3288)', async () => {
    const mapping = buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl' });
    const withoutBoxScores = league({ eventsMapping: mapping, syncProviders: syncRowsExcept(mapping, ProviderSyncKind.BOX_SCORES) });
    const { tick, jobs, dueWork } = tickOf({
      leagues: [withoutBoxScores], playerPick: [withoutBoxScores.id],
      boxScoreGames: [{ sportLeagueId: withoutBoxScores.id, sportEventId: randomUUID(), sportEventRoundMatchGameId: randomUUID() }],
    });

    await tick.tick();

    expect(dueWork.findPlayerPickLeagueIds).not.toHaveBeenCalled();
    expect(dueWork.findBoxScoreGames).not.toHaveBeenCalled();
    expect(jobs.rows.filter((row) => row.type === BackgroundJobType.SYNC_EVENT_BOX_SCORES)).toEqual([]);
  });

  it('queues one box score job per event with Games due, naming its Games, in a league offering a contest that picks players, and reads nothing more for leagues offering none', async () => {
    const nfl = league();
    const nba = league();
    const [eventA, eventB] = [randomUUID(), randomUUID()];
    const [game1, game2, game3] = [randomUUID(), randomUUID(), randomUUID()].sort();
    const due = (sportEventId: string, gameId: string): BoxScoreGameView => ({ sportLeagueId: nfl.id, sportEventId, sportEventRoundMatchGameId: gameId });
    const { tick, jobs, dueWork } = tickOf({ leagues: [nfl, nba], playerPick: [nfl.id], boxScoreGames: [due(eventA, game2), due(eventA, game1), due(eventB, game3)] });

    await tick.tick();

    expect(jobs.rows.filter((row) => row.type === BackgroundJobType.SYNC_EVENT_BOX_SCORES).map((row) => row.payload)).toEqual([
      { sportLeagueId: nfl.id, sportEventId: eventA, sportEventRoundMatchGameIds: [game1, game2] },
      { sportLeagueId: nfl.id, sportEventId: eventB, sportEventRoundMatchGameIds: [game3] },
    ]);
    expect(dueWork.findBoxScoreGames).toHaveBeenCalledWith(expect.objectContaining({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })] }));
  });

  it("reads each league's box scores with the stat correction window of the provider league its box scores sync reads (#3288), opening that many hours before now", async () => {
    const nfl = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl', providerLeagueStatCorrectionHours: STAT_CORRECTION_HOURS }) });
    const events = buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'pga', providerLeagueStatCorrectionHours: STAT_CORRECTION_HOURS });
    const boxScores = buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'pga-stats', providerLeagueStatCorrectionHours: 24 });
    // Its events, and so its pace, from one provider league; its box scores from another.
    const golf = league({ eventsMapping: events, syncProviders: [...syncRowsExcept(events, ProviderSyncKind.BOX_SCORES), { syncKind: ProviderSyncKind.BOX_SCORES, mapping: boxScores }] });
    const { tick, dueWork } = tickOf({ leagues: [nfl, golf], playerPick: [nfl.id, golf.id] });

    await tick.tick();

    expect(dueWork.findBoxScoreGames).toHaveBeenCalledWith(expect.objectContaining({
      leagues: [
        expect.objectContaining({ sportLeagueId: nfl.id, correctionsSince: new Date(NOW.getTime() - STAT_CORRECTION_HOURS * 3_600_000) }),
        expect.objectContaining({ sportLeagueId: golf.id, sportLeagueProviderMappingId: boxScores.id, correctionsSince: new Date(NOW.getTime() - 24 * 3_600_000) }),
      ],
    }));
  });

  it('reads no box scores where no league offers a contest that picks players, or while the box score schedule is off', async () => {
    const nfl = league();
    const none = tickOf({ leagues: [nfl] });
    await none.tick.tick();
    expect(none.dueWork.findBoxScoreGames).not.toHaveBeenCalled();

    const off = tickOf({ leagues: [nfl], playerPick: [nfl.id], schedule: { ...SCHEDULE, BOX_SCORES: { ...SCHEDULE.BOX_SCORES, enabled: false } } });
    await off.tick.tick();
    expect(off.dueWork.findPlayerPickLeagueIds).not.toHaveBeenCalled();
  });

  it('queues no box score job for a league offering a contest that picks players on a plan without stats, and raises nothing itself (its finding is the findings check\'s)', async () => {
    const nfl = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl', providerHasPlayerStats: false }) });
    const { tick, jobs, dueWork } = tickOf({
      leagues: [nfl], playerPick: [nfl.id],
      boxScoreGames: [{ sportLeagueId: nfl.id, sportEventId: randomUUID(), sportEventRoundMatchGameId: randomUUID() }],
    });

    await tick.tick();

    expect(dueWork.findBoxScoreGames).not.toHaveBeenCalled();
    expect(jobs.rows.filter((row) => row.type === BackgroundJobType.SYNC_EVENT_BOX_SCORES)).toEqual([]);
  });

  it('queues an event\'s box scores again only once the box score interval has passed since the last', async () => {
    const nfl = league();
    const schedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const event = randomUUID();
    const { tick, advance, finishAll, syncRows } = tickOf({ leagues: [nfl], playerPick: [nfl.id], schedule, boxScoreGames: [{ sportLeagueId: nfl.id, sportEventId: event, sportEventRoundMatchGameId: randomUUID() }] });
    await tick.tick();
    expect(syncRows()).toHaveLength(1);
    finishAll();

    advance(minutes(9));
    await tick.tick();
    expect(syncRows()).toHaveLength(1);
    advance(minutes(1));
    await tick.tick();
    expect(syncRows()).toHaveLength(2);
  });

  it('queues a league\'s roster sync again only once its roster interval has passed since the last', async () => {
    const nfl = league();
    const schedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const { tick, advance, finishAll, queued } = tickOf({ leagues: [nfl], rostered: [nfl.id], schedule });
    await tick.tick();
    finishAll();

    advance(minutes(1439));
    await tick.tick();
    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_LEAGUE_ROSTER)).toHaveLength(1);
    advance(minutes(1));
    await tick.tick();
    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_LEAGUE_ROSTER)).toHaveLength(2);
  });

  it('queues none of them again on a second tick in the same window, even once the first ones have run', async () => {
    const nfl = league();
    const { tick, syncRows, advance, finishAll } = tickOf({
      leagues: [nfl],
      slots: [{ sportLeagueId: nfl.id, startsAt: at(minutes(60)), sportEventId: randomUUID() }],
      live: [liveEvent(nfl.id)],
    });
    await tick.tick();
    finishAll();
    advance(minutes(1));

    await tick.tick();
    expect(syncRows()).toHaveLength(3);
  });

  it("still queues an event's scores while a follow-up scores sync waits for later, so a webhook's reconcile never pauses live polling", async () => {
    const nfl = league();
    const live = liveEvent(nfl.id);
    const { tick, queue, queued } = tickOf({ leagues: [nfl], live: [live] });
    // The webhook's job queued its reconcile.
    await viaJobHandler(() => queue.enqueueAll([eventSyncJob(queue, ProviderSyncKind.SCORES, { of: EventSyncOf.OWN_RUN, sportEventId: live.sportEventId }, {
      runAt: at(minutes(10)), wait: EventSyncWait.RECONCILE,
    })]));

    await tick.tick();

    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_EVENT_SCORES)).toHaveLength(2);
  });

  it('queues the scores again once the SCORES interval has passed, and the field and events only after their own', async () => {
    const nfl = league();
    const live = liveEvent(nfl.id);
    const { tick, queued, advance, finishAll } = tickOf({
      leagues: [nfl],
      slots: [{ sportLeagueId: nfl.id, startsAt: at(minutes(600)), sportEventId: randomUUID() }],
      live: [live],
    });
    await tick.tick();
    finishAll();
    advance(minutes(5));

    await tick.tick();

    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_EVENT_SCORES)).toHaveLength(2);
    expect(queued().filter((job) => job.type !== BackgroundJobType.SYNC_EVENT_SCORES)).toHaveLength(2);
  });

  it("syncs an off-season league's events and field on the off-season intervals, and an in-season league's on the in-season ones", async () => {
    const inSeason = league();
    const offSeason = league();
    const { tick, queued, advance, finishAll } = tickOf({
      leagues: [inSeason, offSeason],
      slots: [
        { sportLeagueId: inSeason.id, startsAt: at(minutes(60 * 24 * 7)), sportEventId: randomUUID() },
        { sportLeagueId: offSeason.id, startsAt: at(minutes(60 * 24 * 90)), sportEventId: randomUUID() },
      ],
      seasons: [
        { sportLeagueId: inSeason.id, startsAt: at(-minutes(60)), endsAt: at(minutes(60 * 24 * 60)) },
        { sportLeagueId: offSeason.id, startsAt: at(minutes(60 * 24 * 80)), endsAt: at(minutes(60 * 24 * 200)) },
      ],
    });
    await tick.tick();
    finishAll();
    advance(minutes(361));

    await tick.tick();

    const of = (sportLeagueId: string) => queued().filter((job) => job.sportLeagueId === sportLeagueId);
    expect(of(inSeason.id)).toHaveLength(2);
    expect(of(offSeason.id)).toHaveLength(1);
    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_EVENT_FIELD)).toHaveLength(3);
  });

  it('syncs a league\'s events and field on the in-season intervals from the schedule\'s Season lead before its Season starts, so its opening slot\'s odds refresh before the first game (#2259)', async () => {
    const opening = league();
    const tooEarly = league();
    const openingEvent = randomUUID();
    const tooEarlyEvent = randomUUID();
    const { tick, queued, advance, finishAll } = tickOf({
      leagues: [opening, tooEarly],
      schedule: { ...SCHEDULE, seasonLeadDays: 14 },
      slots: [
        { sportLeagueId: opening.id, startsAt: at(minutes(60 * 24 * 12)), sportEventId: openingEvent },
        { sportLeagueId: tooEarly.id, startsAt: at(minutes(60 * 24 * 22)), sportEventId: tooEarlyEvent },
      ],
      seasons: [
        { sportLeagueId: opening.id, startsAt: at(minutes(60 * 24 * 10)), endsAt: at(minutes(60 * 24 * 200)) },
        { sportLeagueId: tooEarly.id, startsAt: at(minutes(60 * 24 * 20)), endsAt: at(minutes(60 * 24 * 200)) },
      ],
    });
    await tick.tick();
    finishAll();
    advance(minutes(361));

    await tick.tick();

    const of = (sportLeagueId: string) => queued().filter((job) => job.sportLeagueId === sportLeagueId);
    const fieldOf = (sportEventId: string) => queued().filter((job) => job.type === BackgroundJobType.SYNC_EVENT_FIELD && job.sportEventId === sportEventId);
    expect(of(opening.id)).toHaveLength(2);
    expect(fieldOf(openingEvent)).toHaveLength(2);
    expect(of(tooEarly.id)).toHaveLength(1);
    expect(fieldOf(tooEarlyEvent)).toHaveLength(1);
  });

  it('reads whether each league is in season once per tick, for every synced league together', async () => {
    const { tick, dueWork } = tickOf({ leagues: [league(), league()] });

    await tick.tick();

    expect(dueWork.findSeasonSpans).toHaveBeenCalledTimes(1);
    expect(jest.mocked(dueWork.findSeasonSpans).mock.calls.at(0)?.[0].leagues).toHaveLength(2);
  });

  it('records each job as started by the schedule, keyed to its league\'s Provider, holding only our own ids', async () => {
    const nfl = league();
    const live = liveEvent(nfl.id);
    const { tick, jobs } = tickOf({ leagues: [nfl], live: [live] });

    await tick.tick();

    const scores = jobs.rows.find((row) => row.type === BackgroundJobType.SYNC_EVENT_SCORES);
    expect(scores).toMatchObject({ trigger: JobTrigger.SCHEDULE, startedAs: JobStartedAs.SCHEDULE_RUN, payload: { sportEventId: live.sportEventId } });
    const [providerKeyed, ownIds] = [jobs.rows.filter((row) => row.type === BackgroundJobType.CHECK_PROVIDER_FINDINGS), jobs.rows.filter((row) => row.type !== BackgroundJobType.CHECK_PROVIDER_FINDINGS)];
    expect(providerKeyed.map((row) => row.payload)).toEqual([{ providerCode: ProviderCode.BALLDONTLIE }]);
    expect(JSON.stringify(ownIds.map((row) => [row.payload, row.dedupeKey]))).not.toContain(ProviderCode.BALLDONTLIE);
  });

  it('queues no events or scores sync while their schedules are off, and still queues the field, which has no switch', async () => {
    const nfl = league();
    const { tick, queued } = tickOf({
      leagues: [nfl],
      slots: [{ sportLeagueId: nfl.id, startsAt: at(minutes(60)), sportEventId: randomUUID() }],
      live: [liveEvent(nfl.id)],
      schedule: { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } },
    });

    await tick.tick();

    expect(queued().map((job) => job.type)).toEqual([BackgroundJobType.SYNC_EVENT_FIELD]);
  });

  it('queues nothing, reading no slots or Games, for a league that is inactive or synced from a provider not running here', async () => {
    const stopped = tickOf({ leagues: [league()], running: false });
    expect(await stopped.tick.tick()).toBe(0);
    expect(stopped.dueWork.findLiveEvents).not.toHaveBeenCalled();

    const unsynced = tickOf({ leagues: [league({ isActive: false })] });
    expect(await unsynced.tick.tick()).toBe(0);
    expect(unsynced.dueWork.findNextSlots).not.toHaveBeenCalled();
  });

  it('queues the field of only the next slot, never a later one or one already started', async () => {
    const nfl = league();
    const next = randomUUID();
    const { tick, queued } = tickOf({
      leagues: [nfl],
      schedule: { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } },
      slots: [
        { sportLeagueId: nfl.id, startsAt: at(-minutes(60)), sportEventId: randomUUID() },
        { sportLeagueId: nfl.id, startsAt: at(minutes(60)), sportEventId: next },
        { sportLeagueId: nfl.id, startsAt: at(minutes(60 * 24 * 7)), sportEventId: randomUUID() },
      ],
    });

    await tick.tick();

    expect(queued()).toEqual([{ type: BackgroundJobType.SYNC_EVENT_FIELD, sportLeagueId: undefined, sportEventId: next }]);
  });

  it('does nothing while another server task holds the tick\'s lock', async () => {
    const { tick, jobs } = tickOf({ leagues: [league()], lock: 'elsewhere' });

    await tick.runSweep();

    expect(jobs.rows).toHaveLength(0);
  });

  describe('for a provider that sends webhook notifications (#1499)', () => {
    const cadence = (providerCode = ProviderCode.BALLDONTLIE): NotifiedProviderCadence => new Map([[providerCode, {
      pollIntervalMs: minutes(15),
      roundPollIntervalMs: minutes(2),
    }]]);
    const scoresOnly = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false } };

    it("syncs a notified provider's game event only every 15 minutes, while another provider's keeps the SCORES interval", async () => {
      const notified = league();
      const other = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.POOLMASTER }) });
      const [notifiedEvent, otherEvent] = [liveEvent(notified.id), liveEvent(other.id)];
      const { tick, queued, advance, finishAll } = tickOf({
        leagues: [notified, other],
        live: [notifiedEvent, otherEvent],
        schedule: scoresOnly,
        cadence: cadence(),
        onLoadProviders: [ProviderCode.POOLMASTER],
      });
      await tick.tick();
      finishAll();
      advance(minutes(5));
      await tick.tick();
      finishAll();
      advance(minutes(10));
      await tick.tick();

      const syncsOf = (event: LiveEventView) => queued().filter((job) => job.sportEventId === event.sportEventId).length;
      expect(syncsOf(notifiedEvent)).toBe(2);
      expect(syncsOf(otherEvent)).toBe(3);
    });

    it("paces each notified provider's events by that provider's own poll, not another's (#3383)", async () => {
      const first = league();
      const second = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.TEST_DATA }) });
      const [firstEvent, secondEvent] = [liveEvent(first.id), liveEvent(second.id)];
      const { tick, queued, advance, finishAll } = tickOf({
        leagues: [first, second],
        live: [firstEvent, secondEvent],
        schedule: scoresOnly,
        onLoadProviders: [ProviderCode.TEST_DATA],
        cadence: new Map([
          [ProviderCode.BALLDONTLIE, { pollIntervalMs: minutes(15), roundPollIntervalMs: minutes(2) }],
          [ProviderCode.TEST_DATA, { pollIntervalMs: minutes(5), roundPollIntervalMs: minutes(2) }],
        ]),
      });
      await tick.tick();
      finishAll();
      advance(minutes(5));
      await tick.tick();
      finishAll();
      advance(minutes(5));
      await tick.tick();

      const syncsOf = (event: LiveEventView) => queued().filter((job) => job.sportEventId === event.sportEventId).length;
      expect(syncsOf(firstEvent)).toBe(1);
      expect(syncsOf(secondEvent)).toBe(3);
    });

    it('syncs a notified event played as a FIELD (a golf round) every 2 minutes', async () => {
      const pga = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'pga' }) }, PGA_PACE);
      const round = liveEvent(pga.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: { at: at(-minutes(30)), precision: StartPrecision.DATE_TIME }, playStartedAt: null, playedAsField: true }] });
      const { tick, queued, advance, finishAll } = tickOf({ leagues: [pga], live: [round], schedule: scoresOnly, cadence: cadence() });
      await tick.tick();
      finishAll();
      advance(minutes(2));

      await tick.tick();

      expect(queued()).toHaveLength(2);
    });

    it("keeps the SCORES interval for a league subscribed to no webhook events, and never warns it quiet, though its provider's other leagues are notified", async () => {
      const f1 = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'f1' }) }, SCHEDULE_ONLY_PACE);
      const race = liveEvent(f1.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: { at: at(-minutes(30)), precision: StartPrecision.DATE_TIME }, playStartedAt: null, playedAsField: true }] });
      const { tick, queued, advance, finishAll, logger } = tickOf({ leagues: [f1], live: [race], schedule: scoresOnly, cadence: cadence() });
      await tick.tick();
      finishAll();
      advance(minutes(2));
      await tick.tick();
      finishAll();
      advance(minutes(3));
      await tick.tick();

      expect(queued()).toHaveLength(2);
      expect(callsLogging(logger.warn, 'ingestion.providerNotifications.quiet')).toHaveLength(0);
    });

    it('warns once per quiet window about a notified event in play with no notification for its league\'s window', async () => {
      const nfl = league();
      const quiet = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: { at: at(-minutes(20)), precision: StartPrecision.DATE_TIME }, playStartedAt: null, playedAsField: false }] });
      const { tick, logger, advance } = tickOf({ leagues: [nfl], live: [quiet], schedule: scoresOnly, cadence: cadence() });
      const warnings = (): unknown[][] => callsLogging(logger.warn, 'ingestion.providerNotifications.quiet');

      await tick.tick();
      advance(minutes(1));
      await tick.tick();

      expect(warnings()).toHaveLength(1);
    });

    it("does not warn about a day-only Game that went in progress a minute ago, though its day began hours before, and warns once its quiet window passes with no notification (#3558)", async () => {
      const nfl = league();
      // A bowl sent as a day only, live from a minute ago in a New York league: its day began in New York hours earlier.
      const day = { at: new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate())), precision: StartPrecision.DATE };
      const live = liveEvent(nfl.id, { timeZone: 'America/New_York', games: [{ status: MatchStatus.IN_PROGRESS, kickoff: day, playStartedAt: at(-minutes(1)), playedAsField: false }] });
      const { tick, logger, advance } = tickOf({ leagues: [nfl], live: [live], schedule: scoresOnly, cadence: cadence() });
      const warnings = (): unknown[][] => callsLogging(logger.warn, 'ingestion.providerNotifications.quiet');

      await tick.tick();
      const atFirstTick = warnings().length;
      for (let minute = 0; minute < 30; minute += 1) {
        advance(minutes(1));
        await tick.tick();
      }

      expect(atFirstTick).toBe(0);
      expect(warnings().length).toBeGreaterThanOrEqual(1);
    });

    it('takes each league\'s own quiet window, and never warns about an event whose provider sends no notifications', async () => {
      const pga = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'pga' }) }, PGA_PACE);
      const round = liveEvent(pga.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: { at: at(-minutes(20)), precision: StartPrecision.DATE_TIME }, playStartedAt: null, playedAsField: true }] });
      const notified = tickOf({ leagues: [pga], live: [round], schedule: scoresOnly, cadence: cadence() });
      const unnotified = tickOf({ leagues: [league()], live: [liveEvent(randomUUID())], schedule: scoresOnly });

      await notified.tick.tick();
      await unnotified.tick.tick();

      expect(notified.logger.warn).not.toHaveBeenCalled();
      expect(unnotified.logger.warn).not.toHaveBeenCalled();
    });
  });
  describe("each provider's findings (#2921)", () => {
    it('queues one CHECK_PROVIDER_FINDINGS job per provider with a synced league, naming the provider by its code, and reads or writes no finding itself', async () => {
      const nfl = league();
      const nba = league();
      const otherFeed = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.POOLMASTER }) });
      const { tick, jobs, dueWork } = tickOf({ leagues: [nfl, nba, otherFeed] });

      await tick.tick();

      expect(jobs.rows.filter((row) => row.type === BackgroundJobType.CHECK_PROVIDER_FINDINGS).map((row) => ({ payload: row.payload, dedupeKey: row.dedupeKey }))).toEqual([
        { payload: { providerCode: ProviderCode.BALLDONTLIE }, dedupeKey: 'CHECK_PROVIDER_FINDINGS:BALLDONTLIE' },
      ]);
      expect(dueWork.findOverdueGames).not.toHaveBeenCalled();
      expect(dueWork.findCoveredSlotsWithoutGames).not.toHaveBeenCalled();
    });

    it("queues no second findings check for a provider while its first still waits to run, and one again once it has run", async () => {
      const nfl = league();
      const { tick, jobs, advance, finishAll } = tickOf({ leagues: [nfl] });
      const checks = () => jobs.rows.filter((row) => row.type === BackgroundJobType.CHECK_PROVIDER_FINDINGS).length;

      await tick.tick();
      advance(minutes(1));
      await tick.tick();
      expect(checks()).toBe(1);

      finishAll();
      advance(minutes(1));
      await tick.tick();
      expect(checks()).toBe(2);
    });

    it('queues no findings check when no league is synced', async () => {
      const { tick, jobs } = tickOf({ leagues: [league({ isActive: false })] });

      await tick.tick();

      expect(jobs.rows).toEqual([]);
    });
  });
});
