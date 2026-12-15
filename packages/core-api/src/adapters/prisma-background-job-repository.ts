/**
 * Prisma adapter for BackgroundJobRepository: the background job table (#1439).
 */

import type { BackgroundJob as BackgroundJobRow, Prisma, PrismaClient, User } from '@prisma/client';
import type { BackgroundJobClaim, BackgroundJobRepository, BackgroundJobRequeue, BackgroundJobScopeCount } from '@poolmaster/shared/db';
import {
  BACKGROUND_JOB_INITIAL_STATUS,
  BackgroundJobStatus,
  REQUEUE_FAILED_JOB,
  type BackgroundJobStatusMove,
  type BackgroundJob,
  type BackgroundJobActivityFilter,
  type BackgroundJobAttention,
  type BackgroundJobOutcome,
  type BackgroundJobRequest,
  type BackgroundJobResult,
  type BackgroundJobType,
  type JobErrorType,
} from '@poolmaster/shared/domain';
import { toJsonValue } from './prisma-json-value';
import type { WithoutStatus } from './without-status';

/** A runner's claim: a queued job, or a running one whose lease ran out. */
const CLAIM: BackgroundJobStatusMove<typeof BackgroundJobStatus.RUNNING> = { from: [BackgroundJobStatus.QUEUED, BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.RUNNING };
/** A try's ends, each from the RUNNING try that claimed it. */
const SUCCEED: BackgroundJobStatusMove<typeof BackgroundJobStatus.SUCCEEDED> = { from: [BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.SUCCEEDED };
const FAIL: BackgroundJobStatusMove<typeof BackgroundJobStatus.FAILED> = { from: [BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.FAILED };
const REQUEUE_TRY: BackgroundJobStatusMove<typeof BackgroundJobStatus.QUEUED> = { from: [BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.QUEUED };

/** The starter's columns a job is read with: what screens name a person by. */
const STARTED_BY_SELECT = { id: true, firstName: true, lastName: true, username: true, email: true } as const;
type StartedByRow = Pick<User, keyof typeof STARTED_BY_SELECT>;

/** Activity's order: newest first, ties by id. */
const ACTIVITY_ORDER: Prisma.BackgroundJobOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

/** The stored error is cut to this many characters: a stack or a provider body can be long. */
export const BACKGROUND_JOB_ERROR_MAX_LENGTH = 2000;

export class PrismaBackgroundJobRepository implements BackgroundJobRepository {
  constructor(private readonly prisma: PrismaClient) {}

  enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number> {
    return insertBackgroundJobs(this.prisma, requests);
  }

  async hasDueJob(input: { providerId: string; types: readonly BackgroundJobType[]; now: Date }): Promise<boolean> {
    const due = await this.prisma.backgroundJob.findFirst({
      where: { status: BackgroundJobStatus.QUEUED, runAt: { lte: input.now }, providerId: input.providerId, type: { in: [...input.types] } },
      select: { id: true },
    });
    return due !== null;
  }

  async hasActiveJob(input: { type: BackgroundJobType; sportEventId: string; now: Date }): Promise<boolean> {
    const active = await this.prisma.backgroundJob.findFirst({
      where: {
        sportEventId: input.sportEventId,
        type: input.type,
        OR: [{ status: BackgroundJobStatus.RUNNING }, { status: BackgroundJobStatus.QUEUED, runAt: { lte: input.now } }],
      },
      select: { id: true },
    });
    return active !== null;
  }

  async enqueueReturning(request: BackgroundJobRequest): Promise<BackgroundJob> {
    // A dedupe key a waiting job holds writes no row and answers that job. A worker may claim
    // it, which frees the key, between the insert and the read: then the key is free, and a
    // second insert writes this request's own job.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // poolmaster-allow-query-in-loop: at most two tries, the second only when a claim freed the key
      const written = await this.prisma.backgroundJob.createManyAndReturn({
        data: [toCreateData(request)],
        skipDuplicates: true,
        include: { startedBy: { select: STARTED_BY_SELECT } },
      });
      if (written.length > 0) return toBackgroundJob(written[0], written[0].startedBy);
      const waiting = request.dedupeKey === undefined
        ? null
        // poolmaster-allow-query-in-loop: at most two tries, as above
        : await this.prisma.backgroundJob.findUnique({ where: { dedupeKey: request.dedupeKey }, include: { startedBy: { select: STARTED_BY_SELECT } } });
      if (waiting) return toBackgroundJob(waiting, waiting.startedBy);
    }
    throw new Error(`A ${request.type} job was neither written nor found waiting`);
  }

  async findActivity(filter: BackgroundJobActivityFilter): Promise<BackgroundJob[]> {
    // A league's activity is its own jobs and its events' jobs: its events' ids in one read, then
    // the jobs on the (sport_league_id, created_at) and (sport_event_id, created_at) indexes.
    const leagueEventIds = filter.sportLeagueId === undefined ? undefined : await this.leagueEventIds(filter.sportLeagueId);
    const rows = await this.prisma.backgroundJob.findMany({
      where: {
        ...(filter.sportEventId !== undefined && { sportEventId: filter.sportEventId }),
        ...(filter.sportLeagueId !== undefined && {
          OR: [
            { sportLeagueId: filter.sportLeagueId },
            ...(leagueEventIds && leagueEventIds.length > 0 ? [{ sportEventId: { in: leagueEventIds } }] : []),
          ],
        }),
        createdAt: { gte: filter.createdFrom, lte: filter.createdTo },
      },
      orderBy: ACTIVITY_ORDER,
      // The person who started each ADMIN or COMMISSIONER job (#1861), in one more read for them all: never one per row.
      include: { startedBy: { select: STARTED_BY_SELECT } },
    });
    return rows.map((row) => toBackgroundJob(row, row.startedBy));
  }

  async findAttentionActivity(filter: BackgroundJobActivityFilter, attention: BackgroundJobAttention): Promise<BackgroundJob[]> {
    // The same scope and window as findActivity, and only the jobs that match one of attention's lists.
    const leagueEventIds = filter.sportLeagueId === undefined ? undefined : await this.leagueEventIds(filter.sportLeagueId);
    const rows = await this.prisma.backgroundJob.findMany({
      where: {
        AND: [
          {
            ...(filter.sportEventId !== undefined && { sportEventId: filter.sportEventId }),
            ...(filter.sportLeagueId !== undefined && {
              OR: [
                { sportLeagueId: filter.sportLeagueId },
                ...(leagueEventIds && leagueEventIds.length > 0 ? [{ sportEventId: { in: leagueEventIds } }] : []),
              ],
            }),
            createdAt: { gte: filter.createdFrom, lte: filter.createdTo },
          },
          {
            OR: [
              { status: { in: [...attention.statuses] } },
              { type: { in: [...attention.types] } },
              { trigger: { in: [...attention.triggers] } },
            ],
          },
        ],
      },
      orderBy: ACTIVITY_ORDER,
      include: { startedBy: { select: STARTED_BY_SELECT } },
    });
    return rows.map((row) => toBackgroundJob(row, row.startedBy));
  }

  /** The ids of a sport league's events, which a league's Activity takes the jobs of. */
  private async leagueEventIds(sportLeagueId: string): Promise<string[]> {
    const events = await this.prisma.sportEvent.findMany({
      where: { sportLeagueSeason: { sportLeagueId } },
      select: { id: true },
    });
    return events.map((event) => event.id);
  }

  async countByScope(filter: { errorType: JobErrorType; since: Date }): Promise<BackgroundJobScopeCount[]> {
    const groups = await this.prisma.backgroundJob.groupBy({
      by: ['sportLeagueId', 'sportEventId'],
      where: {
        errorType: filter.errorType,
        OR: [
          { status: BackgroundJobStatus.FAILED, completedAt: { gte: filter.since } },
          { status: BackgroundJobStatus.QUEUED, startedAt: { gte: filter.since } },
        ],
      },
      _count: { _all: true },
    });
    return groups.map((group) => ({
      sportLeagueId: group.sportLeagueId,
      sportEventId: group.sportEventId,
      count: group._count._all,
    }));
  }

  async findLatestRunAt(filter: { type: BackgroundJobType; by: 'sportLeagueId' | 'sportEventId'; ids: readonly string[]; dueBy: Date }): Promise<Map<string, Date>> {
    if (filter.ids.length === 0) return new Map();
    const groups = await this.prisma.backgroundJob.groupBy({
      by: [filter.by],
      where: { type: filter.type, [filter.by]: { in: [...filter.ids] }, runAt: { lte: filter.dueBy } },
      _max: { runAt: true },
    });
    const latest = new Map<string, Date>();
    for (const group of groups) {
      const id = group[filter.by];
      const runAt = group._max.runAt;
      if (id !== null && runAt !== null) latest.set(id, runAt);
    }
    return latest;
  }

  /**
   * Claims the due rows: picked FOR UPDATE SKIP LOCKED in this same transaction, so no other task
   * moves them before the claim's guarded write.
   */
  async claimDue(claim: { now: Date; limit: number; leaseUntil: Date }): Promise<BackgroundJob[]> {
    const { now, limit, leaseUntil } = claim;
    // An idle poll, every task's usual one, is one read with no transaction (#1446): the claim's
    // BEGIN, locking read and COMMIT run only when a job is due. A job that falls due in between
    // waits for the next poll, or for the wake its queueing sends. Its due rule is the locking
    // read's below: change both together.
    const anyDue = await this.prisma.backgroundJob.findFirst({
      where: {
        OR: [
          { status: BackgroundJobStatus.QUEUED, runAt: { lte: now } },
          { status: BackgroundJobStatus.RUNNING, leaseUntil: { lte: now } },
        ],
      },
      select: { id: true },
    });
    if (anyDue === null) return [];
    return this.prisma.$transaction(async (tx) => {
      // SKIP LOCKED: two tasks never claim the same job (a row lock; raw SQL only for it). Its due
      // rule is the idle check's above: change both together.
      // poolmaster-allow-raw-sql: claims due rows with FOR UPDATE SKIP LOCKED: Prisma can't lock rows or skip locked ones
      const due = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "background_jobs"
        WHERE ("status" = 'QUEUED' AND "run_at" <= ${now})
           OR ("status" = 'RUNNING' AND "lease_until" <= ${now})
        ORDER BY "run_at", "created_at"
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED`;
      if (due.length === 0) return [];
      const ids = due.map((row) => row.id);
      // One write answering the claimed rows.
      const rows = await tx.backgroundJob.updateManyAndReturn({
        where: { id: { in: ids }, status: { in: [...CLAIM.from] } },
        data: {
          status: CLAIM.to,
          attempts: { increment: 1 },
          startedAt: now,
          leaseUntil,
          dedupeKey: null,
        },
      });
      return rows
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
        .map((row) => toBackgroundJob(row));
    });
  }

  async markSucceeded(claim: BackgroundJobClaim, completedAt: Date, outcome: BackgroundJobOutcome): Promise<boolean> {
    return this.markClaimed(claim, SUCCEED, {
      completedAt,
      leaseUntil: null,
      // A success leaves no error from an earlier failed try, retried by the runner or by a root admin (#2432).
      lastError: null,
      changedCount: outcome.changedCount,
      errorType: outcome.heldBack ?? null,
      ...(outcome.result !== undefined && { result: toJsonValue(outcome.result) }),
    });
  }

  async renewLease(claim: BackgroundJobClaim, leaseUntil: Date): Promise<boolean> {
    return this.markClaimed(claim, null, { leaseUntil });
  }

  async markRetry(claim: BackgroundJobClaim, retry: { runAt: Date; error: string; errorType: JobErrorType }): Promise<boolean> {
    return this.markClaimed(claim, REQUEUE_TRY, {
      runAt: retry.runAt,
      leaseUntil: null,
      lastError: truncateError(retry.error),
      errorType: retry.errorType,
    });
  }

  async markDeferred(claim: BackgroundJobClaim, deferred: { runAt: Date; error: string; errorType: JobErrorType }): Promise<boolean> {
    return this.markClaimed(claim, REQUEUE_TRY, {
      runAt: deferred.runAt,
      leaseUntil: null,
      attempts: { decrement: 1 },
      lastError: truncateError(deferred.error),
      errorType: deferred.errorType,
    });
  }

  async markWaiting(claim: BackgroundJobClaim, waiting: { runAt: Date }): Promise<boolean> {
    return this.markClaimed(claim, REQUEUE_TRY, {
      runAt: waiting.runAt,
      leaseUntil: null,
      attempts: { decrement: 1 },
      lastError: null,
      errorType: null,
    });
  }

  async deleteClaimed(claim: BackgroundJobClaim): Promise<boolean> {
    const { count } = await this.prisma.backgroundJob.deleteMany({
      where: { id: claim.id, status: BackgroundJobStatus.RUNNING, attempts: claim.attempts },
    });
    return count === 1;
  }

  async markFailed(claim: BackgroundJobClaim, failed: { error: string; errorType: JobErrorType; completedAt: Date }): Promise<boolean> {
    return this.markClaimed(claim, FAIL, {
      completedAt: failed.completedAt,
      leaseUntil: null,
      lastError: truncateError(failed.error),
      errorType: failed.errorType,
    });
  }

  async requeueFailed(jobId: string, now: Date): Promise<BackgroundJobRequeue> {
    const { count } = await this.prisma.backgroundJob.updateMany({
      where: { id: jobId, status: { in: [...REQUEUE_FAILED_JOB.from] } },
      data: { status: REQUEUE_FAILED_JOB.to, runAt: now, attempts: 0, leaseUntil: null, completedAt: null },
    });
    const row = await this.prisma.backgroundJob.findUnique({ where: { id: jobId }, include: { startedBy: { select: STARTED_BY_SELECT } } });
    if (row === null) return { outcome: 'NOT_FOUND' };
    return count === 1 ? { outcome: 'REQUEUED', job: toBackgroundJob(row, row.startedBy) } : { outcome: 'NOT_FAILED' };
  }

  /**
   * The one writer of a claimed job (#3160): `move` (a declared move from RUNNING, or none to only
   * renew the lease) and the columns that go with it, only while the job is still RUNNING on the
   * claim's attempt.
   */
  private async markClaimed(
    claim: BackgroundJobClaim,
    move: BackgroundJobStatusMove<typeof BackgroundJobStatus.QUEUED | typeof BackgroundJobStatus.SUCCEEDED | typeof BackgroundJobStatus.FAILED> | null,
    riders: WithoutStatus<Prisma.BackgroundJobUpdateManyMutationInput>,
  ): Promise<boolean> {
    const { count } = await this.prisma.backgroundJob.updateMany({
      where: { id: claim.id, status: BackgroundJobStatus.RUNNING, attempts: claim.attempts },
      data: { ...riders, ...(move === null ? {} : { status: move.to }) },
    });
    return count === 1;
  }

  async deleteBatchCompletedBefore(
    status: typeof BackgroundJobStatus.SUCCEEDED | typeof BackgroundJobStatus.FAILED,
    cutoff: Date,
    limit: number,
  ): Promise<number> {
    const batch = await this.prisma.backgroundJob.findMany({
      where: { status, completedAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { completedAt: 'asc' },
      take: limit,
    });
    if (batch.length === 0) return 0;
    const { count } = await this.prisma.backgroundJob.deleteMany({
      where: { id: { in: batch.map((row) => row.id) } },
    });
    return count;
  }
}

/**
 * Queues jobs on any client, so an adapter can write them in the transaction of the change that
 * caused them: they commit or roll back together. A dedupe key a job waiting for its first try holds writes nothing
 * (ON CONFLICT DO NOTHING, which raises nothing that would abort the caller's transaction).
 * Resolves to how many were written.
 */
export async function insertBackgroundJobs(
  db: PrismaClient | Prisma.TransactionClient,
  requests: readonly BackgroundJobRequest[],
): Promise<number> {
  if (requests.length === 0) return 0;
  const { count } = await backgroundJobsInsert(db, requests);
  return count;
}

/**
 * The insert `insertBackgroundJobs` makes, unsent, for an adapter writing its change as a batch
 * transaction (`$transaction([...])`): appended to the batch, the jobs commit with the change.
 * Only for a non-empty `requests`.
 */
export function backgroundJobsInsert(db: PrismaClient | Prisma.TransactionClient, requests: readonly BackgroundJobRequest[]) {
  return db.backgroundJob.createMany({ data: requests.map(toCreateData), skipDuplicates: true });
}

function toCreateData(request: BackgroundJobRequest): Prisma.BackgroundJobCreateManyInput {
  return {
    type: request.type,
    status: BACKGROUND_JOB_INITIAL_STATUS,
    payload: toJsonValue(request.payload),
    ...(request.runAt && { runAt: request.runAt }),
    dedupeKey: request.dedupeKey ?? null,
    sportLeagueId: request.sportLeagueId ?? null,
    sportEventId: request.sportEventId ?? null,
    providerId: request.providerId ?? null,
    trigger: request.start.trigger,
    startedByUserId: 'startedByUserId' in request.start ? request.start.startedByUserId : null,
  };
}

function truncateError(error: string): string {
  return error.length <= BACKGROUND_JOB_ERROR_MAX_LENGTH ? error : `${error.slice(0, BACKGROUND_JOB_ERROR_MAX_LENGTH - 1)}…`;
}

/**
 * The job a row holds. Its starter is read only where it is shown (Activity); elsewhere the job
 * names none.
 */
function toBackgroundJob(row: BackgroundJobRow, startedBy?: StartedByRow | null): BackgroundJob {
  return {
    id: row.id,
    type: row.type,
    payload: row.payload,
    status: row.status,
    runAt: row.runAt,
    attempts: row.attempts,
    leaseUntil: row.leaseUntil ?? undefined,
    lastError: row.lastError ?? undefined,
    sportLeagueId: row.sportLeagueId ?? undefined,
    sportEventId: row.sportEventId ?? undefined,
    result: (row.result ?? undefined) as BackgroundJobResult | undefined,
    trigger: row.trigger,
    startedBy: startedBy ?? undefined,
    startedAt: row.startedAt ?? undefined,
    changedCount: row.changedCount ?? undefined,
    errorType: row.errorType ?? undefined,
    createdAt: row.createdAt,
    completedAt: row.completedAt ?? undefined,
  };
}
