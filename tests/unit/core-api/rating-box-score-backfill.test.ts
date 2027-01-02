/**
 * The rating box score backfill job (#2029) over fakes: which Games each run reads, when it gives
 * way to its provider's due syncs, and how it carries on and finishes. It rates nothing itself: its
 * stat writes rate the league through the handler map (#2918).
 * Its reads against Postgres, and the provider call through the box score sync, are proved in
 * player-ratings.integration.ts.
 */
import { boxScoresAnswering, fetchThenWrite } from '../../support/fetch-then-write';
import { calledVia, viaJobHandler } from '../../support/in-memory-background-jobs';
import { expect } from '@jest/globals';
import type { RatingWindowGame } from '../../../packages/core-api/src/modules/player-ratings/rating-facts-reader';
import { SyncRowFailureReason, BackgroundJobType, JobErrorType, ProviderCode, ProviderSyncStart, SyncWriteDisposition, SyncWriteSubject, type BackgroundJobRequest, type SportLeagueProviderMapping, type SportLeagueSyncProviders } from '@poolmaster/shared/domain';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { jobDeferredUntilOf, jobErrorTypeOf } from '../../../packages/core-api/src/modules/background-jobs/job-error-type';
import { summarizeSyncWriteRows } from '../../../packages/core-api/src/modules/ingestion/core/sync-write-diagnostics';
import type { GameBoxScoreSyncResult } from '../../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';
import { RatingBoxScoreBackfill } from '../../../packages/core-api/src/modules/player-ratings/rating-box-score-backfill';
import { testJobQueue } from '../../support/domain-events';
import { endOfAnswer } from '../../support/job-answers';
import { syncedBy } from '../../support/selected-mapping';
import { TEST_TUNING } from '../../support/system-config';

const NOW = new Date('2027-01-10T12:00:00.000Z');
const INTERVAL_MINUTES = 30;
const LATER = new Date(NOW.getTime() + INTERVAL_MINUTES * 60_000);
const PROVIDER_ROW = 'provider-row-1';

const MAPPING: SportLeagueProviderMapping = {
  id: 'mapping-1', providerLeagueId: 'provider-league-1', providerLeagueCode: 'nfl', providerLeagueName: 'NFL', providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', providerRowId: PROVIDER_ROW, providerIsEnabled: true, providerHasPlayerStats: false, providerLeagueListsPlayers: true, providerSyncStart: ProviderSyncStart.SCHEDULED, providerLeagueStatCorrectionHours: 72,
};
const game = (id: string, sportEventId: string): RatingWindowGame => ({ sportEventRoundMatchGameId: id, sportEventId, sides: [] });
/** A box score read that rewrote this many Games' stat rows: its change rows (#3283). */
const readOf = (gamesWritten: number): Extract<GameBoxScoreSyncResult, { planHasStats: true }> => ({
  planHasStats: true, gamesRead: gamesWritten, usedRows: gamesWritten, playersNotInGame: 0, playersNotInGameTeamUnmapped: 0, playersUnmapped: 0, gamesChangedAfterSettlement: 0,
  writeDiagnostics: summarizeSyncWriteRows(Array.from({ length: gamesWritten }, (_, index) => ({ id: `game-${String(index)}`, entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.UPDATED }))),
});

