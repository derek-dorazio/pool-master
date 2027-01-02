/**
 * Background job retention (#1439): a finished job is kept a while, then the nightly cleanup
 * deletes it. Activity lists every job (#1819), and an event spans about two weeks from release
 * to settlement, so every finished job, succeeded, failed or closed, is kept as long as the system
 * config's `kept.operatorRowsDays`. One exception (#3309, #4495): a job that failed, or finished with
 * item errors, whose failure needs a root admin
 * (`BackgroundJobTypeDefinition.finalFailure` NEEDS_ADMIN) is kept while it is open on Findings, however old:
 * it goes once it is past the window and a newer job of its subject has done its work, or once a
 * root admin closed it.
 */

import type { BackgroundJobPageCursor, BackgroundJobRepository, BackgroundJobTypeDefinitionReader } from '@poolmaster/shared/db';
import { BackgroundJobStatus, backgroundJobTypesNeedingAdmin, backgroundJobTypesReplacedByNextRun, DAY_MS } from '@poolmaster/shared/domain';
import { deleteInBatches, deleteInPages, type NightlyCleanupStep } from '../../core/nightly-cleanup';


/** The nightly step that deletes finished background jobs past their retention. */
export class BackgroundJobRetention implements NightlyCleanupStep {
  readonly name = 'backgroundJobs';

  constructor(
    private readonly jobs: Pick<BackgroundJobRepository, 'deleteBatchCompletedBefore' | 'deleteBatchFailedOfTypesBefore' | 'deletePageDoneFailedBefore'>,
    private readonly backgroundJobTypeDefinitions: Pick<BackgroundJobTypeDefinitionReader, 'allDefinitions'>,
    private readonly keptDays: number,
    private readonly batchSize: number,
  ) {}

  /**
   * Deletes the finished jobs past their kept days as of `now`, for the nightly
   * cleanup; answers how many. A failed job that needs a root admin stays while it is open on
   * Findings.
   */
  async purge(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - this.keptDays * DAY_MS);
    const succeeded = await deleteInBatches((limit) =>
      this.jobs.deleteBatchCompletedBefore(BackgroundJobStatus.SUCCEEDED, cutoff, limit), this.batchSize);
    const closed = await deleteInBatches((limit) =>
      this.jobs.deleteBatchCompletedBefore(BackgroundJobStatus.CLOSED, cutoff, limit), this.batchSize);
    // A job that failed, or finished with item errors (#4495), goes by what its type's failure means.
    const definitions = this.backgroundJobTypeDefinitions.allDefinitions();
    const replaced = backgroundJobTypesReplacedByNextRun(definitions);
    const failed = await deleteInBatches((limit) => this.jobs.deleteBatchFailedOfTypesBefore(replaced, cutoff, limit), this.batchSize);
    const needingAdmin = backgroundJobTypesNeedingAdmin(definitions);
    const done = await deleteInPages<BackgroundJobPageCursor>((limit, after) => this.jobs.deletePageDoneFailedBefore(needingAdmin, cutoff, limit, after), this.batchSize);
    return succeeded + closed + failed + done;
  }
}
