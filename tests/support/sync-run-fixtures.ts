import type { ProviderSyncRunCreate, ProviderSyncRunRepository } from '@poolmaster/shared/db';
import { ProviderSyncRunStatus, SYNC_RUN_COMPLETE, SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS, SYNC_RUN_FAIL, type ProviderSyncRun } from '@poolmaster/shared/domain';

/**
 * What every sync run says about itself (#1819), for a test whose run's kind, trigger and scope
 * are not what it checks: a scheduled scores sync with no PoolMaster ids and no job.
 */
export const SCHEDULED_SCORES_RUN: Pick<ProviderSyncRun, 'kind' | 'trigger' | 'sportLeagueId' | 'sportEventId' | 'backgroundJobId'> = {
  kind: 'SCORES',
  trigger: 'SCHEDULE',
  sportLeagueId: null,
  sportEventId: null,
  backgroundJobId: null,
};

/** A run to seed in any status: `ProviderSyncRunCreate` with its status widened to the whole enum. */
export type SeededSyncRun = Omit<ProviderSyncRunCreate, 'status'> & { status: ProviderSyncRunStatus };

/**
 * Seeds a run in any status through the port (#3160): a run is created SUBMITTED or IN_PROGRESS,
 * so a finished one is created IN_PROGRESS and moved to COMPLETED or FAILED, as a try ends it.
 * Answers the run as stored.
 */
export async function seedSyncRun(repo: Pick<ProviderSyncRunRepository, 'create' | 'move'>, input: SeededSyncRun): Promise<ProviderSyncRun> {
  const { status } = input;
  if (status === ProviderSyncRunStatus.SUBMITTED || status === ProviderSyncRunStatus.IN_PROGRESS) return repo.create({ ...input, status });
  if (status === ProviderSyncRunStatus.CANCELLED) throw new Error(`No move reaches a sync run's ${status} status`);
  const run = await repo.create({ ...input, status: ProviderSyncRunStatus.IN_PROGRESS });
  const move = { [ProviderSyncRunStatus.COMPLETED]: SYNC_RUN_COMPLETE, [ProviderSyncRunStatus.COMPLETED_WITH_ITEM_ERRORS]: SYNC_RUN_COMPLETE_WITH_ITEM_ERRORS, [ProviderSyncRunStatus.FAILED]: SYNC_RUN_FAIL }[status];
  const { outcomeCode, errorMessage, stats, changedCount, errorCount, startedAt, completedAt } = input;
  if (!await repo.move(run.id, { move, outcomeCode, errorMessage, stats, changedCount, errorCount, startedAt, completedAt })) throw new Error(`Could not seed sync run ${run.id} as ${status}`);
  return { ...run, status };
}