/** A backfill over a league with these missing Games, newest first, and what its box score reads answer. */
function backfill(input: {
  missing?: RatingWindowGame[];
  offersPlayerPicks?: boolean;
  mapping?: SportLeagueProviderMapping | null;
  league?: 'gone';
  syncDue?: boolean;
  reads?: GameBoxScoreSyncResult;
  leaseHeld?: boolean;
  /** The league's one Season: under way by default. */
  season?: { startsAt: Date; endsAt: Date };
  seasonLeadDays?: number;
}) {
  const asked: { sportLeagueId: string; gameIds: readonly string[] }[] = [];
  const dueAsked: Date[] = [];
  const queued: BackgroundJobRequest[] = [];
  const queue = testJobQueue();
  const service = calledVia(new RatingBoxScoreBackfill({
    sportLeagues: { findSyncProvidersOf: async () => (input.league === 'gone' ? null : { id: 'league-1', name: 'NFL', syncProviders: syncedBy(input.mapping === undefined ? MAPPING : input.mapping) } as SportLeagueSyncProviders) },
    ratings: { findMissingWindowGames: async () => input.missing ?? [] },
    dueWork: {
      findPlayerPickLeagueIds: async () => new Set(input.offersPlayerPicks === false ? [] : ['league-1']),
      // In season by default: its Season spans now.
      findSeasonSpans: async () => [{ sportLeagueId: 'league-1', ...(input.season ?? { startsAt: new Date('2026-09-01T00:00:00.000Z'), endsAt: new Date('2027-02-15T00:00:00.000Z') }) }],
    },
    schedule: { getConfig: async () => ({ BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: INTERVAL_MINUTES }, OFFSEASON: { intervalMinutes: INTERVAL_MINUTES * 4 } } }, seasonLeadDays: input.seasonLeadDays ?? 0 }) },
    jobHistory: { hasDueProviderSync: async (at) => { dueAsked.push(at); return input.syncDue === true; } },
    boxScores: boxScoresAnswering(async (sportLeagueId, _sportEventId, gameIds) => { asked.push({ sportLeagueId, gameIds: [...gameIds] }); return input.reads ?? readOf(2); }),
    jobs: queue,
    now: () => NOW,
    recheckMs: TEST_TUNING.checkEvery.fastMs,
  }), viaJobHandler);
  const context = { renewLease: async () => input.leaseHeld !== false };
  /** The job as the runner ends it: its own next run, when it answers one, is queued. */
  const run = async (...args: Parameters<RatingBoxScoreBackfill['fetch']>) => endOfAnswer(await viaJobHandler(() => fetchThenWrite(service.fetch(...args))), async (requests) => { queued.push(...requests); return requests.length; });
  return { service: { run }, context, asked, dueAsked, queued };
}

