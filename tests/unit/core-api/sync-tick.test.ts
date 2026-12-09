/**
 * Unit tests: the sync tick (#2009), the one scheduler of provider syncs. Each tick queues the due
 * events, field and scores syncs as jobs, paced by each subject's latest job, with fake reads of
 * the slots and Games and an in-memory job table.
 */

import { randomUUID } from 'node:crypto';
import type { BoxScoreGameView, CoveredSlotWithoutGamesView, LiveEventView, OverdueGameView, SeasonSpanView, SyncDueWorkReader } from '@poolmaster/shared/db';
import { BackgroundJobType, JobTrigger, MatchStatus, OVERDUE_AFTER_MS, POSTPONED_NO_DATE_AFTER_MS, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncKind, type FieldWindowSlot, type SportLeague } from '@poolmaster/shared/domain';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs/background-job-queue';
import { SyncTick, type NotifiedProviderCadence } from '../../../packages/core-api/src/modules/ingestion/sync-tick';
import { type GameFindingKind, type ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { eventSyncJob, EventSyncWait } from '../../../packages/core-api/src/modules/ingestion/event-sync-job-requests';
import { SCHEDULE_START } from '../../../packages/core-api/src/core/job-start';
import { buildProviderMapping, buildSportLeague } from '../../factories';
import { callsLogging, fakeLogger } from '../../support/fake-logger';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';
import { inMemoryBackgroundJobs, testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { heldElsewhere, heldHere } from '../../support/job-locks';
import { mockFn } from '../../support/mock-fn';

const NOW = new Date('2026-11-27T18:00:00.000Z');
const minutes = (count: number) => count * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const PGA_PROVIDER_LEAGUE = 'pga-provider-league';
/** A provider league subscribed to no webhook events (its set is NONE): synced on the schedule only. */
const SCHEDULE_ONLY_PROVIDER_LEAGUE = 'f1-provider-league';
/** A provider league no Provider row has: it has no typical game length. */
const UNKNOWN_PROVIDER_LEAGUE = 'unknown-provider-league';
/** Every other provider league's typical game length. */
const TYPICAL_GAME_MINUTES = 180;
const STAT_CORRECTION_HOURS = 120;
const seasonal = (inSeason: Record<string, number>, offseason: Record<string, number>) => ({ IN_SEASON: inSeason, OFFSEASON: offseason });

const SCHEDULE = {
  EVENTS: { enabled: true, intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
  FIELD: { intervals: seasonal({ intervalMinutes: 360 }, { intervalMinutes: 1440 }) },
  SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 300 }, { intervalSeconds: 300 }) },
  ROSTER: { intervals: seasonal({ intervalMinutes: 1440 }, { intervalMinutes: 1440 }) },
  BOX_SCORES: { enabled: true, intervals: seasonal({ intervalSeconds: 600 }, { intervalSeconds: 600 }) },
  seasonLeadDays: 0,
};

function league(overrides: Partial<SportLeague> = {}): SportLeague {
  return buildSportLeague({
    id: randomUUID(),
    isActive: true,
    selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl' }),
    ...overrides,
  });
}

function liveEvent(sportLeagueId: string, overrides: Partial<LiveEventView> = {}): LiveEventView {
  return {
    sportEventId: randomUUID(),
    sportLeagueId,
    games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(30)), playedAsField: false }],
    lastHeardAt: null,
    lastScoresChangedAt: null,
    ...overrides,
  };
}

