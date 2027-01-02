/**
 * Job items (#4552): an item's declared status moves, the steps of a job with items, how a job
 * ends from its own items, and the two waits of a slot's settle with their stated ends.
 */
import {
  BackgroundJobStep,
  ContestStatus,
  finalBoxScoreWaitEndsAt,
  goLiveWaitEndsAt,
  hasGoLiveWaitEnded,
  initialBackgroundJobStep,
  isContestStillToGoLive,
  ItemsEnd,
  JOB_ITEM_INITIAL_STATUS,
  JobErrorType,
  jobEndOfItems,
  JobItemsRun,
  jobRetryConsequence,
  JobRetryRuns,
  RETRY_FAILED_ITEM,
  JobItemStatus,
  type BackgroundJobStepMove,
  type JobItemCounts,
  type JobItemStatusMove,
} from '@poolmaster/shared/domain';

/** Both waits of a slot's settle end a day on. */
const DAY_MS = 24 * 60 * 60 * 1000;

const counts = (of: Partial<JobItemCounts>): JobItemCounts => ({ QUEUED: 0, RUNNING: 0, SUCCEEDED: 0, FAILED: 0, ...of });

/** The statuses a declared move into `To` may start from. */
type ItemFroms<To extends JobItemStatus> = JobItemStatusMove<To>['from'][number];
type StepFroms<To extends typeof BackgroundJobStep.ITEMS | typeof BackgroundJobStep.CLOSE> = BackgroundJobStepMove<To>['from'][number];
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Holds<Actual extends true> = Actual;

describe('a job item\'s status moves', () => {
  it('lists an item QUEUED, claims it into RUNNING from QUEUED or from RUNNING with a lapsed lease, and ends a try SUCCEEDED, FAILED or QUEUED again from RUNNING, and lets a root admin queue a FAILED one again', () => {
    expect(JOB_ITEM_INITIAL_STATUS).toBe(JobItemStatus.QUEUED);
    // The moves are a type the adapter's writes are held to: each line fails to compile if a move is added or lost.
    const claim: Holds<Same<ItemFroms<typeof JobItemStatus.RUNNING>, typeof JobItemStatus.QUEUED | typeof JobItemStatus.RUNNING>> = true;
    const again: Holds<Same<ItemFroms<typeof JobItemStatus.QUEUED>, typeof JobItemStatus.RUNNING | typeof JobItemStatus.FAILED>> = true;
    const done: Holds<Same<ItemFroms<typeof JobItemStatus.SUCCEEDED>, typeof JobItemStatus.RUNNING>> = true;
    const failed: Holds<Same<ItemFroms<typeof JobItemStatus.FAILED>, typeof JobItemStatus.RUNNING>> = true;
    expect([claim, again, done, failed]).toEqual([true, true, true, true]);
  });

  it('declares no move out of SUCCEEDED, so a done item is never run again, and a root admin\'s retry starts from FAILED alone (#4495)', () => {
    const everyFrom: Holds<Same<JobItemStatusMove['from'][number], typeof JobItemStatus.QUEUED | typeof JobItemStatus.RUNNING | typeof JobItemStatus.FAILED>> = true;
    expect(everyFrom).toBe(true);
    expect(RETRY_FAILED_ITEM).toEqual({ from: [JobItemStatus.FAILED], to: JobItemStatus.QUEUED });
  });
});

describe('the steps of a job with items', () => {
  it('moves from LIST to ITEMS, or straight to CLOSE when nothing was listed, from ITEMS to CLOSE, back from CLOSE to ITEMS for a retry of failed items (#4495), and never back to LIST, so a job\'s set of items is listed once', () => {
    const toItems: Holds<Same<StepFroms<typeof BackgroundJobStep.ITEMS>, typeof BackgroundJobStep.LIST | typeof BackgroundJobStep.CLOSE>> = true;
    const toClose: Holds<Same<StepFroms<typeof BackgroundJobStep.CLOSE>, typeof BackgroundJobStep.LIST | typeof BackgroundJobStep.ITEMS>> = true;
    // @ts-expect-error no move goes back to LIST: the type takes only ITEMS and CLOSE.
    type BackToList = BackgroundJobStepMove<typeof BackgroundJobStep.LIST>;
    const none: BackToList | null = null;
    expect([toItems, toClose, none]).toEqual([true, true, null]);
  });

  it('queues a job whose items are claimed at LIST, and a job of any other type with no step', () => {
    expect(initialBackgroundJobStep({ itemsRun: JobItemsRun.TOGETHER })).toBe(BackgroundJobStep.LIST);
    expect(initialBackgroundJobStep({ itemsRun: null })).toBeNull();
  });
});

