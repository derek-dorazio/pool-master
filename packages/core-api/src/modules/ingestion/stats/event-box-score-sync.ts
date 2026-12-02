/**
 * The BOX_SCORES sync kind (#2026 part B, plan §5): the sync tick queues a SYNC_EVENT_BOX_SCORES
 * job for each event with a Game whose box score is due (`SyncDueWorkReader.findBoxScoreGames`):
 * in a league offering a contest that picks players, in a slot such a contest covers, in play or
 * final until that contest settles. The job reads those Games' box scores through
 * `GameBoxScoreSync` and records one BOX_SCORES sync run, COMPLETED with what it wrote or FAILED
 * with why. The job carries its provider's code, so it shares the provider's one rate budget.
 */

import type { ProviderSyncRunRepository, SportLeagueRepository } from '@poolmaster/shared/db';
import {
  ProviderSyncKind,
  ProviderSyncRunStatus,
  type BackgroundJobOutcome,
  type ProviderSyncRun,
} from '@poolmaster/shared/domain';
import { errorMessage } from '../../../core/error-message';
import { PermanentBackgroundJobError, type BackgroundJobContext } from '../../background-jobs/background-job-runner';
import type { ProviderSyncFindingService } from '../findings/provider-sync-finding-service';
import type { GameBoxScoreSync, GameBoxScoreSyncResult } from './game-box-score-sync';
import type { GamePlayerStatWriteCounts } from './game-player-stat-writer';
import type { SyncEventBoxScoresJobPayload } from './event-box-score-sync-job';

export interface EventBoxScoreSyncOptions {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  boxScores: Pick<GameBoxScoreSync, 'syncGames'>;
  syncRuns: Pick<ProviderSyncRunRepository, 'create' | 'update'>;
  findings: Pick<ProviderSyncFindingService, 'checkRunOutcome'>;
  now?: () => Date;
}

/** Runs an event's box score sync job for its Games that are due. */
export class EventBoxScoreSync {
  private readonly now: () => Date;

  constructor(private readonly options: EventBoxScoreSyncOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** The SYNC_EVENT_BOX_SCORES job. */
  async run(payload: SyncEventBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'trigger'>): Promise<BackgroundJobOutcome> {
    const sportLeague = await this.options.sportLeagues.findById(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const selected = sportLeague.selectedProviderMapping;
    if (selected === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);

    const startedAt = this.now();
    const run = await this.options.syncRuns.create({
      providerCode: selected.providerCode,
      kind: ProviderSyncKind.BOX_SCORES,
      trigger: context.trigger,
      sportLeagueId: sportLeague.id,
      sportEventId: payload.sportEventId,
      backgroundJobId: context.jobId,
      status: ProviderSyncRunStatus.IN_PROGRESS,
      startedAt,
      completedAt: null,
      summary: `Reading ${String(payload.sportEventRoundMatchGameIds.length)} box scores.`,
      stats: {},
      changedCount: null,
      errorCount: 0,
      createdAt: startedAt,
    });

    let result: GameBoxScoreSyncResult;
    try {
      result = await this.options.boxScores.syncGames(sportLeague.id, payload.sportEventRoundMatchGameIds);
    } catch (error) {
      await this.finish(run, startedAt, { status: ProviderSyncRunStatus.FAILED, summary: `Failed: ${errorMessage(error)}`, stats: {}, changedCount: null, errorCount: 1 });
      throw error;
    }
    if (!result.planHasStats) {
      await this.finish(run, startedAt, { status: ProviderSyncRunStatus.COMPLETED, summary: `${selected.providerName}'s plan has no player stats, so no box score was read.`, stats: {}, changedCount: 0, errorCount: 0 });
      return { changedCount: 0, result: { syncRunId: run.id, planHasStats: false } };
    }
    const { gamesRead, gamesChanged, rowsWritten, playersNotInGame, playersNotInGameTeamUnmapped, playersUnmapped, gamesChangedAfterSettlement } = result;
    const counts: GamePlayerStatWriteCounts = { gamesRead, gamesChanged, rowsWritten, playersNotInGame, playersNotInGameTeamUnmapped, playersUnmapped, gamesChangedAfterSettlement };
    await this.finish(run, startedAt, {
      status: ProviderSyncRunStatus.COMPLETED,
      summary: `Read ${String(counts.gamesRead)} box scores: ${String(counts.gamesChanged)} Games changed, ${String(counts.rowsWritten)} stat rows written.`,
      stats: { ...counts },
      changedCount: counts.gamesChanged,
      errorCount: 0,
    });
    return { changedCount: counts.gamesChanged, result: { syncRunId: run.id, ...counts } };
  }

  private async finish(
    run: ProviderSyncRun,
    startedAt: Date,
    outcome: { status: typeof ProviderSyncRunStatus.COMPLETED | typeof ProviderSyncRunStatus.FAILED; summary: string; stats: Record<string, number>; changedCount: number | null; errorCount: number },
  ): Promise<void> {
    await this.options.syncRuns.update(run.id, { ...outcome, startedAt, completedAt: this.now() });
    await this.options.findings.checkRunOutcome(run, outcome.status);
  }
}
