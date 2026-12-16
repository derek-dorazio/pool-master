import type { BackgroundJob, BackgroundJobType } from '@poolmaster/shared/domain';
import type { BackgroundJobOptions, BackgroundJobQueue } from '../../packages/core-api/src/modules/background-jobs/background-job-queue';
import type { BackgroundJobPayload } from '../../packages/core-api/src/modules/background-jobs/background-job-payloads';
import { asTestLaidJob } from './in-memory-background-jobs';

type OneJobQueue = Pick<BackgroundJobQueue, 'request' | 'enqueueAll' | 'enqueueRequestReturning'>;

/**
 * Queues one job the way production queues jobs: the queue builds the checked request and
 * `enqueueAll` writes it and wakes the runner. A test that names no dedupe key queues a job of
 * its own each time. Stamped as a job the test laid, unless an entry point's scope is open. Answers whether it was written (false when a job waiting for its first try
 * holds its dedupe key).
 */
export async function enqueueOne<T extends BackgroundJobType>(queue: OneJobQueue, type: T, payload: BackgroundJobPayload<T>, options: Partial<BackgroundJobOptions> = {}): Promise<boolean> {
  return (await queue.enqueueAll([asTestLaidJob(() => queue.request(type, payload, { dedupeKey: null, ...options }))])) === 1;
}

/** {@link enqueueOne}, answering the job written or the waiting job holding its dedupe key. */
export async function enqueueOneReturning<T extends BackgroundJobType>(queue: OneJobQueue, type: T, payload: BackgroundJobPayload<T>, options: Partial<BackgroundJobOptions> = {}): Promise<BackgroundJob> {
  return queue.enqueueRequestReturning(asTestLaidJob(() => queue.request(type, payload, { dedupeKey: null, ...options })));
}
