/**
 * The BOX_SCORES sync kind (#2026 part B, plan §5): the sync tick queues a SYNC_EVENT_BOX_SCORES
 * job for each event with a Game whose box score is due (`SyncDueWorkReader.findBoxScoreGames`):
 * in a league offering a contest that picks players, in a slot such a contest covers, in play or
 * final until that contest settles. The job reads those Games' box scores through
 * `GameBoxScoreSync` and records one BOX_SCORES sync run through the sync run ledger, COMPLETED
 * with what it wrote, COMPLETED_WITH_ITEM_ERRORS when a Game's box score could not be read and the
 * rest were written (#4494), or FAILED with why. The job carries its provider's code, so it shares the
 * provider's one rate budget.
 *
 * It fetches, then writes (#3005). The fetch starts the run and reads the provider with no unit of
 * work open; the run's start, and its failure when the provider fails, are the run's own marks
 * (`FetchingJobRunMarks`), each committed at once, so Activity shows the run while it reads. The write (the stat rows, their
 * scores, the findings and the run's COMPLETED) is one unit of work with the job's outcome: when it
 * fails nothing of it is kept, and the run is marked FAILED after the rollback.
 */

import type { ProviderSyncRunOfJob } from '@poolmaster/shared/db';
import {
  syncProviderOf,
  ProviderSyncKind,
  ProviderSyncRunOutcomeCode,
  type BackgroundJobOutcome,
} from '@poolmaster/shared/domain';
import { PermanentBackgroundJobError, type BackgroundJobContext, type JobWrite } from '../../background-jobs/background-job-runner';
import type { FetchingJobRunMarks, ProviderSyncRunLedger } from '../persistence/provider-sync-run-ledger';
import type { GameBoxScoreRead, GameBoxScoreSync } from './game-box-score-sync';
import type { GamePlayerStatWriteCounts } from './game-player-stat-writer';
import { emptySyncWriteDiagnostics, syncChangedRows } from '../core/sync-write-diagnostics';
import type { SyncEventBoxScoresJobPayload } from './event-box-score-sync-job';
import type { SportLeagueSyncReads } from '../../sport-catalog/sport-league-sync-reader';

export interface EventBoxScoreSyncOptions {
  sportLeagues: Pick<SportLeagueSyncReads, 'findSyncProvidersOf'>;
  boxScores: Pick<GameBoxScoreSync, 'read' | 'write'>;
  /** Starts the job's run and fails it (#2617, #1828): the run's own marks, each committed at once, apart from the job's writes. */
  runMarks: Pick<FetchingJobRunMarks, 'start'>;
  /** Completes the run, in the job's unit of work. */
  runLedger: Pick<ProviderSyncRunLedger, 'completeRun'>;
}

/** Runs an event's box score sync job for its Games that are due. */
export class EventBoxScoreSync {
  constructor(private readonly options: EventBoxScoreSyncOptions) {}

  /** The SYNC_EVENT_BOX_SCORES job's fetch: starts its run and reads the provider, writing none of the job's rows. */
  async fetch(payload: SyncEventBoxScoresJobPayload, context: Pick<BackgroundJobContext, 'jobId' | 'attempt' | 'trigger'>): Promise<JobWrite> {
    const sportLeague = await this.options.sportLeagues.findSyncProvidersOf(payload.sportLeagueId);
    if (!sportLeague) throw new PermanentBackgroundJobError(`Sport league ${payload.sportLeagueId} no longer exists`);
    const selected = syncProviderOf(sportLeague, ProviderSyncKind.BOX_SCORES);
    if (selected === null) throw new PermanentBackgroundJobError(`No provider syncs ${sportLeague.name} any more`);

    const marked = await this.options.runMarks.start({
      providerCode: selected.providerCode,
      kind: ProviderSyncKind.BOX_SCORES,
      trigger: context.trigger,
      sportLeagueId: sportLeague.id,
      sportEventId: payload.sportEventId,
    }, context);

    let read: GameBoxScoreRead;
    try {
      read = await this.options.boxScores.read(sportLeague.id, payload.sportEventId, payload.sportEventRoundMatchGameIds);
    } catch (error) {
      await marked.fail(error);
      throw error;
    }
    return async () => {
      try {
        return await this.write(read, marked.run, marked.startedAt);
      } catch (error) {
        // Marked once the job's unit of work has rolled back: the run was started before it, and still stands.
        await marked.fail(error);
        throw error;
      }
    };
  }

  /** The job's write, in its unit of work: what was read, and the run COMPLETED with what it wrote. */
  private async write(read: GameBoxScoreRead, run: ProviderSyncRunOfJob, startedAt: Date): Promise<BackgroundJobOutcome> {
    const result = await this.options.boxScores.write(read);
    if (!result.planHasStats) {
      await this.options.runLedger.completeRun(run, startedAt, { outcomeCode: ProviderSyncRunOutcomeCode.NO_PLAYER_STATS, stats: {}, writeDiagnostics: emptySyncWriteDiagnostics(), usedRows: 0 });
      return { changedCount: 0, result: { syncRunId: run.id, planHasStats: false } };
    }
    const { usedRows, gamesRead, playersNotInGame, playersNotInGameTeamUnmapped, playersUnmapped, gamesChangedAfterSettlement, writeDiagnostics } = result;
    const counts: GamePlayerStatWriteCounts = { gamesRead, playersNotInGame, playersNotInGameTeamUnmapped, playersUnmapped, gamesChangedAfterSettlement };
    const feedRows = await this.options.runLedger.completeRun(run, startedAt, { outcomeCode: null, stats: { ...counts }, writeDiagnostics, usedRows });
    return { feedRows, changedCount: syncChangedRows(writeDiagnostics), result: { syncRunId: run.id, ...counts, written: writeDiagnostics.summary } };
  }
}
