/**
 * The BOX_SCORES sync kind (#2026 part B, plan §5): the sync tick queues a SYNC_EVENT_BOX_SCORES
 * job for each event with a Game whose box score is due (`SyncDueWorkReader.findBoxScoreGames`):
 * in a league offering a contest that picks players, in a slot such a contest covers, in play or
 * final until that contest settles. The job reads those Games' box scores through
 * `GameBoxScoreSync` and records one BOX_SCORES sync run through the sync run ledger, COMPLETED
 * with what it wrote or FAILED with why. The job carries its provider's code, so it shares the
 * provider's one rate budget.
 */

import type { SportLeagueRepository } from '@poolmaster/shared/db';
import {
  syncProviderOf,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  type BackgroundJobOutcome,
} from '@poolmaster/shared/domain';
import { PermanentBackgroundJobError, type BackgroundJobContext } from '../../background-jobs/background-job-runner';
import type { ProviderSyncRunLedger } from '../persistence/provider-sync-run-ledger';
import type { GameBoxScoreSync, GameBoxScoreSyncResult } from './game-box-score-sync';
import type { GamePlayerStatWriteCounts } from './game-player-stat-writer';
import { emptySyncWriteDiagnostics, syncChangedRows } from '../core/sync-write-diagnostics';
import type { SyncEventBoxScoresJobPayload } from './event-box-score-sync-job';

export interface EventBoxScoreSyncOptions {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  boxScores: Pick<GameBoxScoreSync, 'syncGames'>;
  /** Writes the job's run (#2617), and fails the run an earlier try of the job left IN_PROGRESS (#1828) before a retry runs again. */
  runLedger: Pick<ProviderSyncRunLedger, 'failInterruptedRunsOfJob' | 'startRunOfJob' | 'completeRun' | 'failRun'>;
}

/** Runs an event's box score sync job for its Games that are due. */
export class EventBoxScoreSync {
  constructor(private readonly options: EventBoxScoreSyncOptions) {}

  /** The SYNC_EVENT_BOX_SCORES job. */
  async run(payload: SyncEventBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<BackgroundJobOutcome> {
    if (context.attempt > 1) await this.options.runLedger.failInterruptedRunsOfJob(context.jobId);
    const sportLeague = await this.options.sportLeagues.findById(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const selected = syncProviderOf(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (selected === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);

    const { run, startedAt } = await this.options.runLedger.startRunOfJob({
      providerCode: selected.providerCode,
      kind: ProviderSyncKind.BOX_SCORES,
      trigger: context.trigger,
      sportLeagueId: sportLeague.id,
      sportEventId: payload.sportEventId,
    }, context);

    let result: GameBoxScoreSyncResult;
    try {
      result = await this.options.boxScores.syncGames(sportLeague.id, payload.sportEventId, payload.sportEventRoundMatchGameIds);
    } catch (error) {
      await this.options.runLedger.failRun(run, startedAt, error, { stats: {} });
      throw error;
    }
    if (!result.planHasStats) {
      await this.options.runLedger.completeRun(run, startedAt, { outcomeCode: ProviderSyncRunOutcomeCode.NO_PLAYER_STATS, stats: {}, writeDiagnostics: emptySyncWriteDiagnostics() });
      return { changedCount: 0, result: { syncRunId: run.id, planHasStats: false } };
    }
    const { gamesRead, playersNotInGame, playersNotInGameTeamUnmapped, playersUnmapped, gamesChangedAfterSettlement, writeDiagnostics } = result;
    const counts: GamePlayerStatWriteCounts = { gamesRead, playersNotInGame, playersNotInGameTeamUnmapped, playersUnmapped, gamesChangedAfterSettlement };
    await this.options.runLedger.completeRun(run, startedAt, { outcomeCode: null, stats: { ...counts }, writeDiagnostics });
    return { changedCount: syncChangedRows(writeDiagnostics), result: { syncRunId: run.id, ...counts, written: writeDiagnostics.summary } };
  }
}
