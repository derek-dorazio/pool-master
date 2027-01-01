/**
 * Background job retention (#1439): a finished job is kept a while, then the nightly cleanup
 * deletes it. Activity lists every job (#1819), and an event spans about two weeks from release
 * to settlement, so every finished job, succeeded, failed or closed, is kept as long as the system
 * config's `kept.operatorRowsDays`. One exception (#3309): a failed job whose failure needs a root admin
 * (`BackgroundJobTypeDefinition.finalFailure` NEEDS_ADMIN) is kept while it is open on Findings, however old:
 * it goes once it is past the window and a newer job of its subject has done its work, or once a
 * root admin closed it.
 */

import type { BackgroundJobPageCursor, BackgroundJobRepository, BackgroundJobTypeDefinitionReader } from '@poolmaster/shared/db';
import { BackgroundJobStatus, backgroundJobTypesNeedingAdmin, backgroundJobTypesReplacedByNextRun } from '@poolmaster/shared/domain';
import { deleteInBatches, deleteInPages, type NightlyCleanupStep } from '../../core/nightly-cleanup';

const DAY_MS = 24 * 60 * 60_000;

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
    // A job that completed with item errors goes by age as a succeeded one does (#4476): nothing
    // runs it again by itself, and its items' place on Findings is not built yet (#4495).
    const withItemErrors = await deleteInBatches((limit) =>
      this.jobs.deleteBatchCompletedBefore(BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS, cutoff, limit), this.batchSize);
    const closed = await deleteInBatches((limit) =>
      this.jobs.deleteBatchCompletedBefore(BackgroundJobStatus.CLOSED, cutoff, limit), this.batchSize);
    const definitions = this.backgroundJobTypeDefinitions.allDefinitions();
    const replaced = backgroundJobTypesReplacedByNextRun(definitions);
    const failed = await deleteInBatches((limit) => this.jobs.deleteBatchFailedOfTypesBefore(replaced, cutoff, limit), this.batchSize);
    const needingAdmin = backgroundJobTypesNeedingAdmin(definitions);
    const done = await deleteInPages<BackgroundJobPageCursor>((limit, after) => this.jobs.deletePageDoneFailedBefore(needingAdmin, cutoff, limit, after), this.batchSize);
    return succeeded + withItemErrors + closed + failed + done;
  }
}
