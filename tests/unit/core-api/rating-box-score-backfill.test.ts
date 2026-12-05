/**
 * The rating box score backfill job (#2029) over fakes: which Games each run reads, when it gives
 * way to its provider's due syncs, how it carries on and finishes, and when it rates the league.
 * Its reads against Postgres, and the provider call through the box score sync, are proved in
 * player-ratings.integration.ts.
 */
import { expect } from '@jest/globals';
import type { RatingWindowGame } from '@poolmaster/shared/db';
import { BackgroundJobKind, BackgroundJobType, JobErrorType, ProviderCode, backgroundJobTypesOfKind, type BackgroundJobRequest, type SportLeague } from '@poolmaster/shared/domain';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { jobDeferredUntilOf, jobErrorTypeOf } from '../../../packages/core-api/src/modules/background-jobs/job-error-type';
import type { GameBoxScoreSyncResult } from '../../../packages/core-api/src/modules/ingestion/stats/game-box-score-sync';
import { RatingBoxScoreBackfill } from '../../../packages/core-api/src/modules/player-ratings/rating-box-score-backfill';
import { testJobQueue } from '../../support/domain-events';

const NOW = new Date('2027-01-10T12:00:00.000Z');
const INTERVAL_MINUTES = 30;
const LATER = new Date(NOW.getTime() + INTERVAL_MINUTES * 60_000);
const PROVIDER_ROW = 'provider-row-1';

const MAPPING: NonNullable<SportLeague['selectedProviderMapping']> = {
  id: 'mapping-1', providerLeagueId: 'provider-league-1', providerLeagueCode: 'nfl', providerLeagueName: 'NFL', providerCode: ProviderCode.BALLDONTLIE, providerName: 'BALLDONTLIE', providerId: 'adapter-id-1',
};
const game = (id: string, sportEventId: string): RatingWindowGame => ({ sportEventRoundMatchGameId: id, sportEventId, sides: [] });
const read = (rowsWritten: number): GameBoxScoreSyncResult => ({ planHasStats: true, gamesRead: 1, gamesChanged: rowsWritten === 0 ? 0 : 1, rowsWritten, playersNotInGame: 0, playersNotInGameTeamUnmapped: 0, playersUnmapped: 0, gamesChangedAfterSettlement: 0 });

/** A backfill over a league with these missing Games, newest first, and what its box score reads answer. */
function backfill(input: {
  missing?: RatingWindowGame[];
  offersPlayerPicks?: boolean;
  mapping?: SportLeague['selectedProviderMapping'];
  league?: 'gone';
  syncDue?: boolean;
  reads?: GameBoxScoreSyncResult;
  leaseHeld?: boolean;
  /** The league's one Season: under way by default. */
  season?: { startsAt: Date; endsAt: Date };
  seasonLeadDays?: number;
}) {
  const asked: { sportLeagueId: string; gameIds: readonly string[] }[] = [];
  const dueAsked: { providerId: string; types: readonly BackgroundJobType[]; now: Date }[] = [];
  const queued: BackgroundJobRequest[] = [];
  const queue = testJobQueue();
  const service = new RatingBoxScoreBackfill({
    sportLeagues: { findById: async () => (input.league === 'gone' ? null : { id: 'league-1', name: 'NFL', selectedProviderMapping: input.mapping === undefined ? MAPPING : input.mapping } as SportLeague) },
    ratings: { findMissingWindowGames: async () => input.missing ?? [] },
    dueWork: {
      findPlayerPickLeagueIds: async () => new Set(input.offersPlayerPicks === false ? [] : ['league-1']),
      // In season by default: its Season spans now.
      findSeasonSpans: async () => [{ sportLeagueId: 'league-1', ...(input.season ?? { startsAt: new Date('2026-09-01T00:00:00.000Z'), endsAt: new Date('2027-02-15T00:00:00.000Z') }) }],
    },
    schedule: { getConfig: async () => ({ BOX_SCORES: { enabled: true, intervals: { IN_SEASON: { intervalMinutes: INTERVAL_MINUTES }, OFFSEASON: { intervalMinutes: INTERVAL_MINUTES * 4 } } }, seasonLeadDays: input.seasonLeadDays ?? 0 }) },
    jobHistory: { hasDueJob: async (due) => { dueAsked.push(due); return input.syncDue === true; } },
    providerIdOf: () => PROVIDER_ROW,
    boxScores: { syncGames: async (sportLeagueId, gameIds) => { asked.push({ sportLeagueId, gameIds }); return input.reads ?? read(5); } },
    jobs: { request: (...args: Parameters<typeof queue.request>) => queue.request(...args), enqueueAll: async (requests) => { queued.push(...requests); return requests.length; } },
    now: () => NOW,
  });
  const context = { renewLease: async () => input.leaseHeld !== false };
  return { service, context, asked, dueAsked, queued };
}

