/**
 * The box score backfill of player rating windows (#2029): the
 * BACKFILL_RATING_BOX_SCORES job. A rating run that finds window Games with no stat rows queues it;
 * each run reads one event's missing Games through `GameBoxScoreSync`, and queues the next run one
 * BOX_SCORES interval later while Games remain. It rates nothing itself: the stat writer scores the
 * rows a read writes in the same unit of work (#3118), and that scoring rates the league through the handler map
 * (#2918), so the league is rated after every run that writes rows, not once at the end, and a
 * read that writes none rates nothing.
 *
 * Such a rating still finds the Games not read yet missing and asks for a backfill again. The next
 * run waiting under the league's dedupe key absorbs that ask. Only a rating that lands while the
 * next run is itself running (its key released at the claim) starts a fresh backfill, and the
 * running one's own next run then dedupes away. That window is narrow: the scoring and rating
 * chain takes seconds and a run waits a BOX_SCORES interval of minutes. The cost is a Game the
 * provider never answers for being asked once more. It is no loop, because a backfill asks only
 * for Games still missing.
 *
 * It runs only in a league offering a contest that picks players (`ContestTypeDefinition.picksPlayers`),
 * the leagues whose box scores are read at all. It gives way to its provider's syncs: while any
 * provider sync job keyed to the same Provider row is due, it runs again one interval later without
 * calling the provider. Its reads go through the provider client's shared rate limiter, as every
 * job's do.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { BackgroundJobRepository } from '@poolmaster/shared/db';
import type { SyncDueWorkReads } from '../ingestion/sync-due-work-reader';
import {
  syncProviderOf,
  ProviderSyncKind,
  JobErrorType,
  syncSeasonStateOf,
  endOfItems,
  ItemsEnd,
  type BackgroundJobRequest,
  type ItemCounts,
} from '@poolmaster/shared/domain';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { schedulePolicyDelayMs } from '../../core/schedule-policy-delay';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { QueuesJobs } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError, type BackgroundJobContext, type JobWrite } from '../background-jobs/background-job-runner';
import type { DeferredJobError } from '../background-jobs/job-error-type';
import { failedRowsOf, syncChangedRows } from '../ingestion/core/sync-write-diagnostics';
import type { GameBoxScoreSync } from '../ingestion/stats/game-box-score-sync';
import type { PlayerRatingService } from './player-rating-service';
import { backfillRatingBoxScoresRequest, type BackfillRatingBoxScoresJobPayload } from './rating-box-score-backfill-job';
import type { SportLeagueSyncReads } from '../sport-catalog/sport-league-sync-reader';

/** A provider sync is due: the backfill runs again later, and the try does not count. */
class RatingBackfillGaveWayError extends Error implements DeferredJobError {
  readonly jobErrorType = JobErrorType.CHECK_FAILED;

  constructor(readonly deferUntil: Date) {
    super(`A sync of the same provider is due, so the rating box score backfill runs again at ${deferUntil.toISOString()}`);
    this.name = 'RatingBackfillGaveWayError';
  }
}

export interface RatingBoxScoreBackfillDeps {
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  ratings: Pick<PlayerRatingService, 'findMissingWindowGames'>;
  dueWork: Pick<SyncDueWorkReads, 'findPlayerPickLeagueIds' | 'findSeasonSpans'>;
  schedule: { getConfig(): Promise<Pick<IngestionScheduleConfig, 'BOX_SCORES' | 'seasonLeadDays'>> };
  /** How soon the interval is looked at again when the policy names none. */
  recheckMs: number;
  jobHistory: Pick<BackgroundJobRepository, 'hasDueProviderSync'>;
  boxScores: Pick<GameBoxScoreSync, 'read' | 'write'>;
  jobs: JobRequests;
  logger?: FastifyBaseLogger;
  now: Clock;
}

/** What one run did, for the job's record. */
export interface RatingBoxScoreBackfillResult {
  /** Why nothing was read, when nothing was. */
  skipped?: 'NO_PLAYER_PICK_CONTEST' | 'PLAN_HAS_NO_STATS';
  sportEventId: string | null;
  gamesAsked: number;
  /** Games whose stat rows the read created or rewrote: its change rows (#3283). */
  gamesWritten: number;
  /** Games whose box score could not be read (#4494): each still has none, and is not asked for again by this backfill. */
  gamesFailed: number;
  /** Whether another run was asked for, for the Games still missing. */
  continued: boolean;
}

/** One run's record, and its own next run when Games remain. */
interface RatingBoxScoreBackfillRun {
  result: RatingBoxScoreBackfillResult;
  next?: BackgroundJobRequest;
  /** The Games read and those whose box score could not be (#4494), which the job's end is worked out from. */
  feedRows?: ItemCounts;
}

