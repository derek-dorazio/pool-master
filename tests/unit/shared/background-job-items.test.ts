import { expect } from '@jest/globals';
import {
  endOfItems,
  errorTypeOfNoItemDone,
  ItemsEnd,
  JobErrorType,
  keptItemErrors,
  type BackgroundJobItemError,
} from '@poolmaster/shared/domain';

/** The caps the codec states: the first 50 failed items are kept, and 500 characters of each one's text. */
const ITEM_ERRORS_KEPT = 50;
const ITEM_ERROR_TEXT_KEPT = 500;

const item = (name: string, overrides: Partial<BackgroundJobItemError> = {}): BackgroundJobItemError => ({ name, errorType: JobErrorType.OTHER, error: `${name} failed`, ...overrides });

describe('how a run of items ends: the one rule', () => {
  it('ends Completed when no item failed, a run with no items at all included', () => {
    expect(endOfItems({ done: 3, failed: 0 })).toBe(ItemsEnd.COMPLETED);
    expect(endOfItems({ done: 0, failed: 0 })).toBe(ItemsEnd.COMPLETED);
  });

  it('ends Completed with item errors when at least one item was done and at least one failed', () => {
    expect(endOfItems({ done: 1, failed: 1 })).toBe(ItemsEnd.COMPLETED_WITH_ITEM_ERRORS);
    expect(endOfItems({ done: 199, failed: 1 })).toBe(ItemsEnd.COMPLETED_WITH_ITEM_ERRORS);
    expect(endOfItems({ done: 1, failed: 199 })).toBe(ItemsEnd.COMPLETED_WITH_ITEM_ERRORS);
  });

  it('ends Failed when items failed and not one was done', () => {
    expect(endOfItems({ done: 0, failed: 1 })).toBe(ItemsEnd.FAILED);
    expect(endOfItems({ done: 0, failed: 40 })).toBe(ItemsEnd.FAILED);
  });
});

describe('the error kind of a run not one item of which was done', () => {
  it('is NO_ITEM_DONE when the items failed of kinds that say the source answered', () => {
    expect(errorTypeOfNoItemDone([item('a'), item('b', { errorType: JobErrorType.BAD_DATA })])).toBe(JobErrorType.NO_ITEM_DONE);
    expect(errorTypeOfNoItemDone([item('a', { errorType: JobErrorType.BAD_DATA })])).toBe(JobErrorType.NO_ITEM_DONE);
  });

  it.each([JobErrorType.RATE_LIMITED, JobErrorType.TIMEOUT, JobErrorType.PROVIDER_ERROR])('is %s when every item failed of that kind: the source did not answer', (errorType) => {
    expect(errorTypeOfNoItemDone([item('a', { errorType }), item('b', { errorType })])).toBe(errorType);
  });

  it('is NO_ITEM_DONE when only some items failed because the source did not answer', () => {
    expect(errorTypeOfNoItemDone([item('a', { errorType: JobErrorType.PROVIDER_ERROR }), item('b')])).toBe(JobErrorType.NO_ITEM_DONE);
    expect(errorTypeOfNoItemDone([item('a', { errorType: JobErrorType.PROVIDER_ERROR }), item('b', { errorType: JobErrorType.TIMEOUT })])).toBe(JobErrorType.NO_ITEM_DONE);
  });

  it('is NO_ITEM_DONE for no failed items at all', () => {
    expect(errorTypeOfNoItemDone([])).toBe(JobErrorType.NO_ITEM_DONE);
  });
});

describe('the failed items as a job\'s result or a run\'s details keeps them', () => {
  it('keeps the count and each item under one key, its subject id only where it has one', () => {
    const failed = [item('season', { subjectId: 'season-1', errorType: JobErrorType.PROVIDER_ERROR }), item('rating-week')];

    const kept = keptItemErrors(failed);

    expect(kept).toEqual({ itemErrors: { count: 2, items: [
      { name: 'season', subjectId: 'season-1', errorType: JobErrorType.PROVIDER_ERROR, error: 'season failed' },
      { name: 'rating-week', errorType: JobErrorType.OTHER, error: 'rating-week failed' },
    ] } });
  });

  it('keeps the first items up to the cap and the count of them all, so one bad feed cannot write a huge row', () => {
    const failed = Array.from({ length: ITEM_ERRORS_KEPT + 7 }, (_, index) => item(`item-${index}`));

    const { itemErrors } = keptItemErrors(failed);

    expect(itemErrors.count).toBe(ITEM_ERRORS_KEPT + 7);
    expect(itemErrors.items).toHaveLength(ITEM_ERRORS_KEPT);
    expect(itemErrors.items[0].name).toBe('item-0');
    expect(itemErrors.items[ITEM_ERRORS_KEPT - 1].name).toBe(`item-${ITEM_ERRORS_KEPT - 1}`);
  });

  it('cuts each item\'s error text to the kept length', () => {
    const { itemErrors } = keptItemErrors([item('a', { error: 'x'.repeat(ITEM_ERROR_TEXT_KEPT + 1) }), item('b', { error: 'y'.repeat(ITEM_ERROR_TEXT_KEPT) })]);

    expect(itemErrors.items.map((kept) => kept.error.length)).toEqual([ITEM_ERROR_TEXT_KEPT, ITEM_ERROR_TEXT_KEPT]);
  });
});
