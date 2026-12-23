/**
 * The BOX_SCORES sync kind (#2026 part B, plan §5): the sync tick queues a SYNC_EVENT_BOX_SCORES
 * job for each event with a Game whose box score is due (`SyncDueWorkReader.findBoxScoreGames`):
 * in a league offering a contest that picks players, in a slot such a contest covers, in play or
 * final until that contest settles. The job reads those Games' box scores through
 * `GameBoxScoreSync` and records one BOX_SCORES sync run through the sync run ledger, COMPLETED
 * with what it wrote or FAILED with why. The job carries its provider's code, so it shares the
 * provider's one rate budget.
 *
 * It fetches, then writes (#3005). The fetch starts the run and reads the provider with no unit of
 * work open; the run's start, and its failure when the provider fails, each commit at once in a
 * unit of their own, so Activity shows the run while it reads. The write (the stat rows, their
 * scores, the findings and the run's COMPLETED) is one unit of work with the job's outcome: when it
 * fails nothing of it is kept, and the run is marked FAILED after the rollback.
 */

import type { SportLeagueRepository, UnitOfWork } from '@poolmaster/shared/db';
import {
  syncProviderOf,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  type BackgroundJobOutcome,
  type ProviderSyncRun,
} from '@poolmaster/shared/domain';
import { PermanentBackgroundJobError, type BackgroundJobContext, type JobWrite } from '../../background-jobs/background-job-runner';
import { keepWhateverTheOutcome } from '../../../core/unit-of-work';
import type { ProviderSyncRunLedger } from '../persistence/provider-sync-run-ledger';
import type { GameBoxScoreRead, GameBoxScoreSync } from './game-box-score-sync';
import type { GamePlayerStatWriteCounts } from './game-player-stat-writer';
import { emptySyncWriteDiagnostics, syncChangedRows } from '../core/sync-write-diagnostics';
import type { SyncEventBoxScoresJobPayload } from './event-box-score-sync-job';

export interface EventBoxScoreSyncOptions {
  sportLeagues: Pick<SportLeagueRepository, 'findById'>;
  boxScores: Pick<GameBoxScoreSync, 'read' | 'write'>;
  /** Writes the job's run (#2617), and fails the run an earlier try of the job left IN_PROGRESS (#1828) before a retry runs again. */
  runLedger: Pick<ProviderSyncRunLedger, 'failInterruptedRunsOfJob' | 'startRunOfJob' | 'completeRun' | 'failRun'>;
  /** For the run's own marks while the job fetches: each commits at once, apart from the job's writes. */
  unitOfWork: Pick<UnitOfWork, 'run'>;
}

/** Runs an event's box score sync job for its Games that are due. */
export class EventBoxScoreSync {
  constructor(private readonly options: EventBoxScoreSyncOptions) {}

  /** The SYNC_EVENT_BOX_SCORES job's fetch: starts its run and reads the provider, writing none of the job's rows. */
  async fetch(payload: SyncEventBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<JobWrite> {
    const { runLedger, unitOfWork } = this.options;
    if (context.attempt > 1) await unitOfWork.run(() => runLedger.failInterruptedRunsOfJob(context.jobId));
    const sportLeague = await this.options.sportLeagues.findById(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const selected = syncProviderOf(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (selected === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);

    const { run, startedAt } = await unitOfWork.run(() => runLedger.startRunOfJob({
      providerCode: selected.providerCode,
      kind: ProviderSyncKind.BOX_SCORES,
      trigger: context.trigger,
      sportLeagueId: sportLeague.id,
      sportEventId: payload.sportEventId,
    }, context));
    const failRun = (error: unknown) => unitOfWork.run(() => runLedger.failRun(run, startedAt, error, { stats: {} }));

    let read: GameBoxScoreRead;
    try {
      read = await this.options.boxScores.read(sportLeague.id, payload.sportEventId, payload.sportEventRoundMatchGameIds);
    } catch (error) {
      await failRun(error);
      throw error;
    }
    return async () => {
      try {
        return await this.write(read, run, startedAt);
      } catch (error) {
        // After the job's unit of work has rolled back: the run was started before it, and still stands.
        await keepWhateverTheOutcome(() => failRun(error));
        throw error;
      }
    };
  }

  /** The job's write, in its unit of work: what was read, and the run COMPLETED with what it wrote. */
  private async write(read: GameBoxScoreRead, run: ProviderSyncRun, startedAt: Date): Promise<BackgroundJobOutcome> {
    const result = await this.options.boxScores.write(read);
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
