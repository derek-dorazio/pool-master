import type { SystemTuning } from '../core/config';
import type { ProviderCallTuning } from '../modules/ingestion/core/provider-call-policy';
import type { FinalBoxScoreWaitTuning } from '../modules/ingestion/stats/final-box-score-wait';

/** A provider client's part of the system config: a feed call is best effort, since its job or the next sync makes it again. */
export function providerCallTuning({ retry, timeout, jobs, feed }: SystemTuning): ProviderCallTuning {
  return {
    maxTasks: jobs.maxTasks,
    retryWaitsMs: retry.failFastMs,
    timeoutMs: timeout.outboundCallMs,
    rateLimitMaxWaitMs: feed.rateLimitMaxWaitMs,
    breakerRefusals: feed.breakerRefusals,
    breakerOpenMs: feed.breakerOpenMs,
  };
}

/** How soon work waiting on a final box score looks again. */
export function finalBoxScoreWaitTuning({ feed }: SystemTuning): FinalBoxScoreWaitTuning {
  return { checkMs: feed.boxScoreWaitMs, overdueCheckMs: feed.boxScoreOverdueMs };
}
