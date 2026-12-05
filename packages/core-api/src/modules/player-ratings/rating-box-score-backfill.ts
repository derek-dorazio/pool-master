/**
 * The box score backfill of player rating windows (#2029): the
 * BACKFILL_RATING_BOX_SCORES job. A rating run that finds window Games with no stat rows queues it;
 * each run reads one event's missing Games through `GameBoxScoreSync`, and queues the next run one
 * BOX_SCORES interval later while Games remain. The last run rates the league again when the
 * backfill wrote stat rows.
 *
 * It runs only in a league offering a contest that picks players (`PLAYER_PICK_CONTEST_TYPES`),
 * the leagues whose box scores are read at all. It gives way to its provider's syncs: while any
 * provider sync job keyed to the same Provider row is due, it runs again one interval later without
 * calling the provider. Its reads go through the provider client's shared rate limiter, as every
 * job's do.
 */

import type { BackgroundJobRepository, SportLeagueRepository, SyncDueWorkReader } from '@poolmaster/shared/db';
import {
  BackgroundJobKind,
  BackgroundJobType,
  JobErrorType,
  backgroundJobTypesOfKind,
  syncSeasonStateOf,
  type BackgroundJobOutcome,
  type ProviderCode,
} from '@poolmaster/shared/domain';
import type { IngestionScheduleConfig } from '@poolmaster/shared/dto/config.dto';
import { schedulePolicyDelayMs } from '../../core/schedule-policy-delay';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { PermanentBackgroundJobError, type BackgroundJobContext } from '../background-jobs/background-job-runner';
import type { DeferredJobError } from '../background-jobs/job-error-type';
import type { GameBoxScoreSync } from '../ingestion/stats/game-box-score-sync';
import type { PlayerRatingService } from './player-rating-service';
import { backfillRatingBoxScoresRequest, type BackfillRatingBoxScoresJobPayload } from './rating-box-score-backfill-job';
import { rateLeaguePlayersRequest } from './rate-league-players-job';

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
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  now?: () => Date;
}

/** What one run did, for the job's record. */
export interface RatingBoxScoreBackfillResult {
  /** Why nothing was read, when nothing was. */
  skipped?: 'NO_PLAYER_PICK_CONTEST' | 'PLAN_HAS_NO_STATS';
  sportEventId: string | null;
  gamesAsked: number;
  rowsWritten: number;
  /** Whether another run was queued for the Games still missing. */
  continued: boolean;
  /** Whether the league's rating was queued, the backfill done. */
  rated: boolean;
}

export class RatingBoxScoreBackfill {
  constructor(private readonly deps: RatingBoxScoreBackfillDeps) {}

  async run(payload: BackfillRatingBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'renewLease'>): Promise<BackgroundJobOutcome> {
    const result = await this.backfill(payload, context);
    return { changedCount: result.rowsWritten, result: { ...result } };
  }

  private async backfill(payload: BackfillRatingBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'renewLease'>): Promise<RatingBoxScoreBackfillResult> {
    const nothing = { sportEventId: null, gamesAsked: 0, rowsWritten: 0, continued: false, rated: false };
    const sportLeague = await this.deps.sportLeagues.findById(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const mapping = sportLeague.selectedProviderMapping;
    if (mapping === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);
    const league = { sportLeagueId: sportLeague.id, sportLeagueProviderMappingId: mapping.id };

    const offering = await this.deps.dueWork.findPlayerPickLeagueIds({ leagues: [league] });
    if (!offering.has(sportLeague.id)) return { ...nothing, skipped: 'NO_PLAYER_PICK_CONTEST' };

    const now = this.now();
    const nextRunAt = new Date(now.getTime() + await this.boxScoreIntervalMs(league, now));
    const providerId = this.deps.providerIdOf(mapping.providerCode);
    if (providerId !== undefined && await this.deps.jobHistory.hasDueJob({ providerId, types: PROVIDER_SYNC_TYPES, now })) {
      throw new RatingBackfillGaveWayError(nextRunAt);
    }

    const asked = new Set(payload.askedGameIds);
    const remaining = (await this.deps.ratings.findMissingWindowGames(sportLeague.id)).filter((game) => !asked.has(game.sportEventRoundMatchGameId));
    if (remaining.length === 0) return { ...nothing, rated: await this.rateIfWritten(payload) };

    const sportEventId = remaining[0].sportEventId;
    const gameIds = remaining.filter((game) => game.sportEventId === sportEventId).map((game) => game.sportEventRoundMatchGameId);
    const read = await this.deps.boxScores.syncGames(sportLeague.id, gameIds);
    if (!await context.renewLease()) throw new Error(`Another try took over ${sportLeague.name}'s rating box score backfill`);
    if (!read.planHasStats) return { ...nothing, sportEventId, gamesAsked: gameIds.length, skipped: 'PLAN_HAS_NO_STATS' };

    const next: BackfillRatingBoxScoresJobPayload = {
      sportLeagueId: sportLeague.id,
      askedGameIds: [...asked, ...gameIds],
      rowsWritten: payload.rowsWritten + read.rowsWritten,
    };
    const continued = remaining.some((game) => game.sportEventId !== sportEventId);
    if (continued) {
      // poolmaster-allow-direct-job: the backfill queues its own next run, one interval later
      await this.deps.jobs.enqueueAll([backfillRatingBoxScoresRequest(this.deps.jobs, next, { providerCode: mapping.providerCode, runAt: nextRunAt })]);
    }
    return { sportEventId, gamesAsked: gameIds.length, rowsWritten: read.rowsWritten, continued, rated: continued ? false : await this.rateIfWritten(next) };
  }

  /** The league is rated again when the backfill wrote stat rows; one that wrote none would find the same Games missing. */
  private async rateIfWritten(payload: BackfillRatingBoxScoresJobPayload): Promise<boolean> {
    if (payload.rowsWritten === 0) return false;
    // poolmaster-allow-direct-job: the finished backfill rates its league
    await this.deps.jobs.enqueueAll([rateLeaguePlayersRequest(this.deps.jobs, payload.sportLeagueId)]);
    return true;
  }

  /** The league's BOX_SCORES interval for its Season state now, as the sync tick reads it. */
  private async boxScoreIntervalMs(league: { sportLeagueId: string; sportLeagueProviderMappingId: string }, now: Date): Promise<number> {
    const [config, spans] = await Promise.all([this.deps.schedule.getConfig(), this.deps.dueWork.findSeasonSpans({ leagues: [league], now })]);
    return schedulePolicyDelayMs(config.BOX_SCORES, syncSeasonStateOf(spans, now, config.seasonLeadDays));
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}
