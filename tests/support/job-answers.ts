/**
 * A job handler's answer, ended as the runner ends it (#3152): the jobs a `QueuesJobs` answer
 * carries are handed to `enqueueAll`, and its end is told how many were written. A unit test of a
 * handler reads what its run queued and how it ended without a runner.
 */
import type { BackgroundJobRequest } from '@poolmaster/shared/domain';
import { QueuesJobs, type AnyBackgroundJobOutcome, type BackgroundJobAnswer, type BackgroundJobEnd } from '../../packages/core-api/src/modules/background-jobs/background-job-outcome';

export async function endOfAnswer<Outcome extends AnyBackgroundJobOutcome>(
  answer: BackgroundJobAnswer<Outcome>,
  enqueueAll: (requests: readonly BackgroundJobRequest[]) => Promise<number> = (requests) => Promise.resolve(requests.length),
): Promise<BackgroundJobEnd<Outcome>> {
  if (!(answer instanceof QueuesJobs)) return answer;
  return answer.end(answer.jobs.length === 0 ? 0 : await enqueueAll(answer.jobs));
}

/** The jobs an answer asks the runner to queue; none for an answer that queues nothing. */
export function jobsOfAnswer(answer: BackgroundJobAnswer<AnyBackgroundJobOutcome>): readonly BackgroundJobRequest[] {
  return answer instanceof QueuesJobs ? answer.jobs : [];
}
