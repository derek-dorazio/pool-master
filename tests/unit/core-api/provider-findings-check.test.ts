/**
 * Unit tests: the provider findings check (#2921), the CHECK_PROVIDER_FINDINGS job the sync tick
 * queues per provider. It raises and resolves the provider's clock-driven findings, with fake reads
 * of the Games, slots and live events and a fake findings service.
 */

import { randomUUID } from 'node:crypto';
import type { CoveredSlotAwaitingSettleView, CoveredSlotWithoutGamesView, CoveredSlotWithoutStartView, GameNotStartedView, LeagueSlotInProgressView, LiveEventView, OverdueGameView, ProviderDocumentLoadTime, SeasonSpanView, SyncDueWorkReader, UndatedGameView } from '@poolmaster/shared/db';
import { MatchStatus, OVERDUE_AFTER_MS, ScoringFamily, POSTPONED_NO_DATE_AFTER_MS, ProviderCode, SeasonSlotStatus, START_GRACE_MS, StartPrecision, ProviderSyncFindingKind, ProviderSyncFindingSeverity, ProviderSyncKind, type ProviderLoadExpectation, type SportLeague } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { ProviderFindingsCheck } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-check';
import type { GameFindingKind, LeagueFindingKind, ProviderSyncFindingService, SlotFindingKind } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { mockFn } from '../../support/mock-fn';
import { buildProviderMapping, buildSportLeague } from '../../factories';
import { fakeLogger } from '../../support/fake-logger';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';

const NOW = new Date('2026-11-27T18:00:00.000Z');
const minutes = (count: number) => count * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);
/** The next-start grace and the watch horizon (#3063): a day, and two. */
const NEXT_START_GRACE_MS = minutes(24 * 60);
const START_WATCH_HORIZON_MS = minutes(48 * 60);

const PGA_PROVIDER_LEAGUE = 'pga-provider-league';
/** A provider league no Provider row has: it has no typical game length. */
const UNKNOWN_PROVIDER_LEAGUE = 'unknown-provider-league';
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
    games: [{ scheduledDate: at(-minutes(30)), playedAsField: false }],
    lastHeardAt: null,
    lastScoresChangedAt: null,
    ...overrides,
  };
}

/** The check over fake reads (the leagues given are those its run reads as synced), and its job's run for BALLDONTLIE. */
function checkOf(options: {
  leagues: SportLeague[];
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
  /** The provider codes whose plans have no player stats: by default none. */
  noStatsProviders?: string[];
  /** The covered slots whose play is over and which have not settled: by default none. */
  awaitingSettle?: CoveredSlotAwaitingSettleView[];
  /** The leagues' Seasons not ended: by default one per league running a year past NOW. */
  seasons?: SeasonSpanView[];
  /** How many findings each raise opens: by default as many as it raises. */
  opens?: (raises: readonly unknown[]) => number;
  /** The leagues with a Season slot in progress, and since when: by default none. */
  inProgress?: LeagueSlotInProgressView[];
  /** Each provider league's expected gaps between loads: by default none. */
  loadExpectations?: Record<string, readonly ProviderLoadExpectation[]>;
  /** When each provider league's newest document of a kind was loaded: by default never. */
  loads?: ProviderDocumentLoadTime[];
}) {
  const findings = {
    raiseOfSourceCounted: mockFn<ProviderSyncFindingService['raiseOfSourceCounted']>(async (_providerSourceId, raises) => (options.opens ?? ((all) => all.length))(raises)),
    resolveGameFindingsNoLongerHeld: jest.fn(async (_kind: GameFindingKind, _providerSourceId: string, _heldGameIds: readonly string[]) => 0),
    resolveSlotFindingsNoLongerHeld: jest.fn(async (_kind: SlotFindingKind, _providerSourceId: string, _heldSeasonSlotIds: readonly string[]) => 0),
    resolveLeagueFindingsNoLongerHeld: jest.fn(async (_kind: LeagueFindingKind, _providerSourceId: string, _heldSportLeagueIds: readonly string[]) => 0),
    resolveLoadOverdueNoLongerHeld: jest.fn(async (_providerSourceId: string, _held: readonly { sportLeagueId: string; syncKind: ProviderSyncKind }[]) => 0),
  };
  const documents = { findNewestLoadTimes: jest.fn(async (_providerLeagueIds: readonly string[]) => options.loads ?? []) };
  let now = NOW;
  const dueWork: Pick<SyncDueWorkReader, 'findLiveEvents' | 'findLeaguesWithSlotInProgress' | 'findOverdueGames' | 'findCoveredSlotsWithoutGames' | 'findCoveredSlotsWithoutStart' | 'findCoveredSlotsAwaitingSettle' | 'findUndatedCoveredGames' | 'findGamesPastKickoff' | 'findPlayerPickLeagueIds' | 'findSeasonSpans'> = {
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
  };
  const logger = fakeLogger();
  const check = new ProviderFindingsCheck({
    sportLeagues: { findEventSynced: jest.fn(async () => options.leagues) },
    dueWork,
    registry: registryWith(fakeSportDataProvider()),
    schedule: { getConfig: async () => options.schedule ?? SCHEDULE },
    // Each provider league's own quiet window: a golf round's is hours, a game's minutes.
    quietAfterMs: (providerLeagueId) => (providerLeagueId === PGA_PROVIDER_LEAGUE ? minutes(240) : minutes(20)),
    typicalGameMinutes: (providerLeagueId) => (providerLeagueId === UNKNOWN_PROVIDER_LEAGUE ? undefined : TYPICAL_GAME_MINUTES),
    loadExpectations: (providerLeagueId) => options.loadExpectations?.[providerLeagueId] ?? [],
    documents,
    providerHasPlayerStats: (providerCode) => !(options.noStatsProviders ?? []).includes(providerCode),
    findings,
    now: () => now,
    logger,
  });
  return {
    check,
    run: () => check.run({ providerCode: ProviderCode.BALLDONTLIE }),
    findings,
    dueWork,
    documents,
    logger,
    advance: (ms: number) => { now = new Date(now.getTime() + ms); },
  };
}