describe('RatingBoxScoreBackfill.run', () => {
  it('reads the newest missing event\'s Games, then queues its next run one BOX_SCORES interval later carrying what it asked and wrote', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g3', 'event-2'), game('g2', 'event-1')] });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, run.context)).resolves.toEqual({
      changedCount: 2,
      result: { sportEventId: 'event-2', gamesAsked: 2, gamesWritten: 2, gamesFailed: 0, continued: true },
      feedRows: { done: 2, failed: 0 },
    });
    expect(run.asked).toEqual([{ sportLeagueId: 'league-1', gameIds: ['g4', 'g3'] }]);
    expect(run.queued).toEqual([expect.objectContaining({
      type: BackgroundJobType.BACKFILL_RATING_BOX_SCORES,
      payload: { sportLeagueId: 'league-1', askedGameIds: ['g3', 'g4'] },
      runAt: LATER,
      dedupeKey: `${BackgroundJobType.BACKFILL_RATING_BOX_SCORES}:league-1`,
    })]);
  });

  it('says how many Games\' box scores could not be read, goes on to the next event\'s Games while some were, and queues nothing more when not one was (#4494)', async () => {
    const failedRow = { entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME_PLAYER_STAT, disposition: SyncWriteDisposition.FAILED, failureReason: SyncRowFailureReason.UNREADABLE, error: 'a line names no player', providerCode: ProviderCode.BALLDONTLIE, externalId: '7001' };
    const missing = [game('g4', 'event-2'), game('g3', 'event-2'), game('g2', 'event-1')];
    const some = backfill({ missing, reads: { ...readOf(1), writeDiagnostics: summarizeSyncWriteRows([...readOf(1).writeDiagnostics.rows, failedRow]) } });
    const none = backfill({ missing, reads: { ...readOf(0), writeDiagnostics: summarizeSyncWriteRows([failedRow, failedRow]) } });

    await expect(some.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, some.context)).resolves.toMatchObject({ result: { gamesAsked: 2, gamesWritten: 1, gamesFailed: 1 }, feedRows: { done: 1, failed: 1 } });
    await expect(none.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, none.context)).resolves.toMatchObject({ result: { gamesWritten: 0, gamesFailed: 2 }, feedRows: { done: 0, failed: 2 } });

    expect(some.queued).toHaveLength(1);
    expect(none.queued).toEqual([]);
  });

  it('queues its next run one in-season interval later within the schedule\'s Season lead before its league\'s Season starts, and one off-season interval later before that lead (#2259)', async () => {
    const tenDaysOut = { startsAt: new Date(NOW.getTime() + 10 * 24 * 60 * 60_000), endsAt: new Date(NOW.getTime() + 200 * 24 * 60 * 60_000) };
    const withinLead = backfill({ missing: [game('g2', 'event-1'), game('g1', 'event-0')], season: tenDaysOut, seasonLeadDays: 14 });
    const beforeLead = backfill({ missing: [game('g2', 'event-1'), game('g1', 'event-0')], season: tenDaysOut, seasonLeadDays: 7 });

    await withinLead.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, withinLead.context);
    await beforeLead.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, beforeLead.context);

    expect(withinLead.queued.map((job) => job.runAt)).toEqual([LATER]);
    expect(beforeLead.queued.map((job) => job.runAt)).toEqual([new Date(NOW.getTime() + INTERVAL_MINUTES * 4 * 60_000)]);
  });

  it('skips the Games an earlier run asked for, and on reading the last event queues nothing more, no rating of the league included', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g2', 'event-1')] });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: ['g4'] }, run.context)).resolves.toMatchObject({
      result: { sportEventId: 'event-1', gamesAsked: 1, continued: false },
    });
    expect(run.asked).toEqual([{ sportLeagueId: 'league-1', gameIds: ['g2'] }]);
    expect(run.queued).toEqual([]);
  });

  it('with nothing left to read asks for no Game and queues nothing', async () => {
    const run = backfill({ missing: [game('g4', 'event-2')] });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: ['g4'] }, run.context)).resolves.toMatchObject({ changedCount: 0, result: { gamesAsked: 0, continued: false } });
    expect(run.asked).toEqual([]);
    expect(run.queued).toEqual([]);
  });

  it('gives way while any provider\'s sync is due, its own or another\'s: it asks once, as of now, reads nothing, and runs again one interval later without the try counting', async () => {
    const run = backfill({ missing: [game('g4', 'event-2')], syncDue: true });

    const error = await run.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, run.context).catch((err: unknown) => err);

    expect(jobDeferredUntilOf(error)).toEqual(LATER);
    expect(jobErrorTypeOf(error)).toBe(JobErrorType.CHECK_FAILED);
    expect(run.dueAsked).toEqual([NOW]);
    expect(run.asked).toEqual([]);
    expect(run.queued).toEqual([]);
  });

  it('reads nothing in a league offering no contest that picks players', async () => {
    const run = backfill({ missing: [game('g4', 'event-2')], offersPlayerPicks: false });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, run.context)).resolves.toMatchObject({ changedCount: 0, result: { skipped: 'NO_PLAYER_PICK_CONTEST' } });
    expect(run.dueAsked).toEqual([]);
    expect(run.asked).toEqual([]);
  });

  it('stops, queuing nothing, when the provider\'s plan has no player stats', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g2', 'event-1')], reads: { planHasStats: false } });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, run.context)).resolves.toMatchObject({ result: { skipped: 'PLAN_HAS_NO_STATS', gamesAsked: 1 } });
    expect(run.queued).toEqual([]);
  });

  it('renews its lease after reading, and stops without queuing when another try took the job over', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g2', 'event-1')], leaseHeld: false });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, run.context)).rejects.toThrow('Another try took over NFL\'s rating box score backfill');
    expect(run.queued).toEqual([]);
  });

  it('fails for good for a league that is gone or that no provider syncs any more', async () => {
    const gone = backfill({ league: 'gone' });
    const unsynced = backfill({ mapping: null });

    await expect(gone.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, gone.context)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    await expect(unsynced.service.run({ sportLeagueId: 'league-1', askedGameIds: [] }, unsynced.context)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
  });
});
