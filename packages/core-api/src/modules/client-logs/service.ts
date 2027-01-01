import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { ApiErrorCode } from '@poolmaster/contract';
import type { ClientLogBatch } from '@poolmaster/shared/dto';
import { SlidingWindowRateLimiter } from '../../core/sliding-window-rate-limiter';

export class ClientLogBatchTooLargeError extends Error {
  readonly code: ApiErrorCode = 'CLIENT_LOG_BATCH_TOO_LARGE';
  readonly statusCode = 413;

  constructor(message = 'Client log batch is too large') {
    super(message);
    this.name = 'ClientLogBatchTooLargeError';
  }
}

export class ClientLogRateLimitError extends Error {
  readonly code: ApiErrorCode = 'CLIENT_LOG_RATE_LIMITED';
  readonly statusCode = 429;

  constructor(message = 'Client log rate limit exceeded') {
    super(message);
    this.name = 'ClientLogRateLimitError';
  }
}

type ClientLogEmitter = Pick<
  FastifyBaseLogger,
  'debug' | 'info' | 'warn' | 'error' | 'fatal'
>;

export type ClientLogServiceOptions = {
  logger?: FastifyBaseLogger;
  now: Clock;
  /**
   * Batches one IP may send a minute, per core-api task, so not a fleet-wide ceiling. A tab flushes
   * on a 10 second timer (6 a minute), plus at once on an error or a full batch, so 60 covers about
   * ten tabs behind one address. Over it a batch is refused and dropped, which is meant: a public
   * route sheds client logs rather than be a free amplifier.
   */
  rateLimitPerMinute: number;
  maxBatchBytes: number;
  idleSweepKeys: number;
};

/** Takes the web app's log batches into the server log, within the per-IP rate limit. */
export class ClientLogService {
  private readonly logger?: FastifyBaseLogger;
  private readonly rateLimitPerMinute: number;
  private readonly maxBatchBytes: number;
  private readonly rateLimiter: SlidingWindowRateLimiter;

  constructor(options: ClientLogServiceOptions) {
    this.logger = options.logger;
    this.rateLimitPerMinute = options.rateLimitPerMinute;
    this.maxBatchBytes = options.maxBatchBytes;
    this.rateLimiter = new SlidingWindowRateLimiter(this.rateLimitPerMinute, 60_000, options.now, options.idleSweepKeys);
  }

  /**
   * Writes one batch of a browser's log entries into the server log, each tagged as the client's,
   * for tracing a problem across the web app and the API. Refuses a batch over the size limits or
   * an IP over its rate.
   */
  ingestBatch(params: {
    batch: ClientLogBatch;
    ip: string;
    requestLogger: ClientLogEmitter;
    /**
     * Session and user identity for the whole batch, read by the handler from the
     * verified JWT on the ingesting request (#206). Never taken from the batch body:
     * a client-supplied value would let any caller attribute log lines to any
     * session or user. Null for an anonymous caller.
     */
    sessionId: string | null;
    userId: string | null;
  }): void {
    this.logger?.debug({
      action: 'clientLogs.ingest.start',
      data: {
        clientTraceId: params.batch.clientTraceId,
        entryCount: params.batch.entries.length,
        ip: params.ip,
      },
    }, 'Processing client log batch');

    this.assertBatchWithinLimits(params.batch);
    this.assertRateLimit(params.ip);

    // Re-emit each client-originated entry through the request-scoped
    // logger, tagged data.source: 'client', into the same core-api
    // CloudWatch log group as backend logs — not a separate frontend log
    // group. See ADR-0005 (docs/adr/0005-cross-tier-log-correlation.md) for
    // why one shared group and why clientTraceId/clientRequestId are the
    // join keys.
    for (const entry of params.batch.entries) {
      const payload = {
        action: entry.action,
        ...(entry.err !== undefined ? { err: entry.err } : {}),
        // The client's free-form data goes first, so no key in it can replace a server-set
        // field: identity comes only from the verified token (#206).
        data: {
          ...(entry.data ?? {}),
          source: 'client',
          clientTraceId: params.batch.clientTraceId,
          clientRequestId: entry.clientRequestId ?? null,
          clientRoute: entry.route ?? null,
          clientTs: entry.ts,
          clientSessionId: params.sessionId,
          clientUserId: params.userId,
          webappVersion: params.batch.webappVersion,
          userAgent: params.batch.userAgent,
        },
      };
      params.requestLogger[entry.level](payload, entry.msg ?? 'Client log entry');
    }

    this.logger?.info({
      action: 'clientLogs.ingest.success',
      data: {
        clientTraceId: params.batch.clientTraceId,
        entryCount: params.batch.entries.length,
        ip: params.ip,
      },
    }, 'Processed client log batch');
  }

  private assertBatchWithinLimits(batch: ClientLogBatch): void {
    const batchBytes = Buffer.byteLength(JSON.stringify(batch), 'utf8');

    if (batch.entries.length > 200 || batchBytes > this.maxBatchBytes) {
      this.logger?.warn({
        action: 'clientLogs.ingest.tooLarge',
        data: {
          clientTraceId: batch.clientTraceId,
          entryCount: batch.entries.length,
          batchBytes,
          maxBatchBytes: this.maxBatchBytes,
        },
      }, 'Rejected oversized client log batch');
      throw new ClientLogBatchTooLargeError();
    }
  }

  private assertRateLimit(ip: string): void {
    if (!ip) {
      return;
    }

    const { allowed, count } = this.rateLimiter.hit(ip);
    if (!allowed) {
      this.logger?.warn({
        action: 'clientLogs.ingest.rateLimited',
        data: {
          ip,
          requestCount: count,
          rateLimitPerMinute: this.rateLimitPerMinute,
        },
      }, 'Rejected client log batch due to rate limiting');
      throw new ClientLogRateLimitError();
    }
  }
}

