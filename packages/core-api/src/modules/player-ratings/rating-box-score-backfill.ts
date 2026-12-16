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
 * It runs only in a league offering a contest that picks players (`PLAYER_PICK_CONTEST_TYPES`),
 * the leagues whose box scores are read at all. It gives way to its provider's syncs: while any
 * provider sync job keyed to the same Provider row is due, it runs again one interval later without
 * calling the provider. Its reads go through the provider client's shared rate limiter, as every
 * job's do.
 */

import type { Clock } from '../../core/clock';
import type { BackgroundJobRepository, SportLeagueRepository, SyncDueWorkReader } from '@poolmaster/shared/db';
import {
  syncProviderOf,
  ProviderSyncKind,
  BackgroundJobKind,
  BackgroundJobType,
  JobErrorType,
  backgroundJobTypesOfKind,
  syncSeasonStateOf,
  type BackgroundJobRequest,
  type ProviderCode,
} from '@poolmaster/shared/domain';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { schedulePolicyDelayMs } from '../../core/schedule-policy-delay';
import type { JobRequests } from '../background-jobs/background-job-queue';
import { QueuesJobs, type BackgroundJobAnswer } from '../background-jobs/background-job-outcome';
import { PermanentBackgroundJobError, type BackgroundJobContext } from '../background-jobs/background-job-runner';
import type { DeferredJobError } from '../background-jobs/job-error-type';
import type { GameBoxScoreSync } from '../ingestion/stats/game-box-score-sync';
import type { PlayerRatingService } from './player-rating-service';
import { backfillRatingBoxScoresRequest, type BackfillRatingBoxScoresJobPayload } from './rating-box-score-backfill-job';

/** The provider syncs a backfill gives way to: every sync job but its own kind. */
const PROVIDER_SYNC_TYPES = backgroundJobTypesOfKind(BackgroundJobKind.SYNC).filter((type) => type !== BackgroundJobType.BACKFILL_RATING_BOX_SCORES);

/** A provider sync of the backfill's Provider is due: the backfill runs again later, and the try does not count. */
class RatingBackfillGaveWayError extends Error implements DeferredJobError {
  readonly jobErrorType = JobErrorType.CHECK_FAILED;

  constructor(readonly deferUntil: Date) {
    super(`A sync of the same provider is due, so the rating box score backfill runs again at ${deferUntil.toISOString()}`);
    this.name = 'RatingBackfillGaveWayError';
  }
}

export interface RatingBoxScoreBackfillDeps {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  ratings: Pick<PlayerRatingService, 'findMissingWindowGames'>;
  dueWork: Pick<SyncDueWorkReader, 'findPlayerPickLeagueIds' | 'findSeasonSpans'>;
  schedule: { getConfig(): Promise<Pick<IngestionScheduleConfig, 'BOX_SCORES' | 'seasonLeadDays'>> };
  jobHistory: Pick<BackgroundJobRepository, 'hasDueJob'>;
  /** The Provider row of a code, as the job queue keys a sync job to it; undefined for a code with no row. */
  providerIdOf: (code: ProviderCode) => string | undefined;
  boxScores: Pick<GameBoxScoreSync, 'syncGames'>;
  jobs: JobRequests;
  now: Clock;
}

/** What one run did, for the job's record. */
export interface RatingBoxScoreBackfillResult {
  /** Why nothing was read, when nothing was. */
  skipped?: 'NO_PLAYER_PICK_CONTEST' | 'PLAN_HAS_NO_STATS';
  sportEventId: string | null;
  gamesAsked: number;
  rowsWritten: number;
  /** Whether another run was asked for, for the Games still missing. */
  continued: boolean;
}

/** One run's record, and its own next run when Games remain. */
interface RatingBoxScoreBackfillRun {
  result: RatingBoxScoreBackfillResult;
  next?: BackgroundJobRequest;
}

export class RatingBoxScoreBackfill {
  constructor(private readonly deps: RatingBoxScoreBackfillDeps) {}

  async run(payload: BackfillRatingBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'renewLease'>): Promise<BackgroundJobAnswer> {
    const { result, next } = await this.backfill(payload, context);
    const outcome = { changedCount: result.rowsWritten, result: { ...result } };
    return next === undefined ? outcome : new QueuesJobs([next], () => outcome);
  }

  private async backfill(payload: BackfillRatingBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'renewLease'>): Promise<RatingBoxScoreBackfillRun> {
    const nothing = { sportEventId: null, gamesAsked: 0, rowsWritten: 0, continued: false };
    const sportLeague = await this.deps.sportLeagues.findById(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const mapping = syncProviderOf(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (mapping === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);
    const league = { sportLeagueId: sportLeague.id, sportLeagueProviderMappingId: mapping.id };

    const offering = await this.deps.dueWork.findPlayerPickLeagueIds({ leagues: [league] });
    if (!offering.has(sportLeague.id)) return { result: { ...nothing, skipped: 'NO_PLAYER_PICK_CONTEST' } };

    const now = this.now();
    const nextRunAt = new Date(now.getTime() + await this.boxScoreIntervalMs(league, now));
    const providerId = this.deps.providerIdOf(mapping.providerCode);
    if (providerId !== undefined && await this.deps.jobHistory.hasDueJob({ providerId, types: PROVIDER_SYNC_TYPES, now })) {
      throw new RatingBackfillGaveWayError(nextRunAt);
    }

    const asked = new Set(payload.askedGameIds);
    const remaining = (await this.deps.ratings.findMissingWindowGames(sportLeague.id)).filter((game) => !asked.has(game.sportEventRoundMatchGameId));
    if (remaining.length === 0) return { result: nothing };

    const sportEventId = remaining[0].sportEventId;
    const gameIds = remaining.filter((game) => game.sportEventId === sportEventId).map((game) => game.sportEventRoundMatchGameId);
    const read = await this.deps.boxScores.syncGames(sportLeague.id, sportEventId, gameIds);
    if (!await context.renewLease()) throw new Error(`Another try took over ${sportLeague.name}'s rating box score backfill`);
    if (!read.planHasStats) return { result: { ...nothing, sportEventId, gamesAsked: gameIds.length, skipped: 'PLAN_HAS_NO_STATS' } };

    const next: BackfillRatingBoxScoresJobPayload = {
      sportLeagueId: sportLeague.id,
      askedGameIds: [...asked, ...gameIds],
    };
    const continued = remaining.some((game) => game.sportEventId !== sportEventId);
    return {
      result: { sportEventId, gamesAsked: gameIds.length, rowsWritten: read.rowsWritten, continued },
      // Its own next run, one interval later, while Games remain.
      ...(continued && { next: backfillRatingBoxScoresRequest(this.deps.jobs, next, { providerCode: mapping.providerCode, runAt: nextRunAt }) }),
    };
  }

  /** The league's BOX_SCORES interval for its Season state now, as the sync tick reads it. */
  private async boxScoreIntervalMs(league: { sportLeagueId: string; sportLeagueProviderMappingId: string }, now: Date): Promise<number> {
    const [config, spans] = await Promise.all([this.deps.schedule.getConfig(), this.deps.dueWork.findSeasonSpans({ leagues: [league], now })]);
    return schedulePolicyDelayMs(config.BOX_SCORES, syncSeasonStateOf(spans, now, config.seasonLeadDays));
  }

  private now(): Date {
    return this.deps.now();
  }
}
