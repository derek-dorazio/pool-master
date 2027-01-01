/**
 * Clears the public reads CloudFront keeps (#1181) after an admin save, so a visitor sees the
 * change without waiting out CloudFront's time (`cache.public.sharedMs`).
 *
 * Saves close together share one invalidation: the paths asked for go out in one
 * CreateInvalidation once `gatherMs` passes with no further save, or `maxGatherMs` after the first
 * one, so a data load of many writes over minutes costs a few, not hundreds, and CloudFront's
 * limit of 15 wildcard invalidations in progress is not reached. One refused for that limit
 * (TooManyInvalidationsInProgress) is sent again after each of `resendDelaysMs`, then given up.
 * Each one is sent again `settleMs` later, once every API task has caught up with the save (each
 * reloads the settings and keeps a public read for a while); otherwise a refill served by a task
 * that had not caught up would keep the old answer for another hour.
 *
 * The save has already succeeded when this runs, so a failed invalidation does not fail it: it
 * is logged as an error, and the stale copy lasts at most the hour.
 */
import { randomUUID } from 'node:crypto';
import type { Clock } from './clock';
import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';
import type { FastifyBaseLogger } from 'fastify';
import type { PublicReadPath } from './public-cache';
import { errorMessage } from './error-message';
import { afterCommit } from './unit-of-work';
import { leavingTheProcess } from './outbound';

type InvalidatorLogger = Pick<FastifyBaseLogger, 'info' | 'error'>;

export interface CdnInvalidator {
  /** Clears these public reads at the CDN, soon; returns at once. */
  invalidate(paths: readonly PublicReadPath[]): void;
  /**
   * Clears these public reads at the CDN now, and answers once the CDN has taken it; throws when it
   * refuses or cannot be reached, so the job that asked (`CLEAR_EVENT_PAGES`, #3884) is tried again.
   * Made with no unit of work open. The job asks again once every API task's own copy has run out.
   */
  invalidateNow(paths: readonly PublicReadPath[]): Promise<void>;
}

/** The one call this needs from the AWS client, so tests can stand in for it. */
export interface CloudFrontClientLike {
  send(command: CreateInvalidationCommand): Promise<unknown>;
}

/** CloudFront's error for a distribution with too many invalidations in progress. */
const TOO_MANY_IN_PROGRESS = 'TooManyInvalidationsInProgress';

/** The invalidator's timings; the composition root reads them out of the system config. */
export interface CdnInvalidatorTuning {
  gatherMs: number;
  maxGatherMs: number;
  /** The wait before each resend of a refused invalidation, in order; after the last it is given up. */
  resendDelaysMs: readonly number[];
  /** How long after an invalidation it is sent again. */
  settleMs: number;
}

export interface CloudFrontInvalidatorOptions {
  distributionId: string;
  client: CloudFrontClientLike;
  logger: InvalidatorLogger;
  tuning: CdnInvalidatorTuning;
  /** The clock that times the batch (#3082). */
  now: Clock;
}

export class CloudFrontInvalidator implements CdnInvalidator {
  private readonly pending = new Set<PublicReadPath>();
  private flushTimer: NodeJS.Timeout | null = null;
  /** When the first of the pending saves asked, which bounds how long they wait. */
  private firstAskedAt: number | null = null;

  constructor(private readonly options: CloudFrontInvalidatorOptions) {}

  /** Inside a unit of work the paths wait for its commit, so a rolled-back save clears nothing. */
  invalidate(paths: readonly PublicReadPath[]): void {
    afterCommit(() => { this.queue(paths); });
  }

  private queue(paths: readonly PublicReadPath[]): void {
    for (const path of paths) this.pending.add(path);
    if (this.pending.size === 0) return;
    const now = this.options.now().getTime();
    this.firstAskedAt ??= now;
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    const wait = Math.min(this.options.tuning.gatherMs, this.firstAskedAt + this.options.tuning.maxGatherMs - now);
    this.flushTimer = setTimeout(() => this.flush(), Math.max(0, wait));
    this.flushTimer.unref();
  }

  private flush(): void {
    this.flushTimer = null;
    this.firstAskedAt = null;
    const paths = [...this.pending].sort();
    this.pending.clear();
    void this.send(paths, 'first');
    setTimeout(() => void this.send(paths, 'settled'), this.options.tuning.settleMs).unref();
  }

  /**
   * One CreateInvalidation, awaited (#3884): a refusal or a lost call throws for the job to retry.
   * Its settled round is the job's own next run, queued the settle later, so no job worker waits
   * out the settle (audit E1).
   */
  async invalidateNow(paths: readonly PublicReadPath[]): Promise<void> {
    await this.createInvalidation([...paths].sort());
    this.options.logger.info({ action: 'cdn.invalidate.sent', data: { paths } }, 'Invalidated public reads at CloudFront');
  }

  private createInvalidation(paths: string[]): Promise<unknown> {
    const { distributionId, client } = this.options;
    // Leaves the process: refused inside a unit of work (#3005). A batched send runs from a timer
    // queued after the commit, and an awaited one from a job's fetch, so none is open.
    return leavingTheProcess('cloudfront.createInvalidation', () => client.send(new CreateInvalidationCommand({
      DistributionId: distributionId,
      InvalidationBatch: {
        CallerReference: randomUUID(),
        Paths: { Quantity: paths.length, Items: paths },
      },
    })));
  }

  private async send(paths: string[], round: 'first' | 'settled', resends = 0): Promise<void> {
    const { logger } = this.options;
    try {
      await this.createInvalidation(paths);
      logger.info({ action: 'cdn.invalidate.sent', data: { paths, round } }, 'Invalidated public reads at CloudFront');
    } catch (err) {
      const tooMany = err instanceof Error && err.name === TOO_MANY_IN_PROGRESS;
      const retryMs = this.options.tuning.resendDelaysMs[resends];
      if (tooMany && retryMs !== undefined) {
        logger.info({ action: 'cdn.invalidate.retrying', data: { paths, round, retryMs } }, 'CloudFront has too many invalidations in progress; sending this one again later');
        setTimeout(() => void this.send(paths, round, resends + 1), retryMs).unref();
        return;
      }
      logger.error({
        action: 'cdn.invalidate.failed',
        data: { paths, round, error: errorMessage(err) },
      }, 'CloudFront invalidation failed; the public reads stay cached up to an hour');
    }
  }
}

/** No CDN in front of this API (a local run, a test): there is nothing to clear. */
export class NoCdnInvalidator implements CdnInvalidator {
  invalidate(): void {
    // Nothing caches these reads but the browser, which keeps them for its own time.
  }

  invalidateNow(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * CloudFront's invalidator when `CLOUDFRONT_DISTRIBUTION_ID` names the distribution in front of
 * this API (Terraform sets it on core-api's task), else none.
 */
export function createCdnInvalidator(env: NodeJS.ProcessEnv, logger: InvalidatorLogger, now: Clock, tuning: CdnInvalidatorTuning): CdnInvalidator {
  const distributionId = env['CLOUDFRONT_DISTRIBUTION_ID']?.trim();
  if (!distributionId) {
    logger.info({ action: 'cdn.invalidate.off' }, 'CLOUDFRONT_DISTRIBUTION_ID is unset; admin saves invalidate no CDN');
    return new NoCdnInvalidator();
  }
  // CloudFront is a global service; its API is served from us-east-1.
  return new CloudFrontInvalidator({ distributionId, client: new CloudFrontClient({ region: 'us-east-1' }), logger, now, tuning });
}