export class RatingBoxScoreBackfill {
  constructor(private readonly deps: RatingBoxScoreBackfillDeps) {}

  /**
   * The job's fetch (#3005): decides what to read and reads it from the provider, writing nothing.
   * The write it answers is the read's rows, in the job's unit of work with its outcome and its
   * own next run.
   */
  async fetch(payload: BackfillRatingBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'renewLease'>): Promise<JobWrite> {
    const write = await this.read(payload, context);
    return async () => {
      const { result, next, feedRows } = await write();
      const outcome = { changedCount: result.gamesWritten, result: { ...result }, ...(feedRows !== undefined && { feedRows }) };
      // Not one Game could be read: the job is FAILED, and a failed job queues nothing.
      return next === undefined || (feedRows !== undefined && endOfItems(feedRows) === ItemsEnd.FAILED) ? outcome : new QueuesJobs([next], () => outcome);
    };
  }

  private async read(payload: BackfillRatingBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'renewLease'>): Promise<() => Promise<RatingBoxScoreBackfillRun>> {
    const nothing = { sportEventId: null, gamesAsked: 0, gamesWritten: 0, gamesFailed: 0, continued: false };
    const sportLeague = await this.deps.sportLeagues.findSyncProvidersOf(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const mapping = syncProviderOf(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (mapping === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);
    const league = { sportLeagueId: sportLeague.id, sportLeagueProviderMappingId: mapping.id };

    const offering = await this.deps.dueWork.findPlayerPickLeagueIds({ leagues: [league] });
    if (!offering.has(sportLeague.id)) return () => Promise.resolve({ result: { ...nothing, skipped: 'NO_PLAYER_PICK_CONTEST' } });

    const now = this.now();
    const nextRunAt = new Date(now.getTime() + await this.boxScoreIntervalMs(league, now));
    // It gives way to any provider's due sync, its own provider's or another's (#3383): a job names no provider.
    if (await this.deps.jobHistory.hasDueProviderSync(now)) {
      throw new RatingBackfillGaveWayError(nextRunAt);
    }

    const asked = new Set(payload.askedGameIds);
    const remaining = (await this.deps.ratings.findMissingWindowGames(sportLeague.id)).filter((game) => !asked.has(game.sportEventRoundMatchGameId));
    const [first] = remaining;
    if (first === undefined) return () => Promise.resolve({ result: nothing });

    const sportEventId = first.sportEventId;
    const gameIds = remaining.filter((game) => game.sportEventId === sportEventId).map((game) => game.sportEventRoundMatchGameId);
    const read = await this.deps.boxScores.read(sportLeague.id, sportEventId, gameIds);
    if (!await context.renewLease()) throw new Error(`Another try took over ${sportLeague.name}'s rating box score backfill`);

    return async () => {
      const written = await this.deps.boxScores.write(read);
      if (!written.planHasStats) return { result: { ...nothing, sportEventId, gamesAsked: gameIds.length, skipped: 'PLAN_HAS_NO_STATS' } };
      const next: BackfillRatingBoxScoresJobPayload = {
        sportLeagueId: sportLeague.id,
        askedGameIds: [...asked, ...gameIds],
      };
      const continued = remaining.some((game) => game.sportEventId !== sportEventId);
      const failedRows = failedRowsOf(written.writeDiagnostics);
      const feedRows = { done: written.usedRows, failed: failedRows.length };
      if (feedRows.failed > 0) {
        this.deps.logger?.warn({ action: 'playerRatings.backfill.gamesFailed', data: { sportLeagueId: sportLeague.id, sportEventId, failedRows } }, 'A rating box score backfill left out Games whose box score could not be read');
      }
      return {
        feedRows,
        result: { sportEventId, gamesAsked: gameIds.length, gamesWritten: syncChangedRows(written.writeDiagnostics), gamesFailed: feedRows.failed, continued },
        // Its own next run, one interval later, while Games remain.
        ...(continued && { next: backfillRatingBoxScoresRequest(this.deps.jobs, next, { providerCode: mapping.providerCode, runAt: nextRunAt }) }),
      };
    };
  }

  /** The league's BOX_SCORES interval for its Season state now, as the sync tick reads it. */
  private async boxScoreIntervalMs(league: { sportLeagueId: string; sportLeagueProviderMappingId: string }, now: Date): Promise<number> {
    const [config, spans] = await Promise.all([this.deps.schedule.getConfig(), this.deps.dueWork.findSeasonSpans({ leagues: [league], now })]);
    return schedulePolicyDelayMs(config.BOX_SCORES, syncSeasonStateOf(spans, now, config.seasonLeadDays), this.deps.recheckMs);
  }

  private now(): Date {
    return this.deps.now();
  }
}
