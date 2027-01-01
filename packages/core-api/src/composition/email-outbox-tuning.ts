import type { SystemTuning } from '../core/config';
import type { EmailOutboxTuning } from '../modules/email';

/** The outbox's part of the system config: a failed send is tried again as `rerun` says, and found on the `queue` check. */
export function emailOutboxTuning({ rerun, checkEvery, timeout, email, kept, size }: SystemTuning): EmailOutboxTuning {
  return {
    sender: {
      tickMs: checkEvery.queueMs,
      retryDelaysMs: rerun.queuedWorkMs,
      claimMs: timeout.leaseMs,
      sendLimitMs: timeout.mailSendMs,
      throttledWaitMs: email.throttledWaitMs,
      contentSweepEveryMs: checkEvery.housekeepingMs,
      contentKeptDays: kept.emailContentDays,
      contentSweepWindowDays: email.contentSweepWindowDays,
    },
    test: { polls: email.testPolls, pollMs: email.testPollMs },
    retention: { keptDays: kept.operatorRowsDays, deleteBatchSize: size.deleteBatch },
  };
}