describe('jobEndOfItems', () => {
  const failed = { name: 'Office pool', errorType: JobErrorType.BAD_DATA, lastError: 'No standings to freeze' };

  it('ends a job Completed when every item was done, and when it had no items at all', () => {
    expect(jobEndOfItems(counts({ SUCCEEDED: 200 }), [], null)).toEqual({ end: ItemsEnd.COMPLETED });
    expect(jobEndOfItems(counts({}), [], null)).toEqual({ end: ItemsEnd.COMPLETED });
  });

  it('ends a job Completed with item errors when 199 items were done and one failed, counting the one', () => {
    expect(jobEndOfItems(counts({ SUCCEEDED: 199, FAILED: 1 }), [JobErrorType.BAD_DATA], failed))
      .toEqual({ end: ItemsEnd.COMPLETED_WITH_ITEM_ERRORS, itemErrorCount: 1 });
  });

  it('ends a job Failed when not one item was done, naming the first failed item and its error', () => {
    expect(jobEndOfItems(counts({ FAILED: 3 }), [JobErrorType.BAD_DATA, JobErrorType.TIMEOUT], failed)).toEqual({
      end: ItemsEnd.FAILED,
      itemErrorCount: 3,
      error: 'Not one item was done: 3 failed, the first Office pool: No standings to freeze',
      errorType: JobErrorType.NO_ITEM_DONE,
    });
  });

  it('calls a job whose every item timed out a timeout, since its source never answered', () => {
    expect(jobEndOfItems(counts({ FAILED: 2 }), [JobErrorType.TIMEOUT], { ...failed, errorType: JobErrorType.TIMEOUT }))
      .toMatchObject({ end: ItemsEnd.FAILED, errorType: JobErrorType.TIMEOUT });
  });
});

describe('jobRetryConsequence (#4495)', () => {
  it('says how many failed items run again and how many done ones do not, and that the whole job runs when no item failed', () => {
    expect(jobRetryConsequence(2, counts({ SUCCEEDED: 198, FAILED: 2 }))).toEqual({ runs: JobRetryRuns.FAILED_ITEMS, itemsToRun: 2, itemsDone: 198 });
    expect(jobRetryConsequence(0, counts({ SUCCEEDED: 3 }))).toEqual({ runs: JobRetryRuns.WHOLE_JOB });
    expect(jobRetryConsequence(0, null)).toEqual({ runs: JobRetryRuns.WHOLE_JOB });
  });
});

describe('the waits of a slot\'s settle', () => {
  const finishedAt = new Date('2026-05-31T22:00:00.000Z');
  const after = (ms: number) => new Date(finishedAt.getTime() + ms);

  it('waits for a contest to go live only while it is OPEN: a live one settles, and a draft or completed one is never taken live', () => {
    expect(Object.values(ContestStatus).filter(isContestStillToGoLive)).toEqual([ContestStatus.OPEN]);
  });

  it('ends the go-live wait a day after the slot finished, and not a millisecond before', () => {
    expect(hasGoLiveWaitEnded(finishedAt, after(DAY_MS - 1))).toBe(false);
    expect(hasGoLiveWaitEnded(finishedAt, after(DAY_MS))).toBe(true);
  });

  it('ends the final box score wait a day after it began, and the go-live wait a day after the slot finished, each as a moment an item\'s wait states', () => {
    expect(finalBoxScoreWaitEndsAt(finishedAt)).toEqual(after(DAY_MS));
    expect(goLiveWaitEndsAt(finishedAt)).toEqual(after(DAY_MS));
  });
});
