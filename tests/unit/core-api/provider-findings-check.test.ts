/**
 * Unit tests: the provider findings check (#2921), the CHECK_PROVIDER_FINDINGS job the sync tick
 * queues per provider. It raises and resolves the provider's clock-driven findings, with fake reads
 * of the Games, slots and live events and a fake findings service.
 */

import { randomUUID } from 'node:crypto';
import type { CoveredSlotWithoutGamesView, LiveEventView, OverdueGameView, SyncDueWorkReader } from '@poolmaster/shared/db';
import { MatchStatus, OVERDUE_AFTER_MS, POSTPONED_NO_DATE_AFTER_MS, ProviderCode, ProviderSyncFindingKind, ProviderSyncFindingSeverity, type SportLeague } from '@poolmaster/shared/domain';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { ProviderFindingsCheck } from '../../../packages/core-api/src/modules/ingestion/findings/provider-findings-check';
import type { GameFindingKind, ProviderSyncFindingService } from '../../../packages/core-api/src/modules/ingestion/findings/provider-sync-finding-service';
import { mockFn } from '../../support/mock-fn';
import { buildProviderMapping, buildSportLeague } from '../../factories';
import { fakeLogger } from '../../support/fake-logger';
import { fakeSportDataProvider, registryWith } from '../../support/fake-sport-data-provider';

const NOW = new Date('2026-11-27T18:00:00.000Z');
const minutes = (count: number) => count * 60_000;
const at = (offsetMs: number) => new Date(NOW.getTime() + offsetMs);

const PGA_PROVIDER_LEAGUE = 'pga-provider-league';
/** A provider league no Provider row has: it has no typical game length. */
const UNKNOWN_PROVIDER_LEAGUE = 'unknown-provider-league';
/** Every other provider league's typical game length. */
const TYPICAL_GAME_MINUTES = 180;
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