function tickOf(options: {
  leagues: SportLeague[];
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
  /** The Games the overdue read gives: by default none. */
  overdue?: OverdueGameView[];
  /** The covered slots past their end with no Game: by default none. */
  slotsWithoutGames?: CoveredSlotWithoutGamesView[];
  /** The leagues offering a contest that picks players: by default none. */
  playerPick?: string[];
  /** The Games whose box scores are due: by default none. */
  boxScoreGames?: BoxScoreGameView[];
  /** The provider codes whose plans have no player stats: by default none. */
  noStatsProviders?: string[];
}) {
  const findings = {
    raiseOfSource: mockFn<ProviderSyncFindingService['raiseOfSource']>(async () => undefined),
    resolveGameFindingsNoLongerHeld: jest.fn(async (_kind: GameFindingKind, _providerSourceId: string, _heldGameIds: readonly string[]) => 0),
    resolveSlotsWithoutGamesNoLongerHeld: jest.fn(async (_providerSourceId: string, _heldSeasonSlotIds: readonly string[]) => 0),
  };
  let now = NOW;
  const jobs = inMemoryBackgroundJobs(() => now);
  const queue = new BackgroundJobQueue({ jobs, currentStart: testCurrentJobStart });
  const dueWork: SyncDueWorkReader = {
    findSeasonSpans: jest.fn(async ({ leagues }) => options.seasons
      ?? leagues.map((tickLeague) => ({ sportLeagueId: tickLeague.sportLeagueId, startsAt: at(-minutes(60 * 24 * 30)), endsAt: at(minutes(60 * 24 * 30)) }))),
    findNextSlots: jest.fn(async () => options.slots ?? []),
    findLiveEvents: jest.fn(async () => options.live ?? []),
    findRosteredLeagueIds: jest.fn(async () => new Set(options.rostered ?? [])),
    findOverdueGames: jest.fn(async () => options.overdue ?? []),
    findCoveredSlotsWithoutGames: jest.fn(async () => options.slotsWithoutGames ?? []),
    findPlayerPickLeagueIds: jest.fn(async () => new Set(options.playerPick ?? [])),
    findBoxScoreGames: jest.fn(async () => options.boxScoreGames ?? []),
  };
  const sportLeagues = { findEventSynced: jest.fn(async () => options.leagues) };
  const logger = fakeLogger();
  const tick = new SyncTick({
    sportLeagues,
    dueWork,
    jobHistory: jobs,
    jobs: queue,
    registry: registryWith(options.running === false ? null : fakeSportDataProvider()),
    schedule: { getConfig: async () => options.schedule ?? SCHEDULE },
    notifiedProviderCadence: () => options.cadence,
    // Each provider league's own quiet window: a golf round's is hours, a game's minutes.
    quietAfterMs: (providerLeagueId) => (providerLeagueId === PGA_PROVIDER_LEAGUE ? minutes(240) : minutes(20)),
    leagueSendsNotifications: (providerLeagueId) => providerLeagueId !== SCHEDULE_ONLY_PROVIDER_LEAGUE,
    typicalGameMinutes: (providerLeagueId) => (providerLeagueId === UNKNOWN_PROVIDER_LEAGUE ? undefined : TYPICAL_GAME_MINUTES),
    statCorrectionHours: (providerLeagueId) => (providerLeagueId === UNKNOWN_PROVIDER_LEAGUE ? undefined : STAT_CORRECTION_HOURS),
    providerHasPlayerStats: (providerCode) => !(options.noStatsProviders ?? []).includes(providerCode),
    findings,
    jobLock: options.lock === 'elsewhere' ? heldElsewhere() : heldHere(),
    now: () => now,
    logger,
  });
  return {
    tick,
    jobs,
    queue,
    dueWork,
    logger,
    findings,
    advance: (ms: number) => { now = new Date(now.getTime() + ms); },
    /** Every job's type and subject, as queued. */
    queued: () => jobs.rows.map((row) => ({ type: row.type, sportLeagueId: row.sportLeagueId, sportEventId: row.sportEventId })),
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

    expect(await tick.tick()).toBe(3);

    expect(queued()).toEqual(expect.arrayContaining([
      { type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: nfl.id, sportEventId: undefined },
      { type: BackgroundJobType.SYNC_EVENT_FIELD, sportLeagueId: undefined, sportEventId: fieldEvent },
      { type: BackgroundJobType.SYNC_EVENT_SCORES, sportLeagueId: undefined, sportEventId: live.sportEventId },
    ]));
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

  it("reads each league's box scores with its provider league's stat correction window, opening that many hours before now, and none past settlement for a league no Provider row has", async () => {
    const nfl = league();
    const unknown = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: UNKNOWN_PROVIDER_LEAGUE }) });
    const { tick, dueWork } = tickOf({ leagues: [nfl, unknown], playerPick: [nfl.id, unknown.id] });

    await tick.tick();

    expect(dueWork.findBoxScoreGames).toHaveBeenCalledWith(expect.objectContaining({
      leagues: [
        expect.objectContaining({ sportLeagueId: nfl.id, correctionsSince: new Date(NOW.getTime() - STAT_CORRECTION_HOURS * 3_600_000) }),
        expect.objectContaining({ sportLeagueId: unknown.id, correctionsSince: NOW }),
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

  it('raises PROVIDER_PLAN_HAS_NO_STATS for a league offering a contest that picks players on a plan without stats, and queues it no box score job', async () => {
    const nfl = league();
    const { tick, jobs, findings, dueWork } = tickOf({
      leagues: [nfl], playerPick: [nfl.id], noStatsProviders: [nfl.selectedProviderMapping?.providerCode ?? ''],
      boxScoreGames: [{ sportLeagueId: nfl.id, sportEventId: randomUUID(), sportEventRoundMatchGameId: randomUUID() }],
    });

    await tick.tick();

    expect(findings.raiseOfSource).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [expect.objectContaining({
      kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: nfl.id,
    })]);
    expect(dueWork.findBoxScoreGames).not.toHaveBeenCalled();
    expect(jobs.rows.filter((row) => row.type === BackgroundJobType.SYNC_EVENT_BOX_SCORES)).toEqual([]);
  });

  it('queues an event\'s box scores again only once the box score interval has passed since the last', async () => {
    const nfl = league();
    const schedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const event = randomUUID();
    const { tick, advance, finishAll } = tickOf({ leagues: [nfl], playerPick: [nfl.id], schedule, boxScoreGames: [{ sportLeagueId: nfl.id, sportEventId: event, sportEventRoundMatchGameId: randomUUID() }] });
    expect(await tick.tick()).toBe(1);
    finishAll();

    advance(minutes(9));
    expect(await tick.tick()).toBe(0);
    advance(minutes(1));
    expect(await tick.tick()).toBe(1);
  });

  it('queues a league\'s roster sync again only once its roster interval has passed since the last', async () => {
    const nfl = league();
    const schedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const { tick, advance, finishAll, queued } = tickOf({ leagues: [nfl], rostered: [nfl.id], schedule });
    await tick.tick();
    finishAll();

    advance(minutes(1439));
    expect(await tick.tick()).toBe(0);
    advance(minutes(1));
    expect(await tick.tick()).toBe(1);
    expect(queued().filter((job) => job.type === BackgroundJobType.SYNC_LEAGUE_ROSTER)).toHaveLength(2);
  });

  it('queues none of them again on a second tick in the same window, even once the first ones have run', async () => {
    const nfl = league();
    const { tick, jobs, advance, finishAll } = tickOf({
      leagues: [nfl],
      slots: [{ sportLeagueId: nfl.id, startsAt: at(minutes(60)), sportEventId: randomUUID() }],
      live: [liveEvent(nfl.id)],
    });
    await tick.tick();
    finishAll();
    advance(minutes(1));

    expect(await tick.tick()).toBe(0);
    expect(jobs.rows).toHaveLength(3);
  });

  it("still queues an event's scores while a follow-up scores sync waits for later, so a webhook's reconcile never pauses live polling", async () => {
    const nfl = league();
    const live = liveEvent(nfl.id);
    const { tick, queue, queued } = tickOf({ leagues: [nfl], live: [live] });
    await queue.enqueueAll([eventSyncJob(queue, ProviderSyncKind.SCORES, { sportEventId: live.sportEventId }, {
      start: SCHEDULE_START, providerCode: ProviderCode.BALLDONTLIE, runAt: at(minutes(10)), wait: EventSyncWait.RECONCILE,
    })]);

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
    expect(scores).toMatchObject({ trigger: JobTrigger.SCHEDULE, payload: { sportEventId: live.sportEventId } });
    expect(JSON.stringify(jobs.rows.map((row) => [row.payload, row.dedupeKey]))).not.toContain('balldontlie');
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

  it('queues nothing, reading no slots or Games, for a league that is inactive, not synced, or synced from a provider not running here', async () => {
    const stopped = tickOf({ leagues: [league()], running: false });
    expect(await stopped.tick.tick()).toBe(0);
    expect(stopped.dueWork.findLiveEvents).not.toHaveBeenCalled();

    const unsynced = tickOf({ leagues: [league({ isActive: false }), league({ selectedProviderMapping: null })] });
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

    await tick.runTick();

    expect(jobs.rows).toHaveLength(0);
  });

  describe('for a provider that sends webhook notifications (#1499)', () => {
    const cadence = (providerId = 'balldontlie'): NotifiedProviderCadence => ({
      providerIds: [providerId],
      pollIntervalMs: minutes(15),
      roundPollIntervalMs: minutes(2),
    });
    const scoresOnly = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false } };

    it("syncs a notified provider's game event only every 15 minutes, while another provider's keeps the SCORES interval", async () => {
      const notified = league();
      const other = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.BALLDONTLIE, providerId: 'other-feed' }) });
      const [notifiedEvent, otherEvent] = [liveEvent(notified.id), liveEvent(other.id)];
      const { tick, queued, advance, finishAll } = tickOf({
        leagues: [notified, other],
        live: [notifiedEvent, otherEvent],
        schedule: scoresOnly,
        cadence: cadence(),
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

    it('syncs a notified event played as a FIELD (a golf round) every 2 minutes', async () => {
      const pga = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: PGA_PROVIDER_LEAGUE, providerLeagueCode: 'pga' }) });
      const round = liveEvent(pga.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(30)), playedAsField: true }] });
      const { tick, queued, advance, finishAll } = tickOf({ leagues: [pga], live: [round], schedule: scoresOnly, cadence: cadence() });
      await tick.tick();
      finishAll();
      advance(minutes(2));

      await tick.tick();

      expect(queued()).toHaveLength(2);
    });

    it("keeps the SCORES interval for a league subscribed to no webhook events, and never warns it quiet, though its provider's other leagues are notified", async () => {
      const f1 = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: SCHEDULE_ONLY_PROVIDER_LEAGUE, providerLeagueCode: 'f1' }) });
      const race = liveEvent(f1.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(30)), playedAsField: true }] });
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
      const quiet = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(20)), playedAsField: false }] });
      const { tick, logger, advance } = tickOf({ leagues: [nfl], live: [quiet], schedule: scoresOnly, cadence: cadence() });
      const warnings = (): unknown[][] => callsLogging(logger.warn, 'ingestion.providerNotifications.quiet');

      await tick.tick();
      advance(minutes(1));
      await tick.tick();

      expect(warnings()).toHaveLength(1);
    });

    it('takes each league\'s own quiet window, and never warns about an event whose provider sends no notifications', async () => {
      const pga = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: PGA_PROVIDER_LEAGUE, providerLeagueCode: 'pga' }) });
      const round = liveEvent(pga.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(20)), playedAsField: true }] });
      const notified = tickOf({ leagues: [pga], live: [round], schedule: scoresOnly, cadence: cadence() });
      const unnotified = tickOf({ leagues: [league()], live: [liveEvent(randomUUID())], schedule: scoresOnly });

      await notified.tick.tick();
      await unnotified.tick.tick();

      expect(notified.logger.warn).not.toHaveBeenCalled();
      expect(unnotified.logger.warn).not.toHaveBeenCalled();
    });
  });

  describe('the quiet live scores finding (#2094)', () => {
    const scoresOnly = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false } };
    const raisedEvents = (findings: { raiseOfSource: { mock: { calls: Array<Parameters<ProviderSyncFindingService['raiseOfSource']>> } } }) => findings.raiseOfSource.mock.calls.flatMap(([, raises]) => raises.map((raise) => raise.sportEventId));

    it('raises nothing for an event in play whose scores have been quiet for less than its league\'s window, as between scoring plays', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(10)) });
      const { tick, findings } = tickOf({ leagues: [nfl], live: [live], schedule: scoresOnly });

      await tick.tick();

      expect(findings.raiseOfSource).not.toHaveBeenCalled();
    });

    it('raises a WARNING on the event under its provider once its scores have been quiet past its league\'s window, and again on each later tick while they stay quiet, so a tick that runs late still raises it', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(23)) });
      const { tick, findings, advance } = tickOf({ leagues: [nfl], live: [live], schedule: scoresOnly });

      await tick.tick();
      advance(minutes(1));
      await tick.tick();

      expect(findings.raiseOfSource).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfSource).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'NO_PROVIDER_LIVE_SCORES', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: live.sportEventId, providerValue: null, providerValueName: null,
      }]);
    });

    it('still queues the scores sync and logs the failure when raising No live scores fails', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(20)) });
      const { tick, findings, logger, queued } = tickOf({ leagues: [nfl], live: [live], schedule: scoresOnly });
      findings.raiseOfSource.mockRejectedValueOnce(new Error('findings write failed'));

      await tick.tick();

      expect(queued()).toContainEqual({ type: BackgroundJobType.SYNC_EVENT_SCORES, sportLeagueId: undefined, sportEventId: live.sportEventId });
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.quietLiveScoresFailed' }), expect.any(String));
    });

    it('counts quiet from when play got under way when the scores never changed, and from a later notification when there was one', async () => {
      const nfl = league();
      const neverChanged = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(20)), playedAsField: false }] });
      const heardLately = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(60)), playedAsField: false }], lastHeardAt: at(-minutes(5)) });
      const { tick, findings } = tickOf({ leagues: [nfl], live: [neverChanged, heardLately], schedule: scoresOnly });

      await tick.tick();

      expect(raisedEvents(findings)).toEqual([neverChanged.sportEventId]);
    });

    it('takes each provider league\'s own window: a golf round quiet for an hour raises nothing', async () => {
      const pga = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: PGA_PROVIDER_LEAGUE, providerLeagueCode: 'pga' }) });
      const round = liveEvent(pga.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(60)), playedAsField: true }] });
      const { tick, findings } = tickOf({ leagues: [pga], live: [round], schedule: scoresOnly });

      await tick.tick();

      expect(findings.raiseOfSource).not.toHaveBeenCalled();
    });

    it('raises nothing for an event with no Game under way yet, nor while live score syncs are off', async () => {
      const nfl = league();
      const notStarted = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: null, playedAsField: false }] });
      const quiet = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(20)), playedAsField: false }] });
      const started = tickOf({ leagues: [nfl], live: [notStarted], schedule: scoresOnly });
      const off = tickOf({ leagues: [nfl], live: [quiet], schedule: { ...scoresOnly, SCORES: { ...SCHEDULE.SCORES, enabled: false } } });

      await started.tick.tick();
      await off.tick.tick();

      expect(started.findings.raiseOfSource).not.toHaveBeenCalled();
      expect(off.findings.raiseOfSource).not.toHaveBeenCalled();
    });
  });

  describe('the Game result overdue finding (#2013)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    /** A Game of the league that should have ended `endedAgoMs` ago (its start plus the typical length), mapped at BALLDONTLIE. */
    const overdueGame = (sportLeagueId: string, externalId: string, endedAgoMs: number, overrides: Partial<OverdueGameView> = {}): OverdueGameView => ({
      sportEventId: randomUUID(),
      sportLeagueId,
      status: MatchStatus.SCHEDULED,
      scheduledDate: at(-endedAgoMs - minutes(TYPICAL_GAME_MINUTES)),
      providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId }],
      ...overrides,
    });

    it('raises a WARNING under the Game\'s provider id once its wait has run out, even when the tick that crossed the wait was skipped, and again on each later tick', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-game-1', OVERDUE_AFTER_MS + minutes(5), { status: MatchStatus.IN_PROGRESS });
      const { tick, findings, advance } = tickOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await tick.tick();
      advance(minutes(1));
      await tick.tick();

      expect(findings.raiseOfSource).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfSource).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'GAME_OVERDUE', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: game.sportEventId, providerValue: 'bdl-game-1', providerValueName: null,
      }]);
    });

    it('still raises it more than a whole wait later while the Game stays unfinished', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-game-1', 2 * OVERDUE_AFTER_MS + minutes(7));
      const { tick, findings } = tickOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await tick.tick();

      expect(findings.raiseOfSource).toHaveBeenCalledTimes(1);
    });

    it('raises nothing for a Game within its typical length plus the wait, a finished one, or one with no start', async () => {
      const nfl = league();
      const { tick, findings } = tickOf({
        leagues: [nfl],
        schedule: offSchedule,
        overdue: [
          overdueGame(nfl.id, 'not-yet', OVERDUE_AFTER_MS - minutes(1)),
          overdueGame(nfl.id, 'final', OVERDUE_AFTER_MS + 30_000, { status: MatchStatus.COMPLETED }),
          overdueGame(nfl.id, 'unscheduled', OVERDUE_AFTER_MS + 30_000, { scheduledDate: null }),
        ],
      });

      await tick.tick();

      expect(findings.raiseOfSource).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', nfl.selectedProviderMapping?.providerId, []);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, []);
    });

    it('judges a Game by its own league\'s typical length, and skips one whose league has none or that its league\'s provider has no id for', async () => {
      const nfl = league();
      const unknown = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: UNKNOWN_PROVIDER_LEAGUE }) });
      const { tick, findings } = tickOf({
        leagues: [nfl, unknown],
        schedule: offSchedule,
        overdue: [
          overdueGame(unknown.id, 'no-length', OVERDUE_AFTER_MS + 30_000),
          overdueGame(nfl.id, 'unmapped', OVERDUE_AFTER_MS + 30_000, { providerGameIds: [] }),
        ],
      });

      await tick.tick();

      expect(findings.raiseOfSource).not.toHaveBeenCalled();
    });

    it('resolves the provider\'s other overdue findings on every tick, keeping and raising again those of the Games still overdue', async () => {
      const nfl = league();
      const nba = league();
      const { tick, findings } = tickOf({
        leagues: [nfl, nba],
        schedule: offSchedule,
        overdue: [
          overdueGame(nfl.id, 'still-late', OVERDUE_AFTER_MS + minutes(10)),
          overdueGame(nba.id, 'also-late', 3 * OVERDUE_AFTER_MS + minutes(10)),
        ],
      });

      await tick.tick();

      expect(findings.raiseOfSource).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [
        expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'still-late' }),
        expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'also-late' }),
      ]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledTimes(2);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', nfl.selectedProviderMapping?.providerId, ['still-late', 'also-late']);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, []);
    });

    it('raises GAME_POSTPONED_NO_DATE, not GAME_OVERDUE, for a Game the feed postponed that still has no new date a whole postponed wait after its start', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) });
      const { tick, findings } = tickOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await tick.tick();

      expect(findings.raiseOfSource).toHaveBeenCalledTimes(1);
      expect(findings.raiseOfSource).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'GAME_POSTPONED_NO_DATE', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: game.sportEventId, providerValue: 'bdl-postponed', providerValueName: null,
      }]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, ['bdl-postponed']);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', nfl.selectedProviderMapping?.providerId, []);
    });

    it('raises nothing yet for a Game postponed within the postponed wait, though a scheduled Game that old would be overdue', async () => {
      const nfl = league();
      const { tick, findings } = tickOf({
        leagues: [nfl],
        schedule: offSchedule,
        overdue: [overdueGame(nfl.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, scheduledDate: at(-OVERDUE_AFTER_MS - minutes(TYPICAL_GAME_MINUTES) - 30_000) })],
      });

      await tick.tick();

      expect(findings.raiseOfSource).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, []);
    });

    it('raises a postponed Game\'s finding even in a league with no typical game length, since the postponed wait is the same for every league', async () => {
      const unknown = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: UNKNOWN_PROVIDER_LEAGUE }) });
      const { tick, findings } = tickOf({
        leagues: [unknown],
        schedule: offSchedule,
        overdue: [overdueGame(unknown.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) })],
      });

      await tick.tick();

      expect(findings.raiseOfSource).toHaveBeenCalledWith(unknown.selectedProviderMapping?.providerId, [expect.objectContaining({ kind: 'GAME_POSTPONED_NO_DATE' })]);
    });

    it('still queues the due syncs and logs the failure when the overdue check fails', async () => {
      const nfl = league();
      const { tick, findings, logger, queued } = tickOf({ leagues: [nfl], overdue: [overdueGame(nfl.id, 'late', OVERDUE_AFTER_MS + 30_000)] });
      findings.raiseOfSource.mockRejectedValueOnce(new Error('findings write failed'));

      await tick.tick();

      expect(queued()).toContainEqual({ type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: nfl.id, sportEventId: undefined });
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.overdueGamesFailed' }), expect.any(String));
    });
  });
  describe('the covered slot with no Games finding (#2383)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const slotEnded = (sportLeagueId: string, seasonSlotId: string, agoMs: number): CoveredSlotWithoutGamesView => ({ sportLeagueId, seasonSlotId, endsAt: at(-agoMs) });

    it('raises one WARNING SLOT_HAS_NO_GAMES naming the Season slot once a whole overdue wait has passed since its end, even when the tick that crossed it was skipped, and again on each later tick', async () => {
      const nfl = league();
      const { tick, findings, advance } = tickOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS + minutes(5))] });

      await tick.tick();
      advance(minutes(1));
      await tick.tick();

      expect(findings.raiseOfSource).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfSource).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'SLOT_HAS_NO_GAMES', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, seasonSlotId: 'week-9', providerValue: null, providerValueName: null,
      }]);
    });

    it('raises nothing yet for a slot that ended less than the overdue wait ago, and keeps its finding open', async () => {
      const nfl = league();
      const { tick, findings } = tickOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS - minutes(1))] });

      await tick.tick();

      expect(findings.raiseOfSource).not.toHaveBeenCalled();
      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, ['week-9']);
    });

    it('resolves the provider\'s other slot findings on every tick, keeping those of every league\'s slots still without Games, and all of them when none is left', async () => {
      const nfl = league();
      const nba = league();
      const { tick, findings, dueWork } = tickOf({
        leagues: [nfl, nba],
        schedule: offSchedule,
        slotsWithoutGames: [slotEnded(nfl.id, 'week-9', minutes(10)), slotEnded(nba.id, 'round-2', minutes(20))],
      });

      await tick.tick();
      jest.mocked(dueWork.findCoveredSlotsWithoutGames).mockResolvedValueOnce([]);
      await tick.tick();

      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenNthCalledWith(1, nfl.selectedProviderMapping?.providerId, ['week-9', 'round-2']);
      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenNthCalledWith(2, nfl.selectedProviderMapping?.providerId, []);
    });

    it('still queues the due syncs and logs the failure when the slot check fails', async () => {
      const nfl = league();
      const { tick, findings, logger, queued } = tickOf({ leagues: [nfl], slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS + 30_000)] });
      findings.resolveSlotsWithoutGamesNoLongerHeld.mockRejectedValueOnce(new Error('findings write failed'));

      await tick.tick();

      expect(queued()).toContainEqual({ type: BackgroundJobType.SYNC_LEAGUE_EVENTS, sportLeagueId: nfl.id, sportEventId: undefined });
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.slotsWithoutGamesFailed' }), expect.any(String));
    });
  });
});
