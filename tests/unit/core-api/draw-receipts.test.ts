/**
 * #867, #2853, #4468 — a Sweepstakes draw's receipts job: the draw queues it, and the job queue alone
 * tries it again.
 */
import { JobStartedAs, BackgroundJobFinalFailure, BackgroundJobStatus, BackgroundJobType } from '@poolmaster/shared/domain';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { sweepstakesDrawReceiptsJobHandler } from '../../../packages/core-api/src/modules/selections/draw-receipts-job-handler';
import type { SelectionService } from '../../../packages/core-api/src/modules/selections/service';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts, viaCommissioner } from '../../support/in-memory-background-jobs';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING, TEST_TUNING } from '../../support/system-config';

const START = new Date('2027-01-01T12:00:00.000Z').getTime();
const DRAWN = { contestId: 'contest-1', sportEventId: 'event-1' };

/** The draw's job queued, and its runner on a clock the test moves. */
async function setup(sendDrawReceipts: SelectionService['sendDrawReceipts']) {
  let now = START;
  const clock = () => new Date(now);
  const jobs = inMemoryBackgroundJobs(clock);
  const queue = new BackgroundJobQueue({ startedAs: JobStartedAs.FOLLOW_UP, now: clock, jobs, currentStart: testCurrentJobStart });
  await viaCommissioner()(() => jobs.enqueueAll([queue.request(BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS, DRAWN, { dedupeKey: 'receipts:contest-1' })]));
  const runner = new BackgroundJobRunner({
    backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: clock, unitOfWork: passThroughUnitOfWork, jobs, logger: fakeLogger(),
    handlers: jobHandlers({ SWEEPSTAKES_DRAW_RECEIPTS: sweepstakesDrawReceiptsJobHandler({ sendDrawReceipts }) }),
  });
  return { jobs, runAfter: async (ms: number) => { now += ms; await runner.drain(); } };
}

describe('sweepstakesDrawReceiptsJobHandler', () => {
  it('sends the receipts of the contest and event the draw queued it for, and its job succeeds', async () => {
    const send = jest.fn<Promise<'sent'>, [typeof DRAWN]>(async () => 'sent');
    const { jobs, runAfter } = await setup(send);

    await runAfter(0);

    expect(send.mock.calls).toEqual([[DRAWN]]);
    expect(jobs.rows).toMatchObject([{ status: BackgroundJobStatus.SUCCEEDED, changedCount: 1 }]);
  });

  it('runs a failed send again after each of the queue\'s own waits, then fails it for a root admin to retry, with no other counter or sweep', async () => {
    const send = jest.fn<Promise<'sent'>, [typeof DRAWN]>(() => Promise.reject(new Error('database unavailable')));
    const { jobs, runAfter } = await setup(send);
    const waits = TEST_TUNING.rerun.queuedWorkMs;

    await runAfter(0);
    for (const wait of waits) await runAfter(wait);
    await runAfter(24 * 60 * 60_000);

    expect(send).toHaveBeenCalledTimes(waits.length + 1);
    expect(jobs.rows).toMatchObject([{ status: BackgroundJobStatus.FAILED, lastError: 'database unavailable' }]);
    expect(backgroundJobTypeDefinitions.definitionOf(BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS).finalFailure).toBe(BackgroundJobFinalFailure.NEEDS_ADMIN);
  });

  it.each(['contestGone', 'eventGone'] as const)('leaves no job row, so no Retry that cannot work, for a draw with nothing left to send: %s', async (outcome) => {
    const { jobs, runAfter } = await setup(() => Promise.resolve(outcome));

    await runAfter(0);

    expect(jobs.rows).toEqual([]);
  });
});