describe('RatingBoxScoreBackfill.run', () => {
  it('reads the newest missing event\'s Games, then queues its next run one BOX_SCORES interval later carrying what it asked and wrote', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g3', 'event-2'), game('g2', 'event-1')] });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 2 }, run.context)).resolves.toEqual({
      changedCount: 5,
      result: { sportEventId: 'event-2', gamesAsked: 2, rowsWritten: 5, continued: true, rated: false },
    });
    expect(run.asked).toEqual([{ sportLeagueId: 'league-1', gameIds: ['g4', 'g3'] }]);
    expect(run.queued).toEqual([expect.objectContaining({
      type: BackgroundJobType.BACKFILL_RATING_BOX_SCORES,
      payload: { sportLeagueId: 'league-1', askedGameIds: ['g3', 'g4'], rowsWritten: 7 },
      runAt: LATER,
      dedupeKey: `${BackgroundJobType.BACKFILL_RATING_BOX_SCORES}:league-1`,
    })]);
  });

  it('queues its next run one in-season interval later within the schedule\'s Season lead before its league\'s Season starts, and one off-season interval later before that lead (#2259)', async () => {
    const tenDaysOut = { startsAt: new Date(NOW.getTime() + 10 * 24 * 60 * 60_000), endsAt: new Date(NOW.getTime() + 200 * 24 * 60 * 60_000) };
    const withinLead = backfill({ missing: [game('g2', 'event-1'), game('g1', 'event-0')], season: tenDaysOut, seasonLeadDays: 14 });
    const beforeLead = backfill({ missing: [game('g2', 'event-1'), game('g1', 'event-0')], season: tenDaysOut, seasonLeadDays: 7 });

    await withinLead.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, withinLead.context);
    await beforeLead.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, beforeLead.context);

    expect(withinLead.queued.map((job) => job.runAt)).toEqual([LATER]);
    expect(beforeLead.queued.map((job) => job.runAt)).toEqual([new Date(NOW.getTime() + INTERVAL_MINUTES * 4 * 60_000)]);
  });

  it('skips the Games an earlier run asked for, and on reading the last event rates the league once', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g2', 'event-1')] });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: ['g4'], rowsWritten: 0 }, run.context)).resolves.toMatchObject({
      result: { sportEventId: 'event-1', gamesAsked: 1, continued: false, rated: true },
    });
    expect(run.asked).toEqual([{ sportLeagueId: 'league-1', gameIds: ['g2'] }]);
    expect(run.queued).toEqual([expect.objectContaining({ type: BackgroundJobType.RATE_LEAGUE_PLAYERS, payload: { sportLeagueId: 'league-1' } })]);
  });

  it('with nothing left to read rates the league when the backfill wrote stat rows, and queues nothing when it wrote none', async () => {
    const wrote = backfill({ missing: [game('g4', 'event-2')] });
    const wroteNothing = backfill({ missing: [game('g4', 'event-2')] });

    await expect(wrote.service.run({ sportLeagueId: 'league-1', askedGameIds: ['g4'], rowsWritten: 3 }, wrote.context)).resolves.toMatchObject({ result: { rated: true, gamesAsked: 0 } });
    await expect(wroteNothing.service.run({ sportLeagueId: 'league-1', askedGameIds: ['g4'], rowsWritten: 0 }, wroteNothing.context)).resolves.toMatchObject({ result: { rated: false, gamesAsked: 0 } });
    expect(wrote.asked).toEqual([]);
    expect(wrote.queued.map((job) => job.type)).toEqual([BackgroundJobType.RATE_LEAGUE_PLAYERS]);
    expect(wroteNothing.queued).toEqual([]);
  });

  it('gives way while a sync of its provider is due: it asks for every other sync job type of that Provider row, reads nothing, and runs again one interval later without the try counting', async () => {
    const run = backfill({ missing: [game('g4', 'event-2')], syncDue: true });

    const error = await run.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, run.context).catch((err: unknown) => err);

    expect(jobDeferredUntilOf(error)).toEqual(LATER);
    expect(jobErrorTypeOf(error)).toBe(JobErrorType.CHECK_FAILED);
    expect(run.dueAsked).toEqual([{
      providerId: PROVIDER_ROW,
      types: backgroundJobTypesOfKind(BackgroundJobKind.SYNC).filter((type) => type !== BackgroundJobType.BACKFILL_RATING_BOX_SCORES),
      now: NOW,
    }]);
    expect(run.asked).toEqual([]);
    expect(run.queued).toEqual([]);
  });

  it('reads nothing in a league offering no contest that picks players', async () => {
    const run = backfill({ missing: [game('g4', 'event-2')], offersPlayerPicks: false });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, run.context)).resolves.toMatchObject({ changedCount: 0, result: { skipped: 'NO_PLAYER_PICK_CONTEST' } });
    expect(run.dueAsked).toEqual([]);
    expect(run.asked).toEqual([]);
  });

  it('stops, queuing nothing, when the provider\'s plan has no player stats', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g2', 'event-1')], reads: { planHasStats: false } });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, run.context)).resolves.toMatchObject({ result: { skipped: 'PLAN_HAS_NO_STATS', gamesAsked: 1 } });
    expect(run.queued).toEqual([]);
  });

  it('renews its lease after reading, and stops without queuing when another try took the job over', async () => {
    const run = backfill({ missing: [game('g4', 'event-2'), game('g2', 'event-1')], leaseHeld: false });

    await expect(run.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, run.context)).rejects.toThrow('Another try took over NFL\'s rating box score backfill');
    expect(run.queued).toEqual([]);
  });

  it('fails for good for a league that is gone or that no provider syncs any more', async () => {
    const gone = backfill({ league: 'gone' });
    const unsynced = backfill({ mapping: null });

    await expect(gone.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, gone.context)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
    await expect(unsynced.service.run({ sportLeagueId: 'league-1', askedGameIds: [], rowsWritten: 0 }, unsynced.context)).rejects.toBeInstanceOf(PermanentBackgroundJobError);
  });
});
