/**
 * #1171 — the lifecycle sweep's sweepstakes receipts step: each draw marked as owing its receipts
 * has them sent, and the marks of the draws sent are cleared in one write. A draw whose receipts
 * cannot be queued keeps its mark for the next sweep, until it has failed the most sweeps a draw
 * is given (#1361): then its mark is cleared with a warning.
 */
import type { DrawOwingReceipts, PendingDrawReceipts } from '@poolmaster/shared/db';
import { DrawReceipts } from '../../../packages/core-api/src/modules/selections/draw-receipts';
import { fakeLogger } from '../../support/fake-logger';
import { fakeContestRepo } from '../../support/repo-fakes';

/** The sweeps a draw is given: twelve five-minute sweeps, an hour. */
const DRAW_RECEIPTS_MAX_ATTEMPTS = 12;

function setup(contestIds: string[], failing: readonly string[] = [], owing: Partial<Record<string, Partial<DrawOwingReceipts>>> = {}) {
  const pending: DrawOwingReceipts[] = contestIds.map((contestId) => ({
    contestId,
    sportEventId: `event-of-${contestId}`,
    failedAttempts: 0,
    ...owing[contestId],
  }));
  const contests = fakeContestRepo({ findDrawReceiptsPending: jest.fn().mockResolvedValue(pending) });
  const sendDrawReceipts = jest.fn(async (draw: PendingDrawReceipts) => {
    if (failing.includes(draw.contestId)) throw new Error('database unavailable');
  });
  const logger = fakeLogger();
  return { step: new DrawReceipts({ contests, selections: { sendDrawReceipts }, logger }), contests, sendDrawReceipts, logger };
}

describe('DrawReceipts.queueDue', () => {
  it('sends every pending draw\'s receipts for the event it dealt, then clears the marks of all of them in one write', async () => {
    const { step, contests, sendDrawReceipts } = setup(['contest-1', 'contest-2']);

    await step.queueDue();

    expect(sendDrawReceipts.mock.calls).toEqual([
      [{ contestId: 'contest-1', sportEventId: 'event-of-contest-1' }],
      [{ contestId: 'contest-2', sportEventId: 'event-of-contest-2' }],
    ]);
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledTimes(1);
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-1', 'contest-2']);
  });

  it('keeps the mark of a draw whose receipts could not be queued, logging it, and still sends and clears the others', async () => {
    const { step, contests, sendDrawReceipts, logger } = setup(['contest-1', 'contest-2'], ['contest-1']);

    await step.queueDue();

    expect(sendDrawReceipts).toHaveBeenCalledTimes(2);
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-2']);
    expect(contests.recordDrawReceiptsFailed).toHaveBeenCalledWith(['contest-1']);
    expect(logger.error).toHaveBeenCalledWith(
      { action: 'email.drawReceipts.failed', data: { contestId: 'contest-1', sportEventId: 'event-of-contest-1', failedAttempts: 1, error: 'database unavailable' } },
      expect.any(String),
    );
  });

  it('sends nothing and writes nothing when no draw owes its receipts', async () => {
    const { step, contests, sendDrawReceipts } = setup([]);

    await step.queueDue();

    expect(sendDrawReceipts).not.toHaveBeenCalled();
    expect(contests.clearDrawReceiptsPending).not.toHaveBeenCalled();
    expect(contests.recordDrawReceiptsFailed).not.toHaveBeenCalled();
  });

  it('keeps retrying a failing draw that has not yet failed the most sweeps a draw is given, counting the failure', async () => {
    const { step, contests } = setup(['contest-1'], ['contest-1'], { 'contest-1': { failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS - 2 } });

    await step.queueDue();

    expect(contests.recordDrawReceiptsFailed).toHaveBeenCalledWith(['contest-1']);
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith([]);
  });

  it('stops retrying a draw on the sweep that fails it the most times a draw is given, clearing its mark with a warning', async () => {
    const { step, contests, logger } = setup(['contest-1'], ['contest-1'], { 'contest-1': { failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS - 1 } });

    await step.queueDue();

    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-1']);
    expect(contests.recordDrawReceiptsFailed).toHaveBeenCalledWith([]);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'email.drawReceipts.abandoned', data: { contestId: 'contest-1', sportEventId: 'event-of-contest-1', failedAttempts: DRAW_RECEIPTS_MAX_ATTEMPTS, error: 'database unavailable' } },
      expect.any(String),
    );
  });

  it('clears at once, with a warning and without trying, a draw whose dealt slot no longer has an event, since its receipts can never send', async () => {
    const { step, contests, sendDrawReceipts, logger } = setup(['contest-1'], [], { 'contest-1': { sportEventId: null } });

    await step.queueDue();

    expect(sendDrawReceipts).not.toHaveBeenCalled();
    expect(contests.clearDrawReceiptsPending).toHaveBeenCalledWith(['contest-1']);
    expect(logger.warn).toHaveBeenCalledWith(
      { action: 'email.drawReceipts.abandoned', data: { contestId: 'contest-1', sportEventId: null } },
      expect.any(String),
    );
  });
});
