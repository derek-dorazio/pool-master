/**
 * The two addresses an SNS message has this app visit (#844 slice 4): the certificate it was signed
 * with, and the one that confirms the subscription. A 5xx or a dropped connection is tried again on
 * the call's retry profile; any other answer, or a try that timed out, ends it.
 */
import { leavingTheProcess } from '../../core/outbound';
import { retryAfterWaits, type OutboundCallTuning } from '../../core/call-retry';
import { errorMessage } from '../../core/error-message';

/** One try of a visit to SNS that failed: which one it was, and whether asking again at once may help. */
class SnsRequestError extends Error {
  constructor(what: string, message: string, readonly isWorthRetrying: boolean, options: { tryNumber: number; cause?: unknown }) {
    super(`${what} failed on try ${String(options.tryNumber)}: ${message}`, options);
    this.name = 'SnsRequestError';
  }
}

async function visit(what: string, url: string, call: OutboundCallTuning, fetchUrl: typeof fetch): Promise<string> {
  let tries = 0;
  return retryAfterWaits(call.retryWaitsMs, (error) => error instanceof SnsRequestError && error.isWorthRetrying).execute(async () => {
    tries += 1;
    const tryNumber = tries;
    try {
      const response = await fetchUrl(url, { signal: AbortSignal.timeout(call.timeoutMs) });
      const body = await response.text();
      if (response.ok) return body;
      throw new SnsRequestError(what, `${url} answered ${String(response.status)}`, response.status >= 500, { tryNumber });
    } catch (error) {
      if (error instanceof SnsRequestError) throw error;
      const hasTimedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new SnsRequestError(what, `${url} did not answer: ${errorMessage(error)}`, !hasTimedOut, { tryNumber, cause: error });
    }
  });
}

/**
 * The PEM of a signing certificate. Called by the verifier, which leaves the process for it.
 * `fetchUrl` is the transport.
 */
export function fetchSnsCertificate(url: string, call: OutboundCallTuning, fetchUrl: typeof fetch = fetch): Promise<string> {
  return visit('Fetching the SNS certificate', url, call, fetchUrl);
}

/**
 * Confirms an SNS subscription by visiting its subscribe URL. Leaves the process, so it is refused
 * inside a unit of work (#3005); the route that calls it opens none. `fetchUrl` is the transport.
 */
export function visitSubscribeUrl(subscribeUrl: string, call: OutboundCallTuning, fetchUrl: typeof fetch = fetch): Promise<void> {
  return leavingTheProcess('sns.confirmSubscription', async () => {
    await visit('Confirming the SNS subscription', subscribeUrl, call, fetchUrl);
  });
}
