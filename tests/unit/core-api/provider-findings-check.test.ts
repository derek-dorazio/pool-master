/**
 * Unit tests: the provider findings check (#2921), the CHECK_PROVIDER_FINDINGS job the sync tick
 * queues per provider. It raises and resolves the provider's clock-driven findings, with fake reads
 * of the Games, slots and live events and a fake findings service.
 */

import { randomUUID } from 'node:crypto';
import type { CompletedFieldEventView, CoveredSlotAwaitingSettleView, CoveredSlotWithoutGamesView, CoveredSlotWithoutStartView, EventSyncedLeague, GameNotStartedView, LeagueSlotInProgressView, LiveEventView, OverdueGameView, ProviderDocumentLoadTime, ProviderLeaguePace, SeasonScheduleUnstatedView, SeasonSpanView, SlotNoEventPlaysView, SyncDueWorkReader, UndatedGameView } from '@poolmaster/shared/db';
import { BackgroundJobStatus, BackgroundJobSubjectKind, BackgroundJobType, JobTrigger, MatchStatus, OVERDUE_AFTER_MS, type BackgroundJob, ScoringFamily, POSTPONED_NO_DATE_AFTER_MS, ProviderCode, SeasonSlotStatus, START_GRACE_MS, StartPrecision, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncKind, ProviderSyncStart, type ProviderLoadExpectation, type SportLeague, type SportLeagueProviderMapping, providerRowOf, type ProviderRowRef } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { ProviderFindingsCheck } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-check';
import type { GameFindingKind, LeagueFindingKind, ProviderSyncFindingService, SeasonFindingKind, SlotFindingKind } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { mockFn } from '../../support/mock-fn';
import { buildEventSyncedLeague, buildProviderMapping } from '../../factories';
import { inParts } from '../../support/fetch-then-write';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';

const NOW = new Date('2026-11-27T18:00:00.000Z');
const minutes = (count: number) => count * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
/** When a Game was placed long before it was due: GAME_OVERDUE's wait runs from its expected end (#3278). */
const PLACED_EARLY = at(-30 * 24 * 60 * 60 * 1000);
/** The next-start grace and the watch horizon (#3063): a day, and two. */
const NEXT_START_GRACE_MS = minutes(24 * 60);
const START_WATCH_HORIZON_MS = minutes(48 * 60);

/** A golf provider league's quiet window: a round's wait for its first finisher is hours, a game's minutes. */
const PGA_PACE = { quietAfterMinutes: 240 };
/** Every other provider league's typical game length. */
const TYPICAL_GAME_MINUTES = 180;
const DAY_MINUTES = 24 * 60;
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

/** A synced league as the check reads it, with its provider league's pace (#3384). */
function league(overrides: Partial<SportLeague> & { eventsMapping?: SportLeagueProviderMapping } = {}, pace: Partial<ProviderLeaguePace> = {}): EventSyncedLeague {
  return buildEventSyncedLeague({
    id: randomUUID(),
    isActive: true,
    eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'nfl' }),
    ...overrides,
  }, { typicalGameMinutes: TYPICAL_GAME_MINUTES, ...pace });
}

/** A league whose provider's plan has no player stats. */
const NO_STATS = { provider: { syncStart: ProviderSyncStart.SCHEDULED, hasPlayerStats: false } };

/** A kickoff the feed sent with its time; null for none. */
const timedKickoff = (kickoff: Date | null) => (kickoff === null ? null : { at: kickoff, precision: StartPrecision.DATE_TIME });

function liveEvent(sportLeagueId: string, overrides: Partial<LiveEventView> = {}): LiveEventView {
  return {
    sportEventId: randomUUID(),
    sportLeagueId,
    timeZone: 'UTC',
    games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(30))), playStartedAt: null, playedAsField: false }],
    lastHeardAt: null,
    lastScoresChangedAt: null,
    ...overrides,
  };
}

/** The check over fake reads (the leagues given are those its run reads as synced), and its job's run for BALLDONTLIE. */
function checkOf(options: {
  leagues: EventSyncedLeague[];
  live?: LiveEventView[];
  schedule?: typeof SCHEDULE;
  /** The Games the overdue read gives: by default none. */
  overdue?: OverdueGameView[];
  /** The covered slots past their start with no Game: by default none. */
  slotsWithoutGames?: CoveredSlotWithoutGamesView[];
  /** The covered slots with no posted start: by default none. */
  slotsWithoutStart?: CoveredSlotWithoutStartView[];
  /** The covered Games with no kickoff: by default none. */
  undatedGames?: UndatedGameView[];
  /** The Games past a timed kickoff still scheduled: by default none. */
  pastKickoff?: GameNotStartedView[];
  /** The leagues offering a contest that picks players: by default none. */
  playerPick?: string[];
  /** The covered slots whose play is over and which have not settled: by default none. */
  awaitingSettle?: CoveredSlotAwaitingSettleView[];
  /** The open failed jobs the Findings read gives for the settle job type: by default none. */
  openFailures?: BackgroundJob[];
  /** The leagues' Seasons not ended: by default one per league running a year past NOW. */
  seasons?: SeasonSpanView[];
  /** How many findings each raise opens: by default as many as it raises. */
  opens?: (raises: readonly unknown[]) => number;
  /** The leagues with a Season slot in progress, and since when: by default none. */
  inProgress?: LeagueSlotInProgressView[];
  /** When each provider league's newest document of a kind was loaded: by default never. */
  loads?: ProviderDocumentLoadTime[];
  /** The completed FIELD events within their correction window: by default none. */
  completedFieldEvents?: CompletedFieldEventView[];
  /** The Seasons not stated complete with no slot an event plays left to start: by default none. */
  seasonsUnstated?: SeasonScheduleUnstatedView[];
  /** The real slots no event plays whose fed end has passed: by default none. */
  slotsNoEventPlays?: SlotNoEventPlaysView[];
}) {
  const findings = {
    raiseOfProviderCounted: mockFn<ProviderSyncFindingService['raiseOfProviderCounted']>(async (_provider, raises) => (options.opens ?? ((all) => all.length))(raises)),
    resolveGameFindingsNoLongerHeld: jest.fn(async (_kind: GameFindingKind, _provider: ProviderRowRef, _heldGameIds: readonly string[]) => 0),
    resolveSlotFindingsNoLongerHeld: jest.fn(async (_kind: SlotFindingKind, _provider: ProviderRowRef, _heldSeasonSlotIds: readonly string[]) => 0),
    resolveLeagueFindingsNoLongerHeld: jest.fn(async (_kind: LeagueFindingKind, _provider: ProviderRowRef, _heldSportLeagueIds: readonly string[]) => 0),
    resolveSeasonFindingsNoLongerHeld: jest.fn(async (_kind: SeasonFindingKind, _provider: ProviderRowRef, _heldSportLeagueSeasonIds: readonly string[]) => 0),
    resolveLoadOverdueNoLongerHeld: jest.fn(async (_provider: ProviderRowRef, _held: readonly { sportLeagueId: string; syncKind: ProviderSyncKind }[]) => 0),
    resolveEventRoundsNotScoredNoLongerHeld: jest.fn(async (_provider: ProviderRowRef, _read: { sportEventIds: readonly string[]; held: readonly { sportEventId: string; seasonSlotId: string }[] }) => 0),
  };
  const documents = { findNewestLoadTimes: jest.fn(async (_providerLeagueIds: readonly string[]) => options.loads ?? []) };
  let now = NOW;
  const dueWork: Pick<SyncDueWorkReader, 'findLiveEvents' | 'findLeaguesWithSlotInProgress' | 'findOverdueGames' | 'findCoveredSlotsWithoutGames' | 'findCoveredSlotsWithoutStart' | 'findCoveredSlotsAwaitingSettle' | 'findUndatedCoveredGames' | 'findGamesPastKickoff' | 'findPlayerPickLeagueIds' | 'findSeasonSpans' | 'findCompletedFieldEvents' | 'findSeasonsWithNoSlotToStart' | 'findSlotsNoEventPlays'> = {
    findSeasonsWithNoSlotToStart: jest.fn(async () => options.seasonsUnstated ?? []),
    findSlotsNoEventPlays: jest.fn(async () => options.slotsNoEventPlays ?? []),
    findLiveEvents: jest.fn(async () => options.live ?? []),
    findLeaguesWithSlotInProgress: jest.fn(async () => options.inProgress ?? []),
    findOverdueGames: jest.fn(async () => options.overdue ?? []),
    findCoveredSlotsWithoutGames: jest.fn(async () => options.slotsWithoutGames ?? []),
    findCoveredSlotsWithoutStart: jest.fn(async () => options.slotsWithoutStart ?? []),
    findCoveredSlotsAwaitingSettle: jest.fn(async () => options.awaitingSettle ?? []),
    findSeasonSpans: jest.fn(async ({ leagues }) => options.seasons
      ?? leagues.map((synced) => ({ sportLeagueId: synced.sportLeagueId, startsAt: at(-minutes(DAY_MINUTES * 100)), endsAt: at(minutes(DAY_MINUTES * 365)) }))),
    findUndatedCoveredGames: jest.fn(async () => options.undatedGames ?? []),
    findGamesPastKickoff: jest.fn(async () => options.pastKickoff ?? []),
    findPlayerPickLeagueIds: jest.fn(async () => new Set(options.playerPick ?? [])),
    findCompletedFieldEvents: jest.fn(async () => options.completedFieldEvents ?? []),
  };
  const failedJobs = { findOpenFailedOfTypes: jest.fn(async (_types: readonly BackgroundJobType[]) => options.openFailures ?? []) };
  const check = new ProviderFindingsCheck({
    failedJobs,
    sportLeagues: { findEventSynced: jest.fn(async () => options.leagues) },
    dueWork,
    registry: registryWith(fakeSportDataProvider()),
    schedule: { getConfig: async () => options.schedule ?? SCHEDULE },
    documents,
    findings,
    now: () => now,
  });
  return {
    check,
    run: () => inParts(check.parts({ providerCode: ProviderCode.BALLDONTLIE })),
    findings,
    dueWork,
    documents,
    failedJobs,
    advance: (ms: number) => { now = new Date(now.getTime() + ms); },
  };
}