describe('ProviderFindingsCheck', () => {
  describe('the quiet live scores finding (#2094)', () => {
    const scoresOnly = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false } };
    const raisedEvents = (findings: { raiseOfSourceCounted: { mock: { calls: Array<Parameters<ProviderSyncFindingService['raiseOfSourceCounted']>> } } }) => findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises.map((raise) => raise.sportEventId));

    it('raises nothing for an event in play whose scores have been quiet for less than its league\'s window, as between scoring plays', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(10)) });
      const { run, findings } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
    });

    it('raises a WARNING on the event under its provider once its scores have been quiet past its league\'s window, and again on each later run while they stay quiet, so a run that comes late still raises it', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(23)) });
      const { run, findings, advance } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });

      await run();
      advance(minutes(1));
      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'NO_PROVIDER_LIVE_SCORES', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: live.sportEventId, providerValue: null, providerValueName: null,
      }]);
    });

    it('logs the failure and fails the job for good when raising No live scores fails, so the next tick queues it afresh', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(20)) });
      const { run, findings, logger } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });
      findings.raiseOfSourceCounted.mockRejectedValueOnce(new Error('findings write failed'));

      await expect(run()).rejects.toBeInstanceOf(PermanentBackgroundJobError);

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.quietLiveScoresFailed' }), expect.any(String));
    });

    it('counts quiet from when play got under way when the scores never changed, and from a later notification when there was one', async () => {
      const nfl = league();
      const neverChanged = liveEvent(nfl.id, { games: [{ scheduledDate: at(-minutes(20)), playedAsField: false }] });
      const heardLately = liveEvent(nfl.id, { games: [{ scheduledDate: at(-minutes(60)), playedAsField: false }], lastHeardAt: at(-minutes(5)) });
      const { run, findings } = checkOf({ leagues: [nfl], live: [neverChanged, heardLately], schedule: scoresOnly });

      await run();

      expect(raisedEvents(findings)).toEqual([neverChanged.sportEventId]);
    });

    it('takes each provider league\'s own window: a golf round quiet for an hour raises nothing', async () => {
      const pga = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: PGA_PROVIDER_LEAGUE, providerLeagueCode: 'pga' }) });
      const round = liveEvent(pga.id, { games: [{ scheduledDate: at(-minutes(60)), playedAsField: true }] });
      const { run, findings } = checkOf({ leagues: [pga], live: [round], schedule: scoresOnly });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
    });

    it('raises nothing for an event with no Game under way yet, nor while live score syncs are off', async () => {
      const nfl = league();
      const notStarted = liveEvent(nfl.id, { games: [{ scheduledDate: null, playedAsField: false }] });
      const quiet = liveEvent(nfl.id, { games: [{ scheduledDate: at(-minutes(20)), playedAsField: false }] });
      const started = checkOf({ leagues: [nfl], live: [notStarted], schedule: scoresOnly });
      const off = checkOf({ leagues: [nfl], live: [quiet], schedule: { ...scoresOnly, SCORES: { ...SCHEDULE.SCORES, enabled: false } } });

      await started.run();
      await off.run();

      expect(started.findings.raiseOfSourceCounted).not.toHaveBeenCalled();
      expect(off.findings.raiseOfSourceCounted).not.toHaveBeenCalled();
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

    it('raises a WARNING under the Game\'s provider id once its wait has run out, even when the run that crossed the wait was skipped, and again on each later run', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-game-1', OVERDUE_AFTER_MS + minutes(5), { status: MatchStatus.IN_PROGRESS });
      const { run, findings, advance } = checkOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await run();
      advance(minutes(1));
      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'GAME_OVERDUE', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: game.sportEventId, providerValue: 'bdl-game-1', providerValueName: null,
      }]);
    });

    it('still raises it more than a whole wait later while the Game stays unfinished', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-game-1', 2 * OVERDUE_AFTER_MS + minutes(7));
      const { run, findings } = checkOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledTimes(1);
    });

    it('raises nothing for a Game within its typical length plus the wait, a finished one, or one with no start', async () => {
      const nfl = league();
      const { run, findings } = checkOf({
        leagues: [nfl],
        schedule: offSchedule,
        overdue: [
          overdueGame(nfl.id, 'not-yet', OVERDUE_AFTER_MS - minutes(1)),
          overdueGame(nfl.id, 'final', OVERDUE_AFTER_MS + 30_000, { status: MatchStatus.COMPLETED }),
          overdueGame(nfl.id, 'unscheduled', OVERDUE_AFTER_MS + 30_000, { scheduledDate: null }),
        ],
      });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', nfl.selectedProviderMapping?.providerId, []);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, []);
    });

    it('judges a Game by its own league\'s typical length, and skips one whose league has none or that its league\'s provider has no id for', async () => {
      const nfl = league();
      const unknown = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: UNKNOWN_PROVIDER_LEAGUE }) });
      const { run, findings } = checkOf({
        leagues: [nfl, unknown],
        schedule: offSchedule,
        overdue: [
          overdueGame(unknown.id, 'no-length', OVERDUE_AFTER_MS + 30_000),
          overdueGame(nfl.id, 'unmapped', OVERDUE_AFTER_MS + 30_000, { providerGameIds: [] }),
        ],
      });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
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

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [
        expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'still-late' }),
        expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'also-late' }),
      ]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledTimes(4);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', nfl.selectedProviderMapping?.providerId, ['still-late', 'also-late']);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, []);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', nfl.selectedProviderMapping?.providerId, []);
    });

    it('raises GAME_POSTPONED_NO_DATE, not GAME_OVERDUE, for a Game the feed postponed that still has no new date a whole postponed wait after its start', async () => {
      const nfl = league();
      const game = overdueGame(nfl.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) });
      const { run, findings } = checkOf({ leagues: [nfl], overdue: [game], schedule: offSchedule });

      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledTimes(1);
      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'GAME_POSTPONED_NO_DATE', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: game.sportEventId, providerValue: 'bdl-postponed', providerValueName: null,
      }]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, ['bdl-postponed']);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', nfl.selectedProviderMapping?.providerId, []);
    });

    it('raises nothing yet for a Game postponed within the postponed wait, though a scheduled Game that old would be overdue', async () => {
      const nfl = league();
      const { run, findings } = checkOf({
        leagues: [nfl],
        schedule: offSchedule,
        overdue: [overdueGame(nfl.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, scheduledDate: at(-OVERDUE_AFTER_MS - minutes(TYPICAL_GAME_MINUTES) - 30_000) })],
      });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, []);
    });

    it('raises a postponed Game\'s finding even in a league with no typical game length, since the postponed wait is the same for every league', async () => {
      const unknown = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: UNKNOWN_PROVIDER_LEAGUE }) });
      const { run, findings } = checkOf({
        leagues: [unknown],
        schedule: offSchedule,
        overdue: [overdueGame(unknown.id, 'bdl-postponed', 0, { status: MatchStatus.POSTPONED, scheduledDate: at(-POSTPONED_NO_DATE_AFTER_MS - 30_000) })],
      });

      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(unknown.selectedProviderMapping?.providerId, [expect.objectContaining({ kind: 'GAME_POSTPONED_NO_DATE' })]);
    });

    it('still checks the covered slots, logs the failure and fails the job for good when the overdue check fails', async () => {
      const nfl = league();
      const { run, findings, logger } = checkOf({ leagues: [nfl], overdue: [overdueGame(nfl.id, 'late', OVERDUE_AFTER_MS + 30_000)] });
      findings.raiseOfSourceCounted.mockRejectedValueOnce(new Error('findings write failed'));

      await expect(run()).rejects.toBeInstanceOf(PermanentBackgroundJobError);

      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', nfl.selectedProviderMapping?.providerId, []);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.overdueGamesFailed' }), expect.any(String));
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

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledTimes(2);
      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'SLOT_HAS_NO_GAMES', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, seasonSlotId: 'week-9', providerValue: null, providerValueName: null,
      }]);
    });

    it('raises no SLOT_HAS_NO_GAMES yet for a slot that ended less than the overdue wait ago, and keeps its finding open, while the slot started with no games holds its own', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS - minutes(1))] });

      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [expect.objectContaining({ kind: 'SLOT_GAMES_NOT_PLACED_AT_START', seasonSlotId: 'week-9' })]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', nfl.selectedProviderMapping?.providerId, ['week-9']);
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

      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', nfl.selectedProviderMapping?.providerId, ['week-9', 'round-2']);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', nfl.selectedProviderMapping?.providerId, []);
    });

    it('still checks the Games, logs the failure and fails the job for good when the slot check fails', async () => {
      const nfl = league();
      const { run, findings, logger } = checkOf({ leagues: [nfl], slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS + 30_000)] });
      findings.resolveSlotFindingsNoLongerHeld.mockImplementation(async (kind) => {
        if (kind === 'SLOT_HAS_NO_GAMES') throw new Error('findings write failed');
        return 0;
      });

      await expect(run()).rejects.toBeInstanceOf(PermanentBackgroundJobError);

      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledTimes(4);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.slotsWithoutGamesFailed' }), expect.any(String));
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

      expect(late.findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'SLOT_GAMES_NOT_PLACED_AT_START', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, seasonSlotId: 'week-15', providerValue: null, providerValueName: null,
      }]);
      expect(early.findings.raiseOfSourceCounted).not.toHaveBeenCalled();
      expect(early.findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_GAMES_NOT_PLACED_AT_START', nfl.selectedProviderMapping?.providerId, ['week-15']);
    });

    it('hands the slot to SLOT_HAS_NO_GAMES an overdue wait after its end, resolving its own finding, so one problem holds one finding', async () => {
      const nfl = league();
      const ended: CoveredSlotWithoutGamesView = { sportLeagueId: nfl.id, seasonSlotId: 'final', startsAt: at(-OVERDUE_AFTER_MS - minutes(5)), endsAt: at(-OVERDUE_AFTER_MS - minutes(5)) };
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [ended] });

      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [expect.objectContaining({ kind: 'SLOT_HAS_NO_GAMES', seasonSlotId: 'final' })]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_GAMES_NOT_PLACED_AT_START', nfl.selectedProviderMapping?.providerId, []);
    });
  });

  describe('the missing start time finding (#3064)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const HOUR = minutes(60);
    const roundOne = (status: CoveredSlotWithoutStartView['coveringContests'][number]['earlierSlots'][number]['status'], endedAgoMs: number) => ({ status, startsAt: at(-endedAgoMs - 3 * 24 * HOUR), endsAt: at(-endedAgoMs) });
    const roundTwo = (sportLeagueId: string, earlierSlots: CoveredSlotWithoutStartView['coveringContests'][number]['earlierSlots']): CoveredSlotWithoutStartView => ({
      sportLeagueId, seasonSlotId: 'round-2', windowStartsAt: null, coveringContests: [{ earlierSlots }],
    });

    it('raises nothing for a bracket\'s second round while its first round is in play, and keeps nothing open', async () => {
      const nba = league();
      const { run, findings } = checkOf({ leagues: [nba], schedule: offSchedule, slotsWithoutStart: [roundTwo(nba.id, [roundOne(SeasonSlotStatus.IN_PROGRESS, -HOUR)])] });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('START_TIME_MISSING', nba.selectedProviderMapping?.providerId, []);
    });

    it('raises one WARNING START_TIME_MISSING on the second round once the first round completed and a day has passed, and nothing an hour before', async () => {
      const nba = league();
      const due = checkOf({ leagues: [nba], schedule: offSchedule, slotsWithoutStart: [roundTwo(nba.id, [roundOne(SeasonSlotStatus.COMPLETED, NEXT_START_GRACE_MS)])] });
      const early = checkOf({ leagues: [nba], schedule: offSchedule, slotsWithoutStart: [roundTwo(nba.id, [roundOne(SeasonSlotStatus.COMPLETED, NEXT_START_GRACE_MS - HOUR)])] });

      await due.run();
      await early.run();

      expect(due.findings.raiseOfSourceCounted).toHaveBeenCalledWith(nba.selectedProviderMapping?.providerId, [{
        kind: 'START_TIME_MISSING', severity: 'WARNING', sportLeagueId: nba.id, sportEventId: null, seasonSlotId: 'round-2', providerValue: null, providerValueName: null,
      }]);
      expect(due.findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('START_TIME_MISSING', nba.selectedProviderMapping?.providerId, ['round-2']);
      expect(early.findings.raiseOfSourceCounted).not.toHaveBeenCalled();
    });

    it('raises it on a slot dated by window once its window start has passed, whatever its contest\'s other slots say', async () => {
      const ncaaf = league();
      const bowl: CoveredSlotWithoutStartView = { sportLeagueId: ncaaf.id, seasonSlotId: 'bowl', windowStartsAt: at(-minutes(1)), coveringContests: [{ earlierSlots: [] }] };
      const { run, findings } = checkOf({ leagues: [ncaaf], schedule: offSchedule, slotsWithoutStart: [bowl] });

      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(ncaaf.selectedProviderMapping?.providerId, [expect.objectContaining({ kind: 'START_TIME_MISSING', seasonSlotId: 'bowl' })]);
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
      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nhl.selectedProviderMapping?.providerId, [{
        kind: 'GAME_KICKOFF_MISSING', severity: 'WARNING', sportLeagueId: nhl.id, sportEventId: 'playoffs', providerValue: 'game-5', providerValueName: null,
      }]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_KICKOFF_MISSING', nhl.selectedProviderMapping?.providerId, ['game-5']);
    });

    it('skips a Game its league\'s provider has no id for, and resolves the provider\'s others once every Game has a kickoff', async () => {
      const nhl = league();
      const unmapped = { ...seriesGame(nhl.id, 1, 0, 'x'), providerGameIds: [] };
      const { run, findings } = checkOf({ leagues: [nhl], schedule: offSchedule, undatedGames: [unmapped] });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_KICKOFF_MISSING', nhl.selectedProviderMapping?.providerId, []);
    });
  });

  describe('the Game not started at kickoff finding (#3068)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const pastKickoff = (sportLeagueId: string, externalId: string, kickoffOffsetMs: number, precision: StartPrecision = StartPrecision.DATE_TIME): GameNotStartedView => ({
      sportEventId: 'week-5',
      sportLeagueId,
      status: MatchStatus.SCHEDULED,
      kickoff: { at: at(kickoffOffsetMs), precision },
      providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId }],
    });

    it('reads the kickoffs from 12 hours ago to the start grace ago, and raises one WARNING under the provider\'s game id for a Game still scheduled 31 minutes after its kickoff', async () => {
      const nfl = league();
      const { run, findings, dueWork } = checkOf({ leagues: [nfl], schedule: offSchedule, pastKickoff: [pastKickoff(nfl.id, 'game-1', -minutes(31))] });

      await run();

      expect(dueWork.findGamesPastKickoff).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })], from: at(-minutes(12 * 60)), to: at(-START_GRACE_MS) });
      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'GAME_NOT_STARTED_AT_KICKOFF', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: 'week-5', providerValue: 'game-1', providerValueName: null,
      }]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', nfl.selectedProviderMapping?.providerId, ['game-1']);
    });

    it('raises nothing for a day-only kickoff, whose time is missing rather than late, and resolves the provider\'s others', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, pastKickoff: [pastKickoff(nfl.id, 'game-1', -minutes(5 * 60), StartPrecision.DATE)] });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalledWith(expect.anything(), [expect.objectContaining({ kind: 'GAME_NOT_STARTED_AT_KICKOFF' })]);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', nfl.selectedProviderMapping?.providerId, []);
    });

    it('hands a Game over to GAME_OVERDUE once it is overdue by its league\'s typical length, resolving its not-started finding, and skips a Game the provider has no id for', async () => {
      const nfl = league();
      const overdue = pastKickoff(nfl.id, 'game-1', -minutes(TYPICAL_GAME_MINUTES) - OVERDUE_AFTER_MS - minutes(1));
      const unmapped = { ...pastKickoff(nfl.id, 'x', -minutes(31)), providerGameIds: [] };
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, pastKickoff: [overdue, unmapped] });

      await run();

      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_NOT_STARTED_AT_KICKOFF', nfl.selectedProviderMapping?.providerId, []);
    });
  });

  describe('the plan with no player stats finding (#2026)', () => {
    it('raises PROVIDER_PLAN_HAS_NO_STATS as an ERROR for a league offering a contest that picks players on a plan without stats, and none for a league offering none', async () => {
      const nfl = league();
      const nba = league();
      const { run, findings } = checkOf({ leagues: [nfl, nba], playerPick: [nfl.id], noStatsProviders: [nfl.selectedProviderMapping?.providerCode ?? ''] });

      await run();

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: ProviderSyncFindingKind.PROVIDER_PLAN_HAS_NO_STATS, severity: ProviderSyncFindingSeverity.ERROR, sportLeagueId: nfl.id, sportEventId: null, providerValue: null, providerValueName: null,
      }]);
    });

    it('reads no player-pick leagues when the plan has stats, nor while box score syncs are off', async () => {
      const nfl = league();
      const withStats = checkOf({ leagues: [nfl], playerPick: [nfl.id] });
      const off = checkOf({ leagues: [nfl], playerPick: [nfl.id], noStatsProviders: [nfl.selectedProviderMapping?.providerCode ?? ''], schedule: { ...SCHEDULE, BOX_SCORES: { ...SCHEDULE.BOX_SCORES, enabled: false } } });

      await withStats.run();
      await off.run();

      expect(withStats.dueWork.findPlayerPickLeagueIds).not.toHaveBeenCalled();
      expect(off.dueWork.findPlayerPickLeagueIds).not.toHaveBeenCalled();
      expect(off.findings.raiseOfSourceCounted).not.toHaveBeenCalled();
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

      expect(findings.raiseOfSourceCounted).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, [{
        kind: 'SLOT_NOT_SETTLED', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: week.sportEventId, seasonSlotId: week.seasonSlotId, providerValue: null, providerValueName: null,
      }]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', nfl.selectedProviderMapping?.providerId, [week.seasonSlotId]);
    });

    it('raises nothing while the wait after its last game has not passed, but keeps an open one open', async () => {
      const nfl = league();
      const week = finishedWeek(nfl.id, SETTLE_DUE - minutes(1));
      const { run, findings } = checkOf({ leagues: [nfl], awaitingSettle: [week] });

      await run();

      expect(findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED')).toEqual([]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', nfl.selectedProviderMapping?.providerId, [week.seasonSlotId]);
    });

    it('raises nothing for a slot with a Match still in progress, and resolves its open finding, since its play is not over', async () => {
      const nfl = league();
      const week = finishedWeek(nfl.id, SETTLE_DUE + minutes(60), { matchStatuses: [MatchStatus.COMPLETED, MatchStatus.IN_PROGRESS] });
      const { run, findings } = checkOf({ leagues: [nfl], awaitingSettle: [week] });

      await run();

      expect(findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED')).toEqual([]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', nfl.selectedProviderMapping?.providerId, []);
    });

    it('judges a stroke-play slot by the feed\'s final, not by its rounds, so a tournament the feed called final a wait ago is raised and one it has not called final is not', async () => {
      const pga = league();
      const calledFinal = finishedWeek(pga.id, SETTLE_DUE + minutes(DAY_MINUTES), { scoringFamily: ScoringFamily.STROKE_PLAY, matchStatuses: [MatchStatus.COMPLETED], feedFinalAt: at(-minutes(TYPICAL_GAME_MINUTES) - minutes(1)) });
      const notFinal = finishedWeek(pga.id, SETTLE_DUE + minutes(DAY_MINUTES), { scoringFamily: ScoringFamily.STROKE_PLAY, matchStatuses: [MatchStatus.COMPLETED] });
      const { run, findings } = checkOf({ leagues: [pga], awaitingSettle: [calledFinal, notFinal] });

      await run();

      expect(findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED').map((raise) => raise.seasonSlotId)).toEqual([calledFinal.seasonSlotId]);
    });

    it('holds but never raises a slot of a provider league with no typical game length, as no Game of it is judged overdue', async () => {
      const unknown = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: UNKNOWN_PROVIDER_LEAGUE }) });
      const week = finishedWeek(unknown.id, SETTLE_DUE + minutes(DAY_MINUTES));
      const { run, findings } = checkOf({ leagues: [unknown], awaitingSettle: [week] });

      await run();

      expect(findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'SLOT_NOT_SETTLED')).toEqual([]);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_NOT_SETTLED', unknown.selectedProviderMapping?.providerId, [week.seasonSlotId]);
    });
  });

  describe('the next Season needed finding (#3303)', () => {
    const LEAD_DAYS = 60;
    const nextSeasonRaises = (findings: ReturnType<typeof checkOf>['findings']) => findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'NEXT_SEASON_MISSING');
    const endingIn = (sportLeagueId: string, days: number): SeasonSpanView => ({ sportLeagueId, startsAt: at(-minutes(DAY_MINUTES * 200)), endsAt: at(minutes(DAY_MINUTES * days)) });

    it('raises a WARNING on a league whose current Season ends within the platform lead with no Season after it, and keeps it open', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], seasons: [endingIn(nfl.id, LEAD_DAYS - 1)], schedule: { ...SCHEDULE, nextSeasonLeadDays: LEAD_DAYS } });

      await run();

      expect(nextSeasonRaises(findings)).toEqual([{ kind: 'NEXT_SEASON_MISSING', severity: 'WARNING', sportLeagueId: nfl.id, sportEventId: null, providerValue: null, providerValueName: null }]);
      expect(findings.resolveLeagueFindingsNoLongerHeld).toHaveBeenCalledWith('NEXT_SEASON_MISSING', nfl.selectedProviderMapping?.providerId, [nfl.id]);
    });

    it('raises nothing on a league whose Season ends just past the lead, and resolves its open finding', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], seasons: [endingIn(nfl.id, LEAD_DAYS + 1)], schedule: { ...SCHEDULE, nextSeasonLeadDays: LEAD_DAYS } });

      await run();

      expect(nextSeasonRaises(findings)).toEqual([]);
      expect(findings.resolveLeagueFindingsNoLongerHeld).toHaveBeenCalledWith('NEXT_SEASON_MISSING', nfl.selectedProviderMapping?.providerId, []);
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
    it('reads every league synced from its provider when it runs, leaving out one since deactivated, and raises and resolves each feed\'s findings under that feed\'s own id', async () => {
      const nfl = league();
      const deactivated = league({ isActive: false });
      const otherFeed = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.BALLDONTLIE, providerId: 'other-feed' }) });
      const { run, dueWork, findings } = checkOf({ leagues: [nfl, deactivated, otherFeed] });

      await run();

      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })], now: NOW });
      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: otherFeed.id })], now: NOW });
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', nfl.selectedProviderMapping?.providerId, []);
      expect(findings.resolveSlotFindingsNoLongerHeld).toHaveBeenCalledWith('SLOT_HAS_NO_GAMES', 'other-feed', []);
      expect(findings.resolveSlotFindingsNoLongerHeld.mock.calls.filter(([kind]) => kind === 'SLOT_HAS_NO_GAMES')).toHaveLength(2);
    });

    it('holds the Game of a league that started syncing after the tick queued the job, so the provider-wide resolve keeps its finding open', async () => {
      const nfl = league();
      const newcomer = league();
      const overdue: OverdueGameView = {
        sportEventId: randomUUID(), sportLeagueId: newcomer.id, status: MatchStatus.SCHEDULED,
        scheduledDate: at(-OVERDUE_AFTER_MS - minutes(5) - minutes(TYPICAL_GAME_MINUTES)), providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'newcomer-late' }],
      };
      // The run reads both leagues as synced: the newcomer's sync began after the tick that queued it.
      const { run, findings, dueWork } = checkOf({ leagues: [nfl, newcomer], overdue: [overdue] });

      await run();

      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id }), expect.objectContaining({ sportLeagueId: newcomer.id })], now: NOW });
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', newcomer.selectedProviderMapping?.providerId, ['newcomer-late']);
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
        scheduledDate: at(-OVERDUE_AFTER_MS - minutes(5) - minutes(TYPICAL_GAME_MINUTES)), providerGameIds: [{ providerCode: ProviderCode.BALLDONTLIE, externalId: 'late' }],
      };
      let opened = 0;
      // The findings service dedupes per subject: a finding open already opens none.
      const { run, findings } = checkOf({ leagues: [nfl], overdue: [game], opens: (raises) => { const count = opened === 0 ? raises.length : 0; opened += count; return count; } });

      await expect(run()).resolves.toEqual(expect.objectContaining({ changedCount: 1 }));
      await expect(run()).resolves.toBe(DISCARD_BACKGROUND_JOB);

      expect(findings.raiseOfSourceCounted).toHaveBeenNthCalledWith(2, nfl.selectedProviderMapping?.providerId, [expect.objectContaining({ kind: 'GAME_OVERDUE', providerValue: 'late' })]);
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

      const kindsRaised = findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises.map((raise) => raise.kind));
      expect(kindsRaised.filter((kind) => kind === 'SLOT_NOT_SETTLED')).toHaveLength(2);
      expect(kindsRaised.filter((kind) => kind === 'NEXT_SEASON_MISSING')).toHaveLength(2);
    });
  });

  describe('the load overdue finding (#3282)', () => {
    const TOUR_PROVIDER_LEAGUE = 'tour-provider-league';
    const tour = () => league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: TOUR_PROVIDER_LEAGUE, providerLeagueCode: 'tour' }) });
    const SCORES_EVERY_15 = { [TOUR_PROVIDER_LEAGUE]: [{ syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }] };
    const overdueRaises = (findings: ReturnType<typeof checkOf>['findings']) => findings.raiseOfSourceCounted.mock.calls.flatMap(([, raises]) => raises).filter((raise) => raise.kind === 'PROVIDER_LOAD_OVERDUE');
    /** The league with a Season slot in progress since this many minutes ago. */
    const slotInProgressFor = (sportLeagueId: string, playMinutes: number): LeagueSlotInProgressView => ({ sportLeagueId, inProgressSince: at(-minutes(playMinutes)) });
    const loaded = (syncKind: ProviderSyncKind, minutesAgo: number): ProviderDocumentLoadTime => ({ providerLeagueId: TOUR_PROVIDER_LEAGUE, syncKind, loadedAt: at(-minutes(minutesAgo)) });

    it('raises a WARNING naming the league and the sync kind once a slot of the league has been in progress for the expected gap with no load of the kind, and keeps it open', async () => {
      const league = tour();
      const { run, findings } = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 15)], loadExpectations: SCORES_EVERY_15 });

      await run();

      expect(overdueRaises(findings)).toEqual([{ kind: 'PROVIDER_LOAD_OVERDUE', severity: 'WARNING', sportLeagueId: league.id, sportEventId: null, providerValue: null, providerValueName: null, syncKind: 'SCORES' }]);
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(league.selectedProviderMapping?.providerId, [{ sportLeagueId: league.id, syncKind: 'SCORES' }]);
    });

    it('raises nothing a minute short of the gap, and resolves what was open', async () => {
      const league = tour();
      const { run, findings } = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 14)], loadExpectations: SCORES_EVERY_15 });

      await run();

      expect(overdueRaises(findings)).toEqual([]);
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(league.selectedProviderMapping?.providerId, []);
    });

    it('counts the gap from the newest load of the kind once one came after the slot started: a load 10 minutes ago holds nothing, one 20 minutes ago holds it', async () => {
      const league = tour();
      const fresh = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 120)], loadExpectations: SCORES_EVERY_15, loads: [loaded(ProviderSyncKind.SCORES, 10)] });
      const stale = checkOf({ leagues: [league], inProgress: [slotInProgressFor(league.id, 120)], loadExpectations: SCORES_EVERY_15, loads: [loaded(ProviderSyncKind.SCORES, 20)] });

      await fresh.run();
      await stale.run();

      expect(overdueRaises(fresh.findings)).toEqual([]);
      expect(overdueRaises(stale.findings).map((raise) => raise.syncKind)).toEqual(['SCORES']);
    });

    it('judges each sync kind by its own gap and its own loads: a fresh FIELD load does not stand in for SCORES', async () => {
      const league = tour();
      const { run, findings } = checkOf({
        leagues: [league],
        inProgress: [slotInProgressFor(league.id, 120)],
        loadExpectations: { [TOUR_PROVIDER_LEAGUE]: [{ syncKind: ProviderSyncKind.FIELD, expectedGapMinutes: 60 }, { syncKind: ProviderSyncKind.SCORES, expectedGapMinutes: 15 }] },
        loads: [loaded(ProviderSyncKind.FIELD, 5)],
      });

      await run();

      expect(overdueRaises(findings).map((raise) => raise.syncKind)).toEqual(['SCORES']);
    });

    it('raises a WARNING for a league whose slot is in progress though its Game in play has no start time, judging by the slot and not the Games', async () => {
      const league = tour();
      const undated = liveEvent(league.id, { games: [{ scheduledDate: null, playedAsField: true }] });
      const { run, findings } = checkOf({ leagues: [league], live: [undated], inProgress: [slotInProgressFor(league.id, 120)], loadExpectations: SCORES_EVERY_15, loads: [loaded(ProviderSyncKind.SCORES, 60)] });

      await run();

      expect(overdueRaises(findings).map((raise) => [raise.sportLeagueId, raise.syncKind])).toEqual([[league.id, 'SCORES']]);
    });

    it('raises nothing while no slot of the league is in progress, even with a Game in play, however old its newest load, and resolves what was open', async () => {
      const league = tour();
      const { run, findings } = checkOf({ leagues: [league], live: [liveEvent(league.id, { games: [{ scheduledDate: at(-minutes(120)), playedAsField: true }] })], inProgress: [], loadExpectations: SCORES_EVERY_15, loads: [loaded(ProviderSyncKind.SCORES, DAY_MINUTES)] });

      await run();

      expect(overdueRaises(findings)).toEqual([]);
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(league.selectedProviderMapping?.providerId, []);
    });

    it('reads neither the slots in progress nor the loads for leagues whose provider league expects none, and resolves what was open', async () => {
      const nfl = league();
      const { run, findings, documents, dueWork } = checkOf({ leagues: [nfl], schedule: { ...SCHEDULE, SCORES: { ...SCHEDULE.SCORES, enabled: false } } });

      await run();

      expect(documents.findNewestLoadTimes).not.toHaveBeenCalled();
      expect(dueWork.findLeaguesWithSlotInProgress).not.toHaveBeenCalled();
      expect(findings.resolveLoadOverdueNoLongerHeld).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, []);
    });

    it('reads the loads of the expecting provider leagues once, however many leagues sync from one', async () => {
      const first = tour();
      const second = tour();
      const { run, findings, documents } = checkOf({ leagues: [first, second], inProgress: [slotInProgressFor(first.id, 30), slotInProgressFor(second.id, 5)], loadExpectations: SCORES_EVERY_15 });

      await run();

      expect(documents.findNewestLoadTimes).toHaveBeenCalledTimes(1);
      expect(documents.findNewestLoadTimes).toHaveBeenCalledWith([TOUR_PROVIDER_LEAGUE]);
      expect(overdueRaises(findings).map((raise) => raise.sportLeagueId)).toEqual([first.id]);
    });
  });
});
