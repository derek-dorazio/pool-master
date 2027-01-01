/**
 * #1171, #2853 — the Sweepstakes receipts sweep and its job: the sweep queues one
 * SWEEPSTAKES_DRAW_RECEIPTS job per draw marked as owing its receipts, and each job sends that one
 * draw's receipts and clears its mark. A draw whose receipts cannot be queued keeps its mark for
 * the next sweep, until it has failed the most tries a draw is given (#1361): then its mark is
 * cleared with a warning.
 */
import { BackgroundJobStatus, BackgroundJobType, JobErrorType } from '@poolmaster/shared/domain';
import type { DrawOwingReceipts, PendingDrawReceipts } from '@poolmaster/shared/db';
import { BackgroundJobQueue, BackgroundJobRunner } from '../../../packages/core-api/src/modules/background-jobs';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { DrawReceipts } from '../../../packages/core-api/src/modules/selections/draw-receipts';
import { DrawReceiptsSweep } from '../../../packages/core-api/src/modules/selections/draw-receipts-sweep';
import { sweepstakesDrawReceiptsJobHandler } from '../../../packages/core-api/src/modules/selections/draw-receipts-job-handler';
import { SweepstakesDrawReceiptsJobPayloadSchema } from '../../../packages/core-api/src/modules/selections/draw-receipts-job';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryBackgroundJobs, jobHandlers, testCurrentJobStart, testJobStarts, calledVia, viaSweep } from '../../support/in-memory-background-jobs';
import { fakeContestRepo } from '../../support/repo-fakes';
import { passThroughUnitOfWork } from '../../support/unit-of-work';
import { backgroundJobTypeDefinitions } from '../../support/background-job-type-definitions';
import { TEST_JOB_RUNNER_TUNING } from '../../support/system-config';

/** The tries a draw is given: twelve five-minute sweeps, an hour. */
const DRAW_RECEIPTS_MAX_ATTEMPTS = 12;

function setup(contestIds: string[], failing: readonly string[] = [], owing: Partial<Record<string, Partial<DrawOwingReceipts>>> = {}) {
  const pending = new Map<string, DrawOwingReceipts>(contestIds.map((contestId) => [contestId, {
    contestId,
    sportEventId: `event-of-${contestId}`,
    failedAttempts: 0,
    ...owing[contestId],
  }]));
  const contests = fakeContestRepo({
    findDrawReceiptsPendingIds: jest.fn(async () => [...pending.keys()]),
    findDrawReceiptsPendingOf: jest.fn(async (contestId: string) => pending.get(contestId) ?? null),
  });
  const sendDrawReceipts = jest.fn(async (draw: PendingDrawReceipts) => {
    if (failing.includes(draw.contestId)) throw new Error('database unavailable');
  });
  const logger = fakeLogger();
  const jobRows = inMemoryBackgroundJobs();
  const step = new DrawReceipts({ contests, selections: { sendDrawReceipts }, logger });
  // The sweep is built apart, from its due read and the job starter only (#3415).
  const sweepPart = calledVia(new DrawReceiptsSweep({ contests, jobs: new BackgroundJobQueue({ now: () => new Date(), jobs: jobRows, currentStart: testCurrentJobStart }), logger }), viaSweep);
  const queued = () => jobRows.rows.filter((row) => row.type === BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS).map((row) => row.payload);
  /** One sweep as the app runs it: the sweep queues each draw's job, and the runner runs them all. */
  const sweep = async (): Promise<void> => {
    await sweepPart.queueDue();
    await new BackgroundJobRunner({ backgroundJobTypeDefinitions, tuning: TEST_JOB_RUNNER_TUNING, starts: testJobStarts, now: () => new Date(), unitOfWork: passThroughUnitOfWork, jobs: jobRows, handlers: jobHandlers({ SWEEPSTAKES_DRAW_RECEIPTS: sweepstakesDrawReceiptsJobHandler(step) }), logger: fakeLogger() }).drain();
  };
  const jobsOf = (contestId: string) => jobRows.rows
    .filter((row) => row.type === BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS && SweepstakesDrawReceiptsJobPayloadSchema.parse(row.payload).contestId === contestId)
    .map(({ status, attempts }) => ({ status, attempts }));
  return { step, sweepPart, contests, sendDrawReceipts, logger, queued, sweep, jobsOf };
}

describe('DrawReceiptsSweep.queueDue', () => {
  it('queues one receipts job per draw still owing them and sends none itself, queueing no more while they wait', async () => {
    const { sweepPart, sendDrawReceipts, queued } = setup(['contest-1', 'contest-2']);

    await sweepPart.queueDue();
    await sweepPart.queueDue();

    expect(queued()).toEqual([{ contestId: 'contest-1' }, { contestId: 'contest-2' }]);
    expect(sendDrawReceipts).not.toHaveBeenCalled();
  });

  it('queues nothing when no draw owes its receipts', async () => {
    const { sweepPart, queued } = setup([]);

    await sweepPart.queueDue();

    expect(queued()).toEqual([]);
  });
});