/** The check over fake reads (the leagues given are those its run reads as synced), and its job's run for BALLDONTLIE. */
function checkOf(options: {
  leagues: SportLeague[];
  live?: LiveEventView[];
  schedule?: typeof SCHEDULE;
  /** The Games the overdue read gives: by default none. */
  overdue?: OverdueGameView[];
  /** The covered slots past their end with no Game: by default none. */
  slotsWithoutGames?: CoveredSlotWithoutGamesView[];
  /** The leagues offering a contest that picks players: by default none. */
  playerPick?: string[];
  /** The provider codes whose plans have no player stats: by default none. */
  noStatsProviders?: string[];
  /** How many findings each raise opens: by default as many as it raises. */
  opens?: (raises: readonly unknown[]) => number;
}) {
  const findings = {
    raiseOfSourceCounted: mockFn<ProviderSyncFindingService['raiseOfSourceCounted']>(async (_providerSourceId, raises) => (options.opens ?? ((all) => all.length))(raises)),
    resolveGameFindingsNoLongerHeld: jest.fn(async (_kind: GameFindingKind, _providerSourceId: string, _heldGameIds: readonly string[]) => 0),
    resolveSlotsWithoutGamesNoLongerHeld: jest.fn(async (_providerSourceId: string, _heldSeasonSlotIds: readonly string[]) => 0),
  };
  let now = NOW;
  const dueWork: Pick<SyncDueWorkReader, 'findLiveEvents' | 'findOverdueGames' | 'findCoveredSlotsWithoutGames' | 'findPlayerPickLeagueIds'> = {
    findLiveEvents: jest.fn(async () => options.live ?? []),
    findOverdueGames: jest.fn(async () => options.overdue ?? []),
    findCoveredSlotsWithoutGames: jest.fn(async () => options.slotsWithoutGames ?? []),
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
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(10)) });
      const { run, findings } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
    });

    it('raises a WARNING on the event under its provider once its scores have been quiet past its league\'s window, and again on each later run while they stay quiet, so a run that comes late still raises it', async () => {
      const nfl = league();
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(23)) });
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
      const live = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(45)), playedAsField: false }], lastScoresChangedAt: at(-minutes(20)) });
      const { run, findings, logger } = checkOf({ leagues: [nfl], live: [live], schedule: scoresOnly });
      findings.raiseOfSourceCounted.mockRejectedValueOnce(new Error('findings write failed'));

      await expect(run()).rejects.toBeInstanceOf(PermanentBackgroundJobError);

      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.quietLiveScoresFailed' }), expect.any(String));
    });

    it('counts quiet from when play got under way when the scores never changed, and from a later notification when there was one', async () => {
      const nfl = league();
      const neverChanged = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(20)), playedAsField: false }] });
      const heardLately = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(60)), playedAsField: false }], lastHeardAt: at(-minutes(5)) });
      const { run, findings } = checkOf({ leagues: [nfl], live: [neverChanged, heardLately], schedule: scoresOnly });

      await run();

      expect(raisedEvents(findings)).toEqual([neverChanged.sportEventId]);
    });

    it('takes each provider league\'s own window: a golf round quiet for an hour raises nothing', async () => {
      const pga = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerLeagueId: PGA_PROVIDER_LEAGUE, providerLeagueCode: 'pga' }) });
      const round = liveEvent(pga.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(60)), playedAsField: true }] });
      const { run, findings } = checkOf({ leagues: [pga], live: [round], schedule: scoresOnly });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
    });

    it('raises nothing for an event with no Game under way yet, nor while live score syncs are off', async () => {
      const nfl = league();
      const notStarted = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: null, playedAsField: false }] });
      const quiet = liveEvent(nfl.id, { games: [{ status: MatchStatus.IN_PROGRESS, scheduledDate: at(-minutes(20)), playedAsField: false }] });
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
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledTimes(2);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_OVERDUE', nfl.selectedProviderMapping?.providerId, ['still-late', 'also-late']);
      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledWith('GAME_POSTPONED_NO_DATE', nfl.selectedProviderMapping?.providerId, []);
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

      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, []);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.overdueGamesFailed' }), expect.any(String));
    });
  });
  describe('the covered slot with no Games finding (#2383)', () => {
    const offSchedule = { ...SCHEDULE, EVENTS: { ...SCHEDULE.EVENTS, enabled: false }, SCORES: { ...SCHEDULE.SCORES, enabled: false } };
    const slotEnded = (sportLeagueId: string, seasonSlotId: string, agoMs: number): CoveredSlotWithoutGamesView => ({ sportLeagueId, seasonSlotId, endsAt: at(-agoMs) });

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

    it('raises nothing yet for a slot that ended less than the overdue wait ago, and keeps its finding open', async () => {
      const nfl = league();
      const { run, findings } = checkOf({ leagues: [nfl], schedule: offSchedule, slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS - minutes(1))] });

      await run();

      expect(findings.raiseOfSourceCounted).not.toHaveBeenCalled();
      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, ['week-9']);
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

      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenNthCalledWith(1, nfl.selectedProviderMapping?.providerId, ['week-9', 'round-2']);
      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenNthCalledWith(2, nfl.selectedProviderMapping?.providerId, []);
    });

    it('still checks the Games, logs the failure and fails the job for good when the slot check fails', async () => {
      const nfl = league();
      const { run, findings, logger } = checkOf({ leagues: [nfl], slotsWithoutGames: [slotEnded(nfl.id, 'week-9', OVERDUE_AFTER_MS + 30_000)] });
      findings.resolveSlotsWithoutGamesNoLongerHeld.mockRejectedValueOnce(new Error('findings write failed'));

      await expect(run()).rejects.toBeInstanceOf(PermanentBackgroundJobError);

      expect(findings.resolveGameFindingsNoLongerHeld).toHaveBeenCalledTimes(2);
      expect(logger.error).toHaveBeenCalledWith(expect.objectContaining({ action: 'ingestion.syncFinding.slotsWithoutGamesFailed' }), expect.any(String));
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

  describe('the job', () => {
    it('reads every league synced from its provider when it runs, leaving out one since deactivated, and raises and resolves each feed\'s findings under that feed\'s own id', async () => {
      const nfl = league();
      const deactivated = league({ isActive: false });
      const otherFeed = league({ selectedProviderMapping: buildProviderMapping({ id: randomUUID(), providerCode: ProviderCode.BALLDONTLIE, providerId: 'other-feed' }) });
      const { run, dueWork, findings } = checkOf({ leagues: [nfl, deactivated, otherFeed] });

      await run();

      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: nfl.id })], now: NOW });
      expect(dueWork.findOverdueGames).toHaveBeenCalledWith({ leagues: [expect.objectContaining({ sportLeagueId: otherFeed.id })], now: NOW });
      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenCalledWith(nfl.selectedProviderMapping?.providerId, []);
      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenCalledWith('other-feed', []);
      expect(findings.resolveSlotsWithoutGamesNoLongerHeld).toHaveBeenCalledTimes(2);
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
      const { run, findings } = checkOf({ leagues: [nfl], slotsWithoutGames: [{ sportLeagueId: nfl.id, seasonSlotId: 'week-9', endsAt: at(-OVERDUE_AFTER_MS - minutes(5)) }] });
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
  });
});
