import { expect, jest } from '@jest/globals';
import type { BackgroundJobRepository } from '@poolmaster/shared/db';
import { BACKGROUND_JOB_FINAL_FAILURE, BackgroundJobFinalFailure, BackgroundJobStatus, backgroundJobTypesNeedingAdmin, type BackgroundJobType } from '@poolmaster/shared/domain';
import { BackgroundJobRetention } from '../../../packages/core-api/src/modules/background-jobs';
import { TEST_TUNING } from '../../support/system-config';

const NOW = new Date('2026-11-07T08:00:00.000Z');
const DAY_MS = 24 * 60 * 60_000;
const CUTOFF = new Date(NOW.getTime() - 30 * DAY_MS);

type Retained = Pick<BackgroundJobRepository, 'deleteBatchCompletedBefore' | 'deleteBatchFailedOfTypesBefore' | 'deletePageDoneFailedBefore'>;

function repository(): { [Method in keyof Retained]: jest.Mock<Retained[Method]> } {
  return {
    deleteBatchCompletedBefore: jest.fn<Retained['deleteBatchCompletedBefore']>(async (status) => (status === BackgroundJobStatus.SUCCEEDED ? 3 : 1)),
    deleteBatchFailedOfTypesBefore: jest.fn<Retained['deleteBatchFailedOfTypesBefore']>(async () => 2),
    deletePageDoneFailedBefore: jest.fn<Retained['deletePageDoneFailedBefore']>(async () => ({ deleted: 4, next: null })),
  };
}

describe('background job retention (#1440, #3309)', () => {
  it('deletes succeeded and closed jobs 30 days after they finished, failed jobs whose next run replaces them by age, and a failure that needs a root admin only once it is past the window and since done', async () => {
    const jobs = repository();

    await expect(new BackgroundJobRetention(jobs, TEST_TUNING.kept.operatorRowsDays, TEST_TUNING.size.deleteBatch).purge(NOW)).resolves.toBe(3 + 1 + 2 + 4);

    expect(jobs.deleteBatchCompletedBefore.mock.calls.map(([status, cutoff]) => [status, cutoff])).toEqual([[BackgroundJobStatus.SUCCEEDED, CUTOFF], [BackgroundJobStatus.CLOSED, CUTOFF]]);
    const replaced = (Object.keys(BACKGROUND_JOB_FINAL_FAILURE) as BackgroundJobType[]).filter((type) => BACKGROUND_JOB_FINAL_FAILURE[type] === BackgroundJobFinalFailure.NEXT_RUN_REPLACES);
    expect(jobs.deleteBatchFailedOfTypesBefore.mock.calls.map(([types, cutoff]) => [types, cutoff])).toEqual([[replaced, CUTOFF]]);
    expect(jobs.deletePageDoneFailedBefore.mock.calls.map(([types, cutoff, , after]) => [types, cutoff, after])).toEqual([[backgroundJobTypesNeedingAdmin(), CUTOFF, null]]);
  });

  it('gives every job type exactly one of the two final failures, so each failed job is deleted by exactly one rule', () => {
    const replaced = (Object.keys(BACKGROUND_JOB_FINAL_FAILURE) as BackgroundJobType[]).filter((type) => BACKGROUND_JOB_FINAL_FAILURE[type] === BackgroundJobFinalFailure.NEXT_RUN_REPLACES);

    expect([...replaced, ...backgroundJobTypesNeedingAdmin()].sort()).toEqual(Object.keys(BACKGROUND_JOB_FINAL_FAILURE).sort());
  });
});
