/**
 * #1171, #2853 — the Sweepstakes receipts sweep and its job: the sweep queues one
 * SWEEPSTAKES_DRAW_RECEIPTS job per draw marked as owing its receipts, and each job sends that one
 * draw's receipts and clears its mark. A draw whose receipts cannot be queued keeps its mark for
 * the next sweep, until it has failed the most tries a draw is given (#1361): then its mark is
 * cleared with a warning.
 */
import { BackgroundJobType, JobErrorType } from '@poolmaster/shared/domain';
import type { DrawOwingReceipts, PendingDrawReceipts } from '@poolmaster/shared/db';
import { BackgroundJobQueue } from '../../../packages/core-api/src/modules/background-jobs';
import { DISCARD_BACKGROUND_JOB } from '../../../packages/core-api/src/modules/background-jobs/background-job-outcome';
import { PermanentBackgroundJobError } from '../../../packages/core-api/src/modules/background-jobs/background-job-runner';
import { DrawReceipts } from '../../../packages/core-api/src/modules/selections/draw-receipts';
import { fakeLogger } from '../../support/fake-logger';
import { inMemoryBackgroundJobs, testCurrentJobStart } from '../../support/in-memory-background-jobs';
import { fakeContestRepo } from '../../support/repo-fakes';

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
  const step = new DrawReceipts({ contests, selections: { sendDrawReceipts }, jobs: new BackgroundJobQueue({ jobs: jobRows, currentStart: testCurrentJobStart }), logger });
  const queued = () => jobRows.rows.filter((row) => row.type === BackgroundJobType.SWEEPSTAKES_DRAW_RECEIPTS).map((row) => row.payload);
  return { step, contests, sendDrawReceipts, logger, queued };
}

describe('DrawReceipts.queueDue', () => {
  it('queues one receipts job per draw still owing them and sends none itself, queueing no more while they wait', async () => {
    const { step, sendDrawReceipts, queued } = setup(['contest-1', 'contest-2']);

    await step.queueDue();
    await step.queueDue();

    expect(queued()).toEqual([{ contestId: 'contest-1' }, { contestId: 'contest-2' }]);
    expect(sendDrawReceipts).not.toHaveBeenCalled();
  });

  it('queues nothing when no draw owes its receipts', async () => {
    const { step, queued } = setup([]);

    await step.queueDue();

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

  it('keeps the mark of a draw whose receipts could not be queued, counting and logging the failure, and fails its job with no runner retry', async () => {
    const { step, contests, logger } = setup(['contest-1'], ['contest-1'], { 'contest-1': { failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS - 2 } });

    await expect(step.sendForContest('contest-1')).rejects.toBeInstanceOf(PermanentBackgroundJobError);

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