describe('ProviderFindingsCheck', () => {
  describe('the quiet live scores finding (#2094)', () => {
    const scoresOnly = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false } };
    const raisedEvents = (findings: { raiseOfProviderCounted: { mock: { calls: Array<Parameters<ProviderSyncFindingService['raiseOfProviderCounted']>> } } }) => findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises.map((raise) => raise.sportEventId));

    it('raises nothing for an event in play whose scores have been quiet for less than its league\'s window, as between scoring plays', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(45))), playStartedAt: null, playedAsField: false }], lastScoresChangedAt: at(-minutes(10)) });
      const { run, findings } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalled();
    });

    it('raises a WARNING on the event under its provider once its scores have been quiet past its league\'s window, and again on each later run while they stay quiet, so a run that comes late still raises it', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(45))), playStartedAt: null, playedAsField: false }], lastScoresChangedAt: at(-minutes(23)) });
      const { run, findings, advance } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });

      await run();
      advance(minutes(1));
      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'NO_PROVIDER_LIVE_SCORES', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: live.sportEventId, providerValue: null, providerValueName: null,
      }]);
    });

    it('fails the job for good when raising No live scores fails, so the next tick queues it afresh, and still runs every other check', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(45))), playStartedAt: null, playedAsField: false }], lastScoresChangedAt: at(-minutes(20)) });
      const { run, findings } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });
      findings.raiseOfProviderCounted.mockRejectedValueOnce(new Error('findings write failed'));

      const failure = run();
      await expect(failure).rejects.toBeInstanceOf(PermanentBackgroundJobError);
      await expect(failure).rejects.toThrow('Could not raise No live scores for the quiet events in play');

      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalled();
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalled();
    });

    it('commits each check in a unit of its own, so a failed check is undone alone and the job answers no counts', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(45))), playStartedAt: null, playedAsField: false }], lastScoresChangedAt: at(-minutes(20)) });
      const { check, findings } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });
      findings.raiseOfProviderCounted.mockRejectedValueOnce(new Error('findings write failed'));
      const units: string[] = [];
      const unitOfWork = { run: async <T>(work: () => Promise<T>) => { units.push('open'); try { return await work(); } finally { units.push('end'); } } };

      const plan = await check.parts({ providerCode: ProviderCode.BALLDONTLIE });
      await expect(inParts(Promise.resolve(plan), unitOfWork)).rejects.toBeInstanceOf(PermanentBackgroundJobError);

      // One unit per check, then the closing one.
      expect(units).toHaveLength((plan.parts.length + 1) * 2);
      expect(plan.parts.map((part) => part.name)).toContain(`ingestion.syncFinding.quietLiveScoresFailed:${providerRowOf(nfl.eventsMapping).id}`);
    });

    it('leaves out of its counts a check whose write ran but whose unit did not commit, since nothing it counted was kept', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(45))), playStartedAt: null, playedAsField: false }], lastScoresChangedAt: at(-minutes(20)) });
      const { check, findings } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });
      const quiet = `ingestion.syncFinding.quietLiveScoresFailed:${providerRowOf(nfl.eventsMapping).id}`;
      const plan = await check.parts({ providerCode: ProviderCode.BALLDONTLIE });
      // Every check's write runs, the quiet scores one raising one finding; then its commit fails.
      for (const part of plan.parts) if (part.write !== undefined) await part.write();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledTimes(1);
      await expect(plan.close([])).resolves.toMatchObject({ result: { opened: 1 } });
      await expect(plan.close([{ name: quiet, error: new Error('commit failed') }])).resolves.toBe(DISCARD_BACKGROUND_JOB);
    });

    it('counts quiet from when play got under way when the scores never changed, and from a later notification when there was one', async () => {
      const nfl = league();
      const neverChanged = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(20))), playStartedAt: null, playedAsField: false }] });
      const heardLately = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(60))), playStartedAt: null, playedAsField: false }], lastHeardAt: at(-minutes(5)) });
      const { run, findings } = checkOf({ leagues: [nfl], live: [neverChanged, heardLately], schedule: scoresOnly });

      await run();

      expect(raisedEvents(findings)).toEqual([neverChanged.sportEventId]);
    });

    it('takes each provider league\'s own window: a golf round quiet for an hour raises nothing', async () => {
      const pga = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueCode: 'pga' }) }, PGA_PACE);
      const round = liveEvent(pga.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(60))), playStartedAt: null, playedAsField: true }] });
      const { run, findings } = checkOf({ leagues: [pga], live: [round], schedule: scoresOnly });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalled();
    });

    it("raises nothing for a day-only Game with no recorded play start, nor for one whose play was recorded as started a minute ago though its day began hours before, and raises for one recorded as started before the quiet wait (#3098, #3558)", async () => {
      const nfl = league();
      const day = { at: new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), NOW.getUTCDate())), precision: StartPrecision.DATE };
      const gameOf = (playStartedAt: Date | null) => ({ status: MatchStatus.IN_PROGRESS, kickoff: day, playStartedAt, playedAsField: false });
      const unstarted = checkOf({ leagues: [nfl], live: [liveEvent(nfl.id, { timeZone: 'America/New_York', games: [{ ...gameOf(null), status: MatchStatus.SCHEDULED }] })], schedule: scoresOnly });
      const justStarted = checkOf({ leagues: [nfl], live: [liveEvent(nfl.id, { timeZone: 'America/New_York', games: [gameOf(at(-minutes(1)))] })], schedule: scoresOnly });
      const longStarted = checkOf({ leagues: [nfl], live: [liveEvent(nfl.id, { timeZone: 'America/New_York', games: [gameOf(at(-minutes(30)))] })], schedule: scoresOnly });

      await unstarted.run();
      await justStarted.run();
      await longStarted.run();

      expect(unstarted.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(justStarted.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(longStarted.findings.raiseOfProviderCounted).toHaveBeenCalled();
    });

    it('raises nothing for an event with no Game under way yet, nor while live score syncs are off', async () => {
      const nfl = league();
      const notStarted = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(null), playStartedAt: null, playedAsField: false }] });
      const quiet = liveEvent(nfl.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(20))), playStartedAt: null, playedAsField: false }] });
      const started = checkOf({ leagues: [nfl], live: [notStarted], schedule: scoresOnly });
      const off = checkOf({ leagues: [nfl], live: [quiet], schedule: { ...scoresOnly, SCORES: { ...SCHEDULE.SCORES, enabled: false } } });

      await started.run();
      await off.run();

      expect(started.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(off.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
    });
  });

  describe('the Game result overdue finding (#2013)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    /** A Game of the league that should have ended `endedAgoMs` ago (its start plus the typical length), mapped at BALLDONTLIE. */
    const overdueGame = (sportLeagueId: string, externalId: string, endedAgoMs: number, overrides: Partial<OverdueGameView> = {}): OverdueGameView => ({
      sportEventId: randomUUID(),
      sportLeagueId,
      status: MatchStatus.SCHEDULED,
      latestStart: at(-endedAgoMs - minutes(TYPICAL_GAME_MINUTES)),
      placedAt: PLACED_EARLY,
      providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId }],
      ...overrides,
    });

    it('raises a WARNING under the Game\'s provider id once its wait has run out, even when the run that crossed the wait was skipped, and again on each later run', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-game-1', OVERDUE_AFTER_MS + minutes(5), { status: MatchStatus.IN_PROGRESS });
      const { run, findings, advance } = checkOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await run();
      advance(minutes(1));
      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'GAME_OVERDUE', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: game.sportEventId, providerValue: 'bdl-game-1', providerValueName: null,
      }]);
    });

    it('still raises it more than a whole wait later while the Game stays unfinished', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-game-1', 2 * OVERDUE_AFTER_MS + minutes(7));
      const { run, findings } = checkOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledTimes(1);
    });

    it('raises nothing for a Game within its typical length plus the wait, a finished one, or one with no start', async () => {
      const nfl = league();
      const { run, findings } = checkOf({
        leagues: [nfl],
        schedule: offSchedule,
        overdue: [
          overdueGame(nfl.id, 'not-yet', OVERDUE_AFTER_MS - minutes(1)),
          overdueGame(nfl.id, 'final', OVERDUE_AFTER_MS + 30_000, { status: MatchStatus.COMPLETED }),
          overdueGame(nfl.id, 'unscheduled', OVERDUE_AFTER_MS + 30_000, { latestStart: null }),
        ],
      });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', providerRowOf(nfl.eventsMapping), []);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', providerRowOf(nfl.eventsMapping), []);
    });

    it('judges a Game by its own league\'s typical length, and skips one that its league\'s provider has no id for', async () => {
      const nfl = league();
      const allDay = league({}, { typicalGameMinutes: DAY_MINUTES });
      const { run, findings } = checkOf({
        leagues: [nfl, allDay],
        schedule: offSchedule,
        overdue: [
          overdueGame(allDay.id, 'still-playing', OVERDUE_AFTER_MS + 30_000),
          overdueGame(nfl.id, 'unmapped', OVERDUE_AFTER_MS + 30_000, { providerGameIds: [] }),
        ],
      });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalled();
    });

    it('resolves the provider\'s other overdue findings on every run, keeping and raising again those of the Games still overdue', async () => {
      const nfl = league();
      const nba = league();
      const { run, findings } = checkOf({
        leagues: [nfl, nba],
        schedule: offSchedule,
        overdue: [
          overdueGame(nfl.id, 'still-late', OVERDUE_AFTER_MS + minutes(10)),
          overdueGame(nba.id, 'also-late', 3 * OVERDUE_AFTER_MS + minutes(10)),
        ],
      });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [
        expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'still-late' }),
        expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'also-late' }),
      ]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledTimes(4);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', providerRowOf(nfl.eventsMapping), ['still-late', 'also-late']);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', providerRowOf(nfl.eventsMapping), []);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', providerRowOf(nfl.eventsMapping), []);
    });

    it('raises GAME_POSTPONED_NO_DATE, not GAME_OVERDUE, for a Game the feed postponed that still has no new date a whole postponed wait after its start', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, latestStart: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) });
      const { run, findings } = checkOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledTimes(1);
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'GAME_POSTPONED_NO_DATE', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: game.sportEventId, providerValue: 'bdl-postponed', providerValueName: null,
      }]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', providerRowOf(nfl.eventsMapping), ['bdl-postponed']);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', providerRowOf(nfl.eventsMapping), []);
    });

    it('raises nothing yet for a Game postponed within the postponed wait, though a scheduled Game that old would be overdue', async () => {
      const nfl = league();
      const { run, findings } = checkOf({
        leagues: [nfl],
        schedule: offSchedule,
        overdue: [overdueGame(nfl.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, latestStart: at(-OVERDUE_AFTER_MS - minutes(TYPICAL_GAME_MINUTES) - 30_000) })],
      });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', providerRowOf(nfl.eventsMapping), []);
    });

    it('raises a postponed Game\'s finding in a league whose games run all day too, since the postponed wait is the same for every league', async () => {
      const unknown = league({}, { typicalGameMinutes: DAY_MINUTES });
      const { run, findings } = checkOf({
        leagues: [unknown],
        schedule: offSchedule,
        overdue: [overdueGame(unknown.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, latestStart: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) })],
      });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(unknown.eventsMapping), [expect.objectContaining({ kind: 'GAME_POSTPONED_NO_DATE' })]);
    });

    it('still checks the covered slots and fails the job for good when the overdue check fails', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], overdue: [overdueGame(nfl.id, 'late', OVERDUE_AFTER_MS + 30_000)] });
      findings.raiseOfProviderCounted.mockRejectedValueOnce(new Error('findings write failed'));

      const failure = run();
      await expect(failure).rejects.toBeInstanceOf(PermanentBackgroundJobError);
      await expect(failure).rejects.toThrow('Could not raise or resolve the overdue and postponed Game findings');

      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', providerRowOf(nfl.eventsMapping), []);
    });
  });
  describe('the covered slot with no Games finding (#2383)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    // A one-day slot: its posted start is its end.
    const slotEnded = (sportLeagueId: string, seasonSlotId: string, agoMs: number): CoveredSlotWithoutGamesView => ({ sportLeagueId, seasonSlotId, startsAt: at(-agoMs), endsAt: at(-agoMs) });

    it('raises one WARNING SLOT_HAS_NO_GAMES naming the Season slot once a whole overdue wait has passed since its end, even when the run that crossed it was skipped, and again on each later run', async () => {
      const nfl = league();
      const { run, findings, advance } = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS + minutes(5))] });

      await run();
      advance(minutes(1));
      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'SLOT_HAS_NO_GAMES', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, seasonSlotId: 'week-9', providerValue: null, providerValueName: null,
      }]);
    });

    it('raises no SLOT_HAS_NO_GAMES yet for a slot that ended less than the overdue wait ago, and keeps its finding open, while the slot started with no games holds its own', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS - minutes(1))] });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [expect.objectContaining({ kind: 'SLOT_GAMES_NOT_PLACED_AT_START', seasonSlotId: 'week-9' })]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', providerRowOf(nfl.eventsMapping), ['week-9']);
    });

    it('resolves the provider\'s other slot findings on every run, keeping those of every league\'s slots still without Games, and all of them when none is left', async () => {
      const nfl = league();
      const nba = league();
      const { run, findings, dueWork } = checkOf({
        leagues: [nfl, nba],
        schedule: offSchedule,
        slotsWithoutGames: [slotEnded(nfl.id, 'week-9', minutes(10)), slotEnded(nba.id, 'round-2', minutes(20))],
      });

      await run();
      jest.mocked(dueWork.findCoveredSlotsWithoutGames).mockResolvedValueOnce([]);
      await run();

      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', providerRowOf(nfl.eventsMapping), ['week-9', 'round-2']);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', providerRowOf(nfl.eventsMapping), []);
    });

    it('still checks the Games and fails the job for good when the slot check fails', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS + 30_000)] });
      findings.resolveSlotFindingsNoLongerHeld.mockImplementation(async (kind) => {
        if (kind === 'SLOT_HAS_NO_GAMES') throw new Error('findings write failed');
        return 0;
      });

      const failure = run();
      await expect(failure).rejects.toBeInstanceOf(PermanentBackgroundJobError);
      await expect(failure).rejects.toThrow('Could not raise or resolve the covered slots with no Games');

      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledTimes(4);
    });
  });
  describe('the slot started with no games finding (#3064)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    /** A week slot that started `startedAgoMs` ago and ends three days after its start. */
    const weekStarted = (sportLeagueId: string, seasonSlotId: string, startedAgoMs: number): CoveredSlotWithoutGamesView => ({
      sportLeagueId, seasonSlotId, startsAt: at(-startedAgoMs), endsAt: at(-startedAgoMs + 3 * 24 * 60 * 60_000),
    });

    it('raises one WARNING SLOT_GAMES_NOT_PLACED_AT_START naming the slot once the start grace has passed with no Game placed, and keeps it open but raises nothing within the grace', async () => {
      const nfl = league();
      const late = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [weekStarted(nfl.id, 'week-15', START_GRACE_MS)] });
      const early = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [weekStarted(nfl.id, 'week-15', START_GRACE_MS - minutes(1))] });

      await late.run();
      await early.run();

      expect(late.findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'SLOT_GAMES_NOT_PLACED_AT_START', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, seasonSlotId: 'week-15', providerValue: null, providerValueName: null,
      }]);
      expect(early.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(early.findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_GAMES_NOT_PLACED_AT_START', providerRowOf(nfl.eventsMapping), ['week-15']);
    });

    it('hands the slot to SLOT_HAS_NO_GAMES an overdue wait after its end, resolving its own finding, so one problem holds one finding', async () => {
      const nfl = league();
      const ended: CoveredSlotWithoutGamesView = { sportLeagueId: nfl.id, seasonSlotId: 'final', startsAt: at(-OVERDUE_AFTER_MS - minutes(5)), endsAt: at(-OVERDUE_AFTER_MS - minutes(5)) };
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [ended] });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [expect.objectContaining({ kind: 'SLOT_HAS_NO_GAMES', seasonSlotId: 'final' })]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_GAMES_NOT_PLACED_AT_START', providerRowOf(nfl.eventsMapping), []);
    });
  });

  describe('the missing start time finding (#3064)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const HOUR = minutes(60);
    const roundOne = (status: CoveredSlotWithoutStartView['coveringContests'][number]['earlierSlots'][number]['status'], endedAgoMs: number) => ({ status, startsAt: at(-endedAgoMs - 3 * 24 * HOUR), endsAt: at(-endedAgoMs) });
    const roundTwo = (sportLeagueId: string, earlierSlots: CoveredSlotWithoutStartView['coveringContests'][number]['earlierSlots']): CoveredSlotWithoutStartView => ({
      sportLeagueId, seasonSlotId: 'round-2', dayOnlyStart: null, windowStartsAt: null, coveringContests: [{ earlierSlots }],
    });

    it('raises nothing for a bracket\'s second round while its first round is in play, and keeps nothing open', async () => {
      const nba = league();
      const { run, findings } = checkOf({ leagues: [nba], schedule: offSchedule, slotsWithoutStart: [roundTwo(nba.id, [roundOne(SeasonSlotStatus.IN_PROGRESS, -HOUR)])] });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('START_TIME_MISSING', providerRowOf(nba.eventsMapping), []);
    });

    it('raises one WARNING START_TIME_MISSING on the second round once the first round completed and a day has passed, and nothing an hour before', async () => {
      const nba = league();
      const due = checkOf({ leagues: [nba], schedule: offSchedule, slotsWithoutStart: [roundTwo(nba.id, [roundOne(SeasonSlotStatus.COMPLETED, NEXT_START_GRACE_MS)])] });
      const early = checkOf({ leagues: [nba], schedule: offSchedule, slotsWithoutStart: [roundTwo(nba.id, [roundOne(SeasonSlotStatus.COMPLETED, NEXT_START_GRACE_MS - HOUR)])] });

      await due.run();
      await early.run();

      expect(due.findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nba.eventsMapping), [{
        kind: 'START_TIME_MISSING', severity: 'WARNING', sportLeagueId: nba.id, sportEventId: null, seasonSlotId: 'round-2', providerValue: null, providerValueName: null,
      }]);
      expect(due.findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('START_TIME_MISSING', providerRowOf(nba.eventsMapping), ['round-2']);
      expect(early.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
    });

    it('raises it on a slot dated by window once its window start has passed, whatever its contest\'s other slots say', async () => {
      const ncaaf = league();
      const bowl: CoveredSlotWithoutStartView = { sportLeagueId: ncaaf.id, seasonSlotId: 'bowl', dayOnlyStart: null, windowStartsAt: at(-minutes(1)), coveringContests: [{ earlierSlots: [] }] };
      const { run, findings } = checkOf({ leagues: [ncaaf], schedule: offSchedule, slotsWithoutStart: [bowl] });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(ncaaf.eventsMapping), [expect.objectContaining({ kind: 'START_TIME_MISSING', seasonSlotId: 'bowl' })]);
    });

    it('raises it on a slot whose start came as a day only, two days before that day, and not before', async () => {
      const pga = league();
      const tournament = (inHours: number): CoveredSlotWithoutStartView => ({ sportLeagueId: pga.id, seasonSlotId: 'masters', dayOnlyStart: at(inHours * 60 * minutes(1)), windowStartsAt: null, coveringContests: [{ earlierSlots: [] }] });
      const due = checkOf({ leagues: [pga], schedule: offSchedule, slotsWithoutStart: [tournament(47)] });
      const early = checkOf({ leagues: [pga], schedule: offSchedule, slotsWithoutStart: [tournament(49)] });

      await due.run();
      await early.run();

      expect(due.findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(pga.eventsMapping), [expect.objectContaining({ kind: 'START_TIME_MISSING', seasonSlotId: 'masters' })]);
      expect(early.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
    });
  });

  describe('the Game with no start time finding (#3064)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const seriesGame = (sportLeagueId: string, gameNumber: number, completedGames: number, externalId: string): UndatedGameView => ({
      sportEventId: 'playoffs',
      sportLeagueId,
      gameNumber,
      match: {
        status: MatchStatus.IN_PROGRESS,
        games: Array.from({ length: 7 }, (_, index) => ({ gameNumber: index + 1, status: index < completedGames ? MatchStatus.COMPLETED : MatchStatus.SCHEDULED })),
      },
      providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId }],
    });

    it('reads the Games of slots starting within the watch horizon, and raises one WARNING GAME_KICKOFF_MISSING under the provider\'s game id for the next Game to play only, never a later one that may not be needed', async () => {
      const nhl = league();
      const { run, findings, dueWork } = checkOf({
        leagues: [nhl],
        schedule: offSchedule,
        undatedGames: [seriesGame(nhl.id, 5, 4, 'game-5'), seriesGame(nhl.id, 6, 4, 'game-6'), seriesGame(nhl.id, 7, 4, 'game-7')],
      });

      await run();

      expect(dueWork.findUndatedCoveredGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nhl.id })], horizonEnd: at(START_WATCH_HORIZON_MS) });
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nhl.eventsMapping), [{
        kind: 'GAME_KICKOFF_MISSING', severity: 'WARNING', sportLeagueId: nhl.id, sportEventId: 'playoffs', providerValue: 'game-5', providerValueName: null,
      }]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_KICKOFF_MISSING', providerRowOf(nhl.eventsMapping), ['game-5']);
    });

    it('skips a Game its league\'s provider has no id for, and resolves the provider\'s others once every Game has a kickoff', async () => {
      const nhl = league();
      const unmapped = { ...seriesGame(nhl.id, 1, 0, 'x'), providerGameIds: [] };
      const { run, findings } = checkOf({ leagues: [nhl], schedule: offSchedule, undatedGames: [unmapped] });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_KICKOFF_MISSING', providerRowOf(nhl.eventsMapping), []);
    });
  });

  describe('the Game not started at kickoff finding (#3068)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const pastKickoff = (sportLeagueId: string, externalId: string, kickoffOffsetMs: number, precision: StartPrecision = StartPrecision.DATE_TIME): GameNotStartedView => ({
      sportEventId: 'week-5',
      sportLeagueId,
      status: MatchStatus.SCHEDULED,
      kickoff: { at: at(kickoffOffsetMs), precision },
      placedAt: PLACED_EARLY,
      providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId }],
    });

    it('reads the kickoffs from 12 hours ago to the start grace ago, and raises one WARNING under the provider\'s game id for a Game still scheduled 31 minutes after its kickoff', async () => {
      const nfl = league();
      const { run, findings, dueWork } = checkOf({ leagues: [nfl], schedule: offSchedule, pastKickoff: [pastKickoff(nfl.id, 'game-1', -minutes(31))] });

      await run();

      expect(dueWork.findGamesPastKickoff).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })], from: at(-minutes(12 * 60)), to: at(-START_GRACE_MS) });
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'GAME_NOT_STARTED_AT_KICKOFF', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: 'week-5', providerValue: 'game-1', providerValueName: null,
      }]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', providerRowOf(nfl.eventsMapping), ['game-1']);
    });

    it('raises nothing for a day-only kickoff, whose time is missing rather than late, and resolves the provider\'s others', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, pastKickoff: [pastKickoff(nfl.id, 'game-1', -minutes(5 * 60), StartPrecision.DATE)] });

      await run();

      expect(findings.raiseOfProviderCounted).not.toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ kind: 'GAME_NOT_STARTED_AT_KICKOFF' })]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', providerRowOf(nfl.eventsMapping), []);
    });

    it('hands a Game over to GAME_OVERDUE once it is overdue by its league\'s typical length, resolving its not-started finding, and skips a Game the provider has no id for', async () => {
      const nfl = league();
      const overdue = pastKickoff(nfl.id, 'game-1', -minutes(TYPICAL_GAME_MINUTES) - OVERDUE_AFTER_MS - minutes(1));
      const unmapped = { ...pastKickoff(nfl.id, 'x', -minutes(31)), providerGameIds: [] };
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, pastKickoff: [overdue, unmapped] });

      await run();

      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', providerRowOf(nfl.eventsMapping), []);
    });
  });

  describe('the plan with no player stats finding (#2026)', () => {
    it('raises PROVIDER_PLAN_HAS_NO_STATS as an ERROR for a league offering a contest that picks players on a plan without stats, and none for a league offering none', async () => {
      const nfl = league({}, NO_STATS);
      const nba = league({}, NO_STATS);
      const { run, findings } = checkOf({ leagues: [nfl, nba], playerPick: [nfl.id] });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: nfl.id, sportEventId: null, providerValue: null, providerValueName: null,
      }]);
    });

    it('reads no player-pick leagues when the plan has stats, nor while box score syncs are off', async () => {
      const nfl = league();
      const noStats = league({}, NO_STATS);
      const withStats = checkOf({ leagues: [nfl], playerPick: [nfl.id] });
      const off = checkOf({ leagues: [noStats], playerPick: [noStats.id], schedule: { ...SCHEDULE, BOX_SCORES: { ...SCHEDULE.BOX_SCORES, enabled: false } } });

      await withStats.run();
      await off.run();

      expect(withStats.dueWork.findPlayerPickLeagueIds).not.toHaveBeenCalled();
      expect(off.dueWork.findPlayerPickLeagueIds).not.toHaveBeenCalled();
      expect(off.findings.raiseOfProviderCounted).not.toHaveBeenCalled();
    });
  });

  describe('the slot finished and not settled finding (#3301)', () => {
    /** A covered week whose every Match is final, its last kickoff `lastKickoffAgo` before NOW, still IN_PROGRESS. */
    function finishedWeek(sportLeagueId: string, lastKickoffAgo: number, overrides: Partial<CoveredSlotAwaitingSettleView> = {}): CoveredSlotAwaitingSettleView {
      return {
        sportLeagueId,
        sportEventId: randomUUID(),
        seasonSlotId: randomUUID(),
        scoringFamily: ScoringFamily.HEAD_TO_HEAD,
        status: SeasonSlotStatus.IN_PROGRESS,
        matchStatuses: [MatchStatus.COMPLETED, MatchStatus.COMPLETED],
        matchKickoffs: [at(-lastKickoffAgo - minutes(DAY_MINUTES)), at(-lastKickoffAgo)],
        feedFinalAt: null,
        endsAt: at(-lastKickoffAgo),
        ...overrides,
      };
    }
    /** Two typical game lengths after the last kickoff: the last game's expected end, and the wait after it. */
    const SETTLE_DUE = minutes(2 * TYPICAL_GAME_MINUTES);

    it('raises a WARNING naming the slot and the event playing it once a typical game length has passed since its last game should have ended, and keeps it open', async () => {
      const nfl = league();
      const week = finishedWeek(nfl.id, SETTLE_DUE + minutes(1));
      const { run, findings } = checkOf({ leagues: [nfl], awaitingSettle: [week] });

      await run();

      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'SLOT_NOT_SETTLED', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: week.sportEventId, seasonSlotId: week.seasonSlotId, providerValue: null, providerValueName: null,
      }]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', providerRowOf(nfl.eventsMapping), [week.seasonSlotId]);
    });

    it('raises nothing while the wait after its last game has not passed, but keeps an open one open', async () => {
      const nfl = league();
      const week = finishedWeek(nfl.id, SETTLE_DUE - minutes(1));
      const { run, findings } = checkOf({ leagues: [nfl], awaitingSettle: [week] });

      await run();

      expect(findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED')).toEqual([]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', providerRowOf(nfl.eventsMapping), [week.seasonSlotId]);
    });

    it('raises nothing for a slot with a Match still in progress, and resolves its open finding, since its play is not over', async () => {
      const nfl = league();
      const week = finishedWeek(nfl.id, SETTLE_DUE + minutes(60), { matchStatuses: [MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS] });
      const { run, findings } = checkOf({ leagues: [nfl], awaitingSettle: [week] });

      await run();

      expect(findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED')).toEqual([]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', providerRowOf(nfl.eventsMapping), []);
    });

    /** The slot's settle job, failed for good and still open on Findings. */
    function failedSettle(seasonSlotId: string): BackgroundJob {
      return {
        id: randomUUID(), type: BackgroundJobType.SETTLE_SLOT_CONTESTS, payload: { seasonSlotId }, status: BackgroundJobStatus.FAILED, runAt: NOW, attempts: 3,
        trigger: JobTrigger.SYSTEM, createdAt: NOW, completedAt: NOW, subject: { kind: BackgroundJobSubjectKind.SEASON_SLOT, id: seasonSlotId },
      };
    }

    it('stands down for a slot whose settle job failed for good and is still open, resolving the finding it raised before, so Findings shows the slot once as the failed job; other slots are judged as before (#3546)', async () => {
      const nfl = league();
      const [failed, other] = [finishedWeek(nfl.id, SETTLE_DUE + minutes(1)), finishedWeek(nfl.id, SETTLE_DUE + minutes(1))];
      const { run, findings, failedJobs } = checkOf({ leagues: [nfl], awaitingSettle: [failed, other], openFailures: [failedSettle(failed.seasonSlotId)] });

      await run();

      expect(failedJobs.findOpenFailedOfTypes).toHaveBeenCalledWith([BackgroundJobType.SETTLE_SLOT_CONTESTS]);
      expect(findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED').map((raise) => raise.seasonSlotId)).toEqual([other.seasonSlotId]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', providerRowOf(nfl.eventsMapping), [other.seasonSlotId]);
    });

    it('reads no failed jobs when no slot awaits its settle', async () => {
      const { run, failedJobs } = checkOf({ leagues: [league()] });

      await run();

      expect(failedJobs.findOpenFailedOfTypes).not.toHaveBeenCalled();
    });

    it('judges a stroke-play slot by the feed\'s final, not by its rounds, so a tournament the feed called final a wait ago is raised and one it has not called final is not', async () => {
      const pga = league();
      const calledFinal = finishedWeek(pga.id, SETTLE_DUE + minutes(DAY_MINUTES), { scoringFamily: ScoringFamily.STROKE_PLAY, matchStatuses: [MatchStatus.COMPLETED], feedFinalAt: at(-minutes(TYPICAL_GAME_MINUTES) - minutes(1)) });
      const notFinal = finishedWeek(pga.id, SETTLE_DUE + minutes(DAY_MINUTES), { scoringFamily: ScoringFamily.STROKE_PLAY, matchStatuses: [MatchStatus.COMPLETED] });
      const { run, findings } = checkOf({ leagues: [pga], awaitingSettle: [calledFinal, notFinal] });

      await run();

      expect(findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED').map((raise) => raise.seasonSlotId)).toEqual([calledFinal.seasonSlotId]);
    });
  });

  describe('the Season schedule not stated complete finding (#2644)', () => {
    it('raises a WARNING naming each Season the read holds, one finding per Season, and resolves the provider\'s others', async () => {
      const nfl = league();
      const season = { sportLeagueId: nfl.id, sportLeagueSeasonId: randomUUID() };
      const { run, findings, dueWork } = checkOf({ leagues: [nfl], seasonsUnstated: [season] });

      await run();

      expect(dueWork.findSeasonsWithNoSlotToStart).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })] });
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'SEASON_SCHEDULE_NOT_COMPLETE', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, sportLeagueSeasonId: season.sportLeagueSeasonId, providerValue: null, providerValueName: null,
      }]);
      expect(findings.resolveSeasonFindingsNoLongerHeld).toHaveBeenCalledWith('SEASON_SCHEDULE_NOT_COMPLETE', providerRowOf(nfl.eventsMapping), [season.sportLeagueSeasonId]);
    });

    it('raises nothing once no Season is held, and resolves every open one of the provider', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl] });

      await run();

      expect(findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SEASON_SCHEDULE_NOT_COMPLETE')).toEqual([]);
      expect(findings.resolveSeasonFindingsNoLongerHeld).toHaveBeenCalledWith('SEASON_SCHEDULE_NOT_COMPLETE', providerRowOf(nfl.eventsMapping), []);
    });
  });

  describe('the slot no event plays finding (#2644)', () => {
    it('raises a WARNING naming each slot the read holds past its fed end, with no event, and resolves the provider\'s others', async () => {
      const nfl = league();
      const slot = { sportLeagueId: nfl.id, seasonSlotId: randomUUID(), endsAt: at(-minutes(60)) };
      const { run, findings, dueWork } = checkOf({ leagues: [nfl], slotsNoEventPlays: [slot] });

      await run();

      expect(dueWork.findSlotsNoEventPlays).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })], now: NOW });
      expect(findings.raiseOfProviderCounted).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), [{
        kind: 'SLOT_NOT_PLAYED', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, seasonSlotId: slot.seasonSlotId, providerValue: null, providerValueName: null,
      }]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_PLAYED', providerRowOf(nfl.eventsMapping), [slot.seasonSlotId]);
    });

    it('raises nothing once no slot is held, such as when an event took it, and resolves the provider\'s open ones', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl] });

      await run();

      expect(findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_PLAYED')).toEqual([]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_PLAYED', providerRowOf(nfl.eventsMapping), []);
    });
  });

  describe('the round neither scored nor called off finding (#3523)', () => {
    const roundRaises = (findings: ReturnType<typeof checkOf>['findings']) => findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'EVENT_ROUND_NOT_SCORED');
    /** A completed tournament played in one Season slot, with these rounds nothing decided. */
    const completedTournament = (sportLeagueId: string, seasonSlotId: string, undecidedRoundNumbers: number[]): CompletedFieldEventView => ({
      sportLeagueId,
      sportEventId: randomUUID(),
      undecidedRounds: undecidedRoundNumbers.map((roundNumber) => ({ seasonSlotId, roundNumber })),
    });

    it('raises a WARNING per event and Season slot counting its rounds neither scored nor called off, and keeps it open', async () => {
      const pga = league();
      const slot = randomUUID();
      const tournament = completedTournament(pga.id, slot, [3, 4]);
      const { run, findings } = checkOf({ leagues: [pga], completedFieldEvents: [tournament] });

      await run();

      expect(roundRaises(findings)).toEqual([{
        kind: 'EVENT_ROUND_NOT_SCORED', severity: 'WARNING', sportLeagueId: pga.id, sportEventId: tournament.sportEventId, seasonSlotId: slot,
        providerValue: null, providerValueName: null, reason: 'ROUNDS_NOT_SCORED', reasonCount: 2,
      }]);
      expect(findings.resolveEventRoundsNotScoredNoLongerHeld).toHaveBeenCalledWith(providerRowOf(pga.eventsMapping), { sportEventIds: [tournament.sportEventId], held: [{ sportEventId: tournament.sportEventId, seasonSlotId: slot }] });
    });

    it('raises the same finding again with the count moved from 2 to 1 once the feed scores one of the two rounds', async () => {
      const pga = league();
      const slot = randomUUID();
      const tournament = completedTournament(pga.id, slot, [3, 4]);
      const before = checkOf({ leagues: [pga], completedFieldEvents: [tournament] });
      const after = checkOf({ leagues: [pga], completedFieldEvents: [{ ...tournament, undecidedRounds: [{ seasonSlotId: slot, roundNumber: 4 }] }] });

      await before.run();
      await after.run();

      expect(roundRaises(before.findings).map((raise) => [raise.sportEventId, raise.seasonSlotId, raise.reasonCount])).toEqual([[tournament.sportEventId, slot, 2]]);
      expect(roundRaises(after.findings).map((raise) => [raise.sportEventId, raise.seasonSlotId, raise.reasonCount])).toEqual([[tournament.sportEventId, slot, 1]]);
      expect(after.findings.resolveEventRoundsNotScoredNoLongerHeld).toHaveBeenCalledWith(providerRowOf(pga.eventsMapping), { sportEventIds: [tournament.sportEventId], held: [{ sportEventId: tournament.sportEventId, seasonSlotId: slot }] });
    });

    it('raises nothing for an event the feed scored or called off every round of, and resolves its finding among the events it read and no others', async () => {
      const pga = league();
      const done = completedTournament(pga.id, randomUUID(), []);
      const { run, findings } = checkOf({ leagues: [pga], completedFieldEvents: [done] });

      await run();

      expect(roundRaises(findings)).toEqual([]);
      expect(findings.resolveEventRoundsNotScoredNoLongerHeld).toHaveBeenCalledWith(providerRowOf(pga.eventsMapping), { sportEventIds: [done.sportEventId], held: [] });
    });

    it('reads each league\'s completed events only back to its provider league\'s correction window, the bound eventTakesScores goes by', async () => {
      const pga = league({}, { statCorrectionHours: 72 });
      const { run, dueWork } = checkOf({ leagues: [pga] });

      await run();

      expect(dueWork.findCompletedFieldEvents).toHaveBeenCalledWith({ leagues: [{ sportLeagueId: pga.id, sportLeagueProviderMappingId: pga.eventsMapping.id, endedSince: at(-minutes(72 * 60)) }] });
    });
  });

  describe('the next Season needed finding (#3303)', () => {
    const LEAD_DAYS = 60;
    const nextSeasonRaises = (findings: ReturnType<typeof checkOf>['findings']) => findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'NEXT_SEASON_MISSING');
    const endingIn = (sportLeagueId: string, days: number): SeasonSpanView => ({ sportLeagueId, startsAt: at(-minutes(DAY_MINUTES * 200)), endsAt: at(minutes(DAY_MINUTES * days)) });

    it('raises a WARNING on a league whose current Season ends within the platform lead with no Season after it, and keeps it open', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], seasons: [endingIn(nfl.id, LEAD_DAYS - 1)], schedule: { ...SCHEDULE, nextSeasonLeadDays: LEAD_DAYS } });

      await run();

      expect(nextSeasonRaises(findings)).toEqual([{ kind: 'NEXT_SEASON_MISSING', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, providerValue: null, providerValueName: null }]);
      expect(findings.resolveLeagueFindingsNoLongerHeld).toHaveBeenCalledWith('NEXT_SEASON_MISSING', providerRowOf(nfl.eventsMapping), [nfl.id]);
    });

    it('raises nothing on a league whose Season ends just past the lead, and resolves its open finding', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], seasons: [endingIn(nfl.id, LEAD_DAYS + 1)], schedule: { ...SCHEDULE, nextSeasonLeadDays: LEAD_DAYS } });

      await run();

      expect(nextSeasonRaises(findings)).toEqual([]);
      expect(findings.resolveLeagueFindingsNoLongerHeld).toHaveBeenCalledWith('NEXT_SEASON_MISSING', providerRowOf(nfl.eventsMapping), []);
    });

    it('raises nothing on a league whose next Season is already added, though its current one ends within the lead', async () => {
      const nfl = league();
      const current = endingIn(nfl.id, 10);
      const next: SeasonSpanView = { sportLeagueId: nfl.id, startsAt: at(minutes(DAY_MINUTES * 200)), endsAt: at(minutes(DAY_MINUTES * 400)) };
      const { run, findings } = checkOf({ leagues: [nfl], seasons: [current, next], schedule: { ...SCHEDULE, nextSeasonLeadDays: LEAD_DAYS } });

      await run();

      expect(nextSeasonRaises(findings)).toEqual([]);
    });

    it('leaves a league with no Season still to end to SEASON_MISSING, and reads the lead from the platform setting, not per league', async () => {
      const ended = league();
      const later = league();
      const { run, findings } = checkOf({ leagues: [ended, later], seasons: [endingIn(later.id, 100)], schedule: { ...SCHEDULE, nextSeasonLeadDays: 120 } });

      await run();

      expect(nextSeasonRaises(findings).map((raise) => raise.sportLeagueId)).toEqual([later.id]);
    });
  });

  describe('the job', () => {
    it('reads every league synced from its provider when it runs, leaving out one since deactivated, and raises and resolves each provider\'s findings under its own Provider row', async () => {
      const nfl = league();
      const deactivated = league({ isActive: false });
      const otherFeed = league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.BALLDONTLIE, providerRowId: 'provider-other' }) });
      const { run, dueWork, findings } = checkOf({ leagues: [nfl, deactivated, otherFeed] });

      await run();

      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })], now: NOW });
      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: otherFeed.id })], now: NOW });
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', providerRowOf(nfl.eventsMapping), []);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', providerRowOf(otherFeed.eventsMapping), []);
      expect(findings.resolveSlotFindingsNoLongerHeld.mock.calls.filter(([kind]) => kind === 'SLOT_HAS_NO_GAMES')).toHaveLength(2);
    });

    it('holds the Game of a league that started syncing after the tick queued the job, so the provider-wide resolve keeps its finding open', async () => {
      const nfl = league();
      const newcomer = league();
      const overdue: OverdueGameView = {
        sportEventId: randomUUID(), sportLeagueId: newcomer.id, status: MatchStatus.SCHEDULED,
        latestStart: at(-OVERDUE_AFTER_MS - minutes(5) - minutes(TYPICAL_GAME_MINUTES)), placedAt: PLACED_EARLY, providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'newcomer-late' }],
      };
      // The run reads both leagues as synced: the newcomer's sync began after the tick that queued it.
      const { run, findings, dueWork } = checkOf({ leagues: [nfl, newcomer], overdue: [overdue] });

      await run();

      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id }), expect.objectContaining({ sportLeagueId: newcomer.id })], now: NOW });
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', providerRowOf(newcomer.eventsMapping), ['newcomer-late']);
    });

    it('leaves no row and reads nothing when none of its provider\'s leagues is synced any more', async () => {
      const gone = league({ isActive: false });
      const { run, dueWork } = checkOf({ leagues: [gone] });

      await expect(run()).resolves.toBe(DISCARD_BACKGROUND_JOB);
      expect(dueWork.findOverdueGames).not.toHaveBeenCalled();
    });

    it('answers how many findings it opened and resolved, for its row on Activity', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], slotsWithoutGames: [{ sportLeagueId: nfl.id, seasonSlotId: 'week-9', startsAt: at(-OVERDUE_AFTER_MS - minutes(5)), endsAt: at(-OVERDUE_AFTER_MS - minutes(5)) }] });
      findings.resolveGameFindingsNoLongerHeld.mockResolvedValueOnce(2);

      await expect(run()).resolves.toEqual({ changedCount: 3, result: { providerCode: ProviderCode.BALLDONTLIE, opened: 1, resolved: 2 } });
    });

    it('[run-twice] a second run over the same Games and slots opens and resolves nothing, and leaves no row', async () => {
      const nfl = league();
      const game: OverdueGameView = {
        sportEventId: randomUUID(), sportLeagueId: nfl.id, status: MatchStatus.SCHEDULED,
        latestStart: at(-OVERDUE_AFTER_MS - minutes(5) - minutes(TYPICAL_GAME_MINUTES)), placedAt: PLACED_EARLY, providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'late' }],
      };
      let opened = 0;
      // The findings service dedupes per subject: a finding open already opens none.
      const { run, findings } = checkOf({ leagues: [nfl], overdue: [game], opens: (raises) => { const count = opened === 0 ? raises.length : 0; opened += count; return count; } });

      await expect(run()).resolves.toEqual(expect.objectContaining({ changedCount: 1 }));
      await expect(run()).resolves.toBe(DISCARD_BACKGROUND_JOB);

      expect(findings.raiseOfProviderCounted).toHaveBeenNthCalledWith(2, providerRowOf(nfl.eventsMapping), [expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'late' })]);
    });

    it('[run-twice] a second run over the same unsettled slot and the same Season ending opens nothing, raising each again under its own subject, and leaves no row', async () => {
      const nfl = league();
      const week: CoveredSlotAwaitingSettleView = {
        sportLeagueId: nfl.id, sportEventId: randomUUID(), seasonSlotId: randomUUID(), scoringFamily: ScoringFamily.HEAD_TO_HEAD, status: SeasonSlotStatus.IN_PROGRESS,
        matchStatuses: [MatchStatus.COMPLETED], matchKickoffs: [at(-minutes(3 * TYPICAL_GAME_MINUTES))], feedFinalAt: null, endsAt: null,
      };
      const opened = new Set<string>();
      // The findings service dedupes per subject: a finding open already opens none.
      const opens = (raises: readonly unknown[]) => raises.filter((raise) => {
        const key = JSON.stringify(raise);
        if (opened.has(key)) return false;
        opened.add(key);
        return true;
      }).length;
      const { run, findings } = checkOf({ leagues: [nfl], awaitingSettle: [week], seasons: [{ sportLeagueId: nfl.id, startsAt: at(-minutes(DAY_MINUTES * 300)), endsAt: at(minutes(DAY_MINUTES * 10)) }], opens });

      await expect(run()).resolves.toEqual(expect.objectContaining({ changedCount: 2 }));
      await expect(run()).resolves.toBe(DISCARD_BACKGROUND_JOB);

      const kindsRaised = findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises.map((raise) => raise.kind));
      expect(kindsRaised.filter((kind) => kind === 'SLOT_NOT_SETTLED')).toHaveLength(2);
      expect(kindsRaised.filter((kind) => kind === 'NEXT_SEASON_MISSING')).toHaveLength(2);
    });
  });

  describe('the load overdue finding (#3282)', () => {
    const TOUR_PROVIDER_LEAGUE = 'tour-provider-league';
    const SCORES_EVERY_15: readonly ProviderLoadExpectation[] = [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }];
    const tour = (loadExpectations = SCORES_EVERY_15) => league({ eventsMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: TOUR_PROVIDER_LEAGUE, providerLeagueCode: 'tour' }) }, { loadExpectations });
    const overdueRaises = (findings: ReturnType<typeof checkOf>['findings']) => findings.raiseOfProviderCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'PROVIDER_LOAD_OVERDUE');
    /** The league with a Season slot in progress since this many minutes ago. */
    const slotInProgressFor = (sportLeagueId: string, playMinutes: number): LeagueSlotInProgressView => ({ sportLeagueId, inProgressSince: at(-minutes(playMinutes)) });
    const loaded = (syncKind: ProviderSyncKind, minutesAgo: number): ProviderDocumentLoadTime => ({ providerLeagueId: TOUR_PROVIDER_LEAGUE, syncKind, loadedAt: at(-minutes(minutesAgo)) });

    it('raises a WARNING naming the league and the sync kind once a slot of the league has been in progress for the expected gap with no load of the kind, and keeps it open', async () => {
      const league = tour();
      const { run, findings } = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 15)] });

      await run();

      expect(overdueRaises(findings)).toEqual([{ kind: 'PROVIDER_LOAD_OVERDUE', severity: 'WARNING', sportLeagueId: league.id, sportEventId: null, providerValue: null, providerValueName: null, syncKind: 'SCORES' }]);
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(providerRowOf(league.eventsMapping), [{ sportLeagueId: league.id, syncKind: 'SCORES' }]);
    });

    it('raises nothing a minute short of the gap, and resolves what was open', async () => {
      const league = tour();
      const { run, findings } = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 14)] });

      await run();

      expect(overdueRaises(findings)).toEqual([]);
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(providerRowOf(league.eventsMapping), []);
    });

    it('counts the gap from the newest load of the kind once one came after the slot started: a load 10 minutes ago holds nothing, one 20 minutes ago holds it', async () => {
      const league = tour();
      const fresh = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 120)], loads: [loaded(ProviderSyncKind.SCORES, 10)] });
      const stale = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 120)], loads: [loaded(ProviderSyncKind.SCORES, 20)] });

      await fresh.run();
      await stale.run();

      expect(overdueRaises(fresh.findings)).toEqual([]);
      expect(overdueRaises(stale.findings).map((raise) => raise.syncKind)).toEqual(['SCORES']);
    });

    it('judges each sync kind by its own gap and its own loads: a fresh FIELD load does not stand in for SCORES', async () => {
      const league = tour([{ syncKind: ProviderSyncKind.FIELD, expectedGapMinutes: 60 }, { syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }]);
      const { run, findings } = checkOf({
        leagues: [league],
        inProgress: [slotInProgressFor(league.id, 120)],
        loads: [loaded(ProviderSyncKind.FIELD, 5)],
      });

      await run();

      expect(overdueRaises(findings).map((raise) => raise.syncKind)).toEqual(['SCORES']);
    });

    it('raises a WARNING for a league whose slot is in progress though its Game in play has no start time, judging by the slot and not the Games', async () => {
      const league = tour();
      const undated = liveEvent(league.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(null), playStartedAt: null, playedAsField: true }] });
      const { run, findings } = checkOf({ leagues: [league], live: [undated], inProgress: [slotInProgressFor(league.id, 120)], loads: [loaded(ProviderSyncKind.SCORES, 60)] });

      await run();

      expect(overdueRaises(findings).map((raise) => [raise.sportLeagueId, raise.syncKind])).toEqual([[league.id, 'SCORES']]);
    });

    it('raises nothing while no slot of the league is in progress, even with a Game in play, however old its newest load, and resolves what was open', async () => {
      const league = tour();
      const { run, findings } = checkOf({ leagues: [league], live: [liveEvent(league.id, { games: [{ status: MatchStatus.SCHEDULED, kickoff: timedKickoff(at(-minutes(120))), playStartedAt: null, playedAsField: true }] })], inProgress: [], loads: [loaded(ProviderSyncKind.SCORES, DAY_MINUTES)] });

      await run();

      expect(overdueRaises(findings)).toEqual([]);
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(providerRowOf(league.eventsMapping), []);
    });

    it('reads neither the slots in progress nor the loads for leagues whose provider league expects none, and resolves what was open', async () => {
      const nfl = league();
      const { run, findings, documents, dueWork } = checkOf({ leagues: [nfl], schedule: { ...SCHEDULE, SCORES: { ...SCHEDULE.SCORES, enabled: false } } });

      await run();

      expect(documents.findNewestLoadTimes).not.toHaveBeenCalled();
      expect(dueWork.findLeaguesWithSlotInProgress).not.toHaveBeenCalled();
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(providerRowOf(nfl.eventsMapping), []);
    });

    it('reads the loads of the expecting provider leagues once, however many leagues sync from one', async () => {
      const first = tour();
      const second = tour();
      const { run, findings, documents } = checkOf({ leagues: [first, second], inProgress: [slotInProgressFor(first.id, 30), slotInProgressFor(second.id, 5)] });

      await run();

      expect(documents.findNewestLoadTimes).toHaveBeenCalledTimes(1);
      expect(documents.findNewestLoadTimes).toHaveBeenCalledWith([TOUR_PROVIDER_LEAGUE]);
      expect(overdueRaises(findings).map((raise) => raise.sportLeagueId)).toEqual([first.id]);
    });
  });
});
