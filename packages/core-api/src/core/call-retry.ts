/**
 * How one synchronous call to another system is tried again (#4468): at once, on one of the system
 * config's two retry profiles, and over in seconds (`rules/architecture-rules.md` §5 *System tuning
 * and credentials*). Work that is run again minutes later is the queue's (`rerun`), never this.
 */
import { IterableBackoff, handleWhen, retry, type RetryPolicy } from 'cockatiel';

/** One call's settings, out of the system config. */
export interface OutboundCallTuning {
  /** The wait before each retry (`retry.failFastMs` or `retry.tryHardMs`); once they are spent the call fails. */
  readonly retryWaitsMs: readonly number[];
  /** How long one try may take. A try that reaches it ends the call: a system that hangs is not asked again at once. */
  readonly timeoutMs: number;
}

/** The profile as a policy: a failure worth trying again is, after each of the waits in turn, and the last one is thrown. */
export function retryAfterWaits(waitsMs: readonly number[], isWorthRetrying: (error: unknown) => boolean): RetryPolicy {
  return retry(handleWhen(isWorthRetrying), { maxAttempts: waitsMs.length, backoff: new IterableBackoff(waitsMs) });
}