describe('DrawReceipts.sendForContest, the SWEEPSTAKES_DRAW_RECEIPTS job', () => {
  it('sends the draw\'s receipts for the event it dealt, then clears its mark', async () => {
    const { step, contests, sendDrawReceipts } = setup(['contest-1']);

    await expect(step.sendForContest('contest-1')).resolves.toEqual({ changedCount: 1, result: { outcome: 'sent' } });

    expect(sendDrawReceipts.mock.calls).toEqual([[{ contestId: 'contest-1', sportEventId: 'event-of-contest-1' }]]);
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-1']);
  });

  it('leaves no row, sending nothing, for a draw that no longer owes its receipts', async () => {
    const { step, contests, sendDrawReceipts } = setup([]);

    await expect(step.sendForContest('contest-1')).resolves.toBe(DISCARD_BACKGROUND_JOB);

    expect(sendDrawReceipts).not.toHaveBeenCalled();
    expect(contests.clearDrawReceiptsPending).not.toHaveBeenCalled();
  });

  it('keeps the mark of a draw whose receipts could not be queued, counting and logging the failure, and throws it', async () => {
    const { step, contests, logger } = setup(['contest-1'], ['contest-1'], { 'contest-1': { failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS - 2 } });

    await expect(step.sendForContest('contest-1')).rejects.toThrow('database unavailable');

    expect(contests.recordDrawReceiptsFailed).toHaveBeenCalledWith(['contest-1']);
    expect(contests.clearDrawReceiptsPending).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      { action: 'email.drawReceipts.failed', data: { contestId: 'contest-1', sportEventId: 'event-of-contest-1', failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS - 1, error: 'database unavailable' } },
      expect.any(String),
    );
  });

  it('stops retrying a draw on the try that fails it the most times a draw is given, clearing its mark with a warning and holding its row back', async () => {
    const { step, contests, logger } = setup(['contest-1'], ['contest-1'], { 'contest-1': { failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS - 1 } });

    await expect(step.sendForContest('contest-1')).resolves.toEqual({ changedCount: 0, heldBack: JobErrorType.CHECK_FAILED, result: { outcome: 'abandoned', failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS } });

    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-1']);
    expect(contests.recordDrawReceiptsFailed).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'email.drawReceipts.abandoned', data: { contestId: 'contest-1', sportEventId: 'event-of-contest-1', failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS, error: 'database unavailable' } },
      expect.any(String),
    );
  });

  it('clears at once, with a warning and without trying, a draw whose dealt slot no longer has an event, since its receipts can never send', async () => {
    const { step, contests, sendDrawReceipts, logger } = setup(['contest-1'], [], { 'contest-1': { sportEventId: null } });

    await expect(step.sendForContest('contest-1')).resolves.toEqual({ changedCount: 0, heldBack: JobErrorType.CHECK_FAILED, result: { outcome: 'abandoned' } });

    expect(sendDrawReceipts).not.toHaveBeenCalled();
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-1']);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'email.drawReceipts.abandoned', data: { contestId: 'contest-1', sportEventId: null } },
      expect.any(String),
    );
  });
});

describe('sweepstakesDrawReceiptsJobHandler, the SWEEPSTAKES_DRAW_RECEIPTS job as the runner runs it', () => {
  it('fails the job of a draw whose receipts could not be queued for good, with no runner retry, while the other draw sends', async () => {
    const { sweep, contests, jobsOf } = setup(['contest-1', 'contest-2'], ['contest-1']);

    await sweep();

    expect(jobsOf('contest-1')).toEqual([{ status: BackgroundJobStatus.FAILED, attempts: 1 }]);
    expect(jobsOf('contest-2')).toEqual([{ status: BackgroundJobStatus.SUCCEEDED, attempts: 1 }]);
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-2']);
  });

  it('fails the job of a draw whose mark could not be read for good, with no runner retry, sending nothing', async () => {
    const { step, sweep, contests, sendDrawReceipts, jobsOf } = setup(['contest-1']);
    jest.mocked(contests.findDrawReceiptsPendingOf).mockRejectedValue(new Error('database unavailable'));

    await sweep();

    expect(jobsOf('contest-1')).toEqual([{ status: BackgroundJobStatus.FAILED, attempts: 1 }]);
    expect(sendDrawReceipts).not.toHaveBeenCalled();
    await expect(sweepstakesDrawReceiptsJobHandler(step)({ contestId: 'contest-1' })).rejects.toBeInstanceOf(PermanentBackgroundJobError);
  });
});
