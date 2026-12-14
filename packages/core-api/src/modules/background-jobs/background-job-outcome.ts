import type { BackgroundJobOutcome, BackgroundJobRequest } from '@poolmaster/shared/domain';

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

/** How a try ends: what it did, to keep on the job; that the job leaves no row; or that it runs again later. */
export type BackgroundJobEnd = BackgroundJobOutcome | typeof DISCARD_BACKGROUND_JOB | RunAgainLater;

/**
 * What a handler answers when its run queues jobs (#3152): its own next run, or one job per
 * contest, cup or league of its subject. The handler builds the requests and never calls the
 * queue; the runner writes them with the job's outcome in one unit of work, so a try that fails
 * or loses its claim queues none. A request for the handler's own type is its next run: it names
 * its own payload, time and dedupe key, as any request does.
 *
 * `end` is given how many were written, since a dedupe key a waiting job holds writes none: a
 * handler that leaves no row when it queued nothing says so there.
 */
export class QueuesJobs {
  constructor(
    readonly jobs: readonly BackgroundJobRequest[],
    readonly end: (queued: number) => BackgroundJobEnd,
  ) {}
}

/** What a handler's promise resolves to: how its try ends, alone or with the jobs it queues. */
export type BackgroundJobAnswer = BackgroundJobEnd | QueuesJobs;
