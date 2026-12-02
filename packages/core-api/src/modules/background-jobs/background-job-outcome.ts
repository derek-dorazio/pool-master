import type { BackgroundJobOutcome } from '@poolmaster/shared/domain';

/**
 * What a handler answers for a try that did nothing worth a row in Activity (#1865): the job is
 * deleted instead of kept as SUCCEEDED.
 */
export const DISCARD_BACKGROUND_JOB: unique symbol = Symbol('discard background job');

/**
 * What a handler answers when what it waits on is not done yet (18.B): the job is queued again
 * for `at`, as it was, and the try does not count toward its attempts. Not done yet is no error:
 * the job keeps no error and logs at INFO. Wake, check, sleep, wake again: a handler that waits
 * this way owns its own give-up (the runner never gives up on a waiting job): it carries its
 * deadline in its payload and stops past it, so it never waits forever.
 */
export class RunAgainLater {
  constructor(
    /** When the job runs again. */
    readonly at: Date,
    /** What it is still waiting on, for the log. */
    readonly reason: string,
  ) {}
}

/** What a handler's promise resolves to: what it did, to keep on the job; that the job leaves no row; or that it runs again later. */
export type BackgroundJobAnswer = BackgroundJobOutcome | typeof DISCARD_BACKGROUND_JOB | RunAgainLater;
