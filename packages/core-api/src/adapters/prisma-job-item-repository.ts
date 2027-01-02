/**
 * Prisma adapter for the job item table (#4552): the delivery port of a job's items
 * (`JobItemDelivery`), which only the job runner's item slots reach, through the job delivery
 * port, and the one file that writes the table. An item's rows are saved by its job's list step
 * (`PrismaBackgroundJobRepository.markListed`, through `JobItemListing` here, in the same unit of work).
 */

import type { JobItem as JobItemRow, Prisma } from '@prisma/client';
import type { ClaimedJobItem, JobItemClaim, JobItemDelivery, JobItemsEnded } from '@poolmaster/shared/db';
import { fromsInto, JOB_ITEM_INITIAL_STATUS, JOB_ITEM_STATUS_MOVES, JobItemStatus, RETRY_FAILED_ITEM, type JobErrorType, type JobItem, type JobItemCounts, type JobItemRequest, type JobItemStatusMove } from '@poolmaster/shared/domain';
import type { ClientFor } from '../composition/model-owners';
import type { DueRowClaims } from './due-row-claims';
import { toBackgroundJob, truncateError } from './prisma-background-job-repository';
import type { WithoutStatus } from './without-status';

/** An item slot's claim: a queued item, or a running one whose lease ran out. */
const CLAIM: JobItemStatusMove<typeof JobItemStatus.RUNNING> = { from: fromsInto(JOB_ITEM_STATUS_MOVES, JobItemStatus.RUNNING), to: JobItemStatus.RUNNING };
/** A try's ends, each from the RUNNING try that claimed it. */
const SUCCEED: JobItemStatusMove<typeof JobItemStatus.SUCCEEDED> = { from: [JobItemStatus.RUNNING], to: JobItemStatus.SUCCEEDED };
const FAIL: JobItemStatusMove<typeof JobItemStatus.FAILED> = { from: [JobItemStatus.RUNNING], to: JobItemStatus.FAILED };
const REQUEUE_TRY: JobItemStatusMove<typeof JobItemStatus.QUEUED> = { from: [JobItemStatus.RUNNING], to: JobItemStatus.QUEUED };

/** An item's name is a copy for display; a longer one is cut. */
const ITEM_NAME_MAX_CHARS = 300;

/**
 * What the job table's adapter, and nothing else, is handed beside the delivery port: the write of
 * a job's list step, and the one read of items the record port answers. `saveListed` is on no
 * port, so nothing but a job's own list saves items.
 */
export interface JobItemListing {
  /**
   * Saves a job's listed items, each in its first status and due at `now`. An item the job already
   * holds is not written again (ON CONFLICT DO NOTHING): the set is fixed once listed. One statement.
   */
  saveListed(jobId: string, items: readonly JobItemRequest[], now: Date): Promise<void>;
  /** `BackgroundJobRepository.findItemWaits`: one grouped read. */
  findWaits(jobIds: readonly string[], now: Date): Promise<ReadonlyMap<string, Date>>;
}

/**
 * What the record port asks of a job's items (#4495), through the job table's adapter: a root
 * admin's reads of them, and the items' half of a retry.
 */
export interface JobItemRecords {
  countByStatus(jobId: string): Promise<JobItemCounts>;
  /** The job's items in these statuses, failed first, then done, running and waiting, each by name. */
  findOf(jobId: string, statuses: readonly JobItemStatus[]): Promise<JobItem[]>;
  /** Whether the job has an item with this id. */
  existsOn(jobId: string, itemId: string): Promise<boolean>;
  /** Every FAILED item of the job is due again at `now` with its tries reset; answers how many. */
  requeueFailedOf(jobId: string, now: Date): Promise<number>;
  /** As `requeueFailedOf`, for one item. */
  requeueFailedOne(itemId: string, now: Date): Promise<number>;
}

/** What a retried item's row becomes: due now, its tries counted afresh. Its last error stays until its next try. */
const retriedAt = (now: Date) => ({ status: RETRY_FAILED_ITEM.to, runAt: now, attempts: 0, leaseUntil: null, completedAt: null });

export class PrismaJobItemRepository implements JobItemDelivery, JobItemListing, JobItemRecords {
  constructor(
    private readonly prisma: ClientFor<'jobQueue'>,
    private readonly claims: DueRowClaims,
    /** The stored error is cut to `errorMaxChars`, as a job's is. */
    private readonly limits: { readonly errorMaxChars: number },
  ) {}

  async saveListed(jobId: string, items: readonly JobItemRequest[], now: Date): Promise<void> {
    await this.prisma.jobItem.createMany({
      data: items.map(({ subject, name }) => ({
        jobId,
        subjectKind: subject.kind ?? null,
        subjectId: subject.id ?? null,
        code: subject.code ?? null,
        name: name.length <= ITEM_NAME_MAX_CHARS ? name : `${name.slice(0, ITEM_NAME_MAX_CHARS - 1)}…`,
        status: JOB_ITEM_INITIAL_STATUS,
        runAt: now,
      })),
      skipDuplicates: true,
    });
  }

  /**
   * Claims the due items: picked FOR UPDATE SKIP LOCKED in this same transaction, so no other task
   * moves them before the claim's guarded write. An idle poll is one read with no transaction.
   */
  async claimDue(claim: { now: Date; limit: number; leaseUntil: Date }): Promise<ClaimedJobItem[]> {
    const { now, limit, leaseUntil } = claim;
    if (!await this.claims.anyJobItemDue(now)) return [];
    return this.prisma.$transaction(async (tx) => {
      const ids = await this.claims.dueJobItemIds(now, limit);
      if (ids.length === 0) return [];
      const rows = await tx.jobItem.updateManyAndReturn({
        where: { id: { in: ids }, status: { in: [...CLAIM.from] } },
        data: { status: CLAIM.to, attempts: { increment: 1 }, startedAt: now, leaseUntil },
      });
      // Each item's job, in one read for them all: its type, payload and start say how the item runs.
      const jobs = await tx.backgroundJob.findMany({ where: { id: { in: [...new Set(rows.map((row) => row.jobId))] } } });
      return rows
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
        .flatMap((row) => {
          const job = jobs.find((each) => each.id === row.jobId);
          // An item goes with its job (a cascade), so a claimed item's job is there; and the claim's write set its start.
          return job === undefined || row.startedAt === null ? [] : [{ item: { ...toJobItem(row), startedAt: row.startedAt }, job: toBackgroundJob(job) }];
        });
    });
  }

  async markSucceeded(claim: JobItemClaim, completedAt: Date, done: { changedCount: number }): Promise<boolean> {
    return this.markClaimed(claim, SUCCEED, { completedAt, leaseUntil: null, lastError: null, errorType: null, changedCount: done.changedCount });
  }

  async renewLease(claim: JobItemClaim, leaseUntil: Date): Promise<boolean> {
    return this.markClaimed(claim, null, { leaseUntil });
  }

  async markRetry(claim: JobItemClaim, retry: { runAt: Date; error: string; errorType: JobErrorType }): Promise<boolean> {
    return this.markClaimed(claim, REQUEUE_TRY, { runAt: retry.runAt, leaseUntil: null, lastError: truncateError(retry.error, this.limits.errorMaxChars), errorType: retry.errorType });
  }

  async markDeferred(claim: JobItemClaim, deferred: { runAt: Date; error: string; errorType: JobErrorType }): Promise<boolean> {
    return this.markClaimed(claim, REQUEUE_TRY, {
      runAt: deferred.runAt,
      leaseUntil: null,
      attempts: { decrement: 1 },
      lastError: truncateError(deferred.error, this.limits.errorMaxChars),
      errorType: deferred.errorType,
    });
  }

  async markWaiting(claim: JobItemClaim, waiting: { runAt: Date }): Promise<boolean> {
    return this.markClaimed(claim, REQUEUE_TRY, { runAt: waiting.runAt, leaseUntil: null, attempts: { decrement: 1 }, lastError: null, errorType: null });
  }

  async markFailed(claim: JobItemClaim, failed: { error: string; errorType: JobErrorType; completedAt: Date }): Promise<boolean> {
    return this.markClaimed(claim, FAIL, {
      completedAt: failed.completedAt,
      leaseUntil: null,
      lastError: truncateError(failed.error, this.limits.errorMaxChars),
      errorType: failed.errorType,
    });
  }

  async findWaits(jobIds: readonly string[], now: Date): Promise<ReadonlyMap<string, Date>> {
    if (jobIds.length === 0) return new Map();
    const groups = await this.prisma.jobItem.groupBy({
      by: ['jobId', 'status'],
      where: { jobId: { in: [...jobIds] }, status: { in: [JobItemStatus.QUEUED, JobItemStatus.RUNNING] } },
      _min: { runAt: true },
      orderBy: [{ jobId: 'asc' }, { status: 'asc' }],
    });
    const working = new Set(groups.filter((group) => group.status === JobItemStatus.RUNNING).map((group) => group.jobId));
    const waits = new Map<string, Date>();
    for (const group of groups) {
      // An item already due is work for now, as a running one is: the job is not waiting.
      if (group.status === JobItemStatus.QUEUED && !working.has(group.jobId) && group._min.runAt !== null && group._min.runAt > now) waits.set(group.jobId, group._min.runAt);
    }
    return waits;
  }

  async countByStatus(jobId: string): Promise<JobItemCounts> {
    return (await this.standOf(jobId)).counts;
  }

  async findOf(jobId: string, statuses: readonly JobItemStatus[]): Promise<JobItem[]> {
    // The statuses' declared order ends with FAILED, so descending reads the failed ones first.
    const rows = await this.prisma.jobItem.findMany({ where: { jobId, status: { in: [...statuses] } }, orderBy: [{ status: 'desc' }, { name: 'asc' }, { id: 'asc' }] });
    return rows.map(toJobItem);
  }

  async existsOn(jobId: string, itemId: string): Promise<boolean> {
    return await this.prisma.jobItem.findUnique({ where: { id: itemId, jobId }, select: { id: true } }) !== null;
  }

  async requeueFailedOf(jobId: string, now: Date): Promise<number> {
    const { count } = await this.prisma.jobItem.updateMany({ where: { jobId, status: { in: [...RETRY_FAILED_ITEM.from] } }, data: retriedAt(now) });
    return count;
  }

  async requeueFailedOne(itemId: string, now: Date): Promise<number> {
    const { count } = await this.prisma.jobItem.updateMany({ where: { id: itemId, status: { in: [...RETRY_FAILED_ITEM.from] } }, data: retriedAt(now) });
    return count;
  }

  /** How a job's items stand, in one grouped statement: the one count the close and a root admin's read both take. */
  private async standOf(jobId: string): Promise<Omit<JobItemsEnded, 'firstFailed'>> {
    const groups = await this.prisma.jobItem.groupBy({
      by: ['status', 'errorType'],
      where: { jobId },
      _count: { _all: true },
      _sum: { changedCount: true },
      orderBy: [{ status: 'asc' }, { errorType: 'asc' }],
    });
    const counts = { [JobItemStatus.QUEUED]: 0, [JobItemStatus.RUNNING]: 0, [JobItemStatus.SUCCEEDED]: 0, [JobItemStatus.FAILED]: 0 };
    let changedCount = 0;
    const failedKinds: JobErrorType[] = [];
    for (const group of groups) {
      counts[group.status] += group._count._all;
      if (group.status === JobItemStatus.SUCCEEDED) changedCount += group._sum.changedCount ?? 0;
      if (group.status === JobItemStatus.FAILED && group.errorType !== null) failedKinds.push(...Array.from({ length: group._count._all }, () => group.errorType as JobErrorType));
    }
    return { counts, changedCount, failedKinds };
  }

  async endedOf(jobId: string): Promise<JobItemsEnded> {
    const { counts, changedCount, failedKinds } = await this.standOf(jobId);
    if (counts[JobItemStatus.FAILED] === 0) return { counts, changedCount, failedKinds, firstFailed: null };
    const first = await this.prisma.jobItem.findFirst({
      where: { jobId, status: JobItemStatus.FAILED },
      orderBy: [{ completedAt: 'asc' }, { id: 'asc' }],
      select: { name: true, errorType: true, lastError: true },
    });
    const firstFailed = first === null || first.errorType === null ? null : { name: first.name, errorType: first.errorType, lastError: first.lastError ?? '' };
    return { counts, changedCount, failedKinds, firstFailed };
  }

  /**
   * The one writer of a claimed item: `move` (a declared move from RUNNING, or none to only renew
   * the lease) and the columns that go with it, only while the item is still RUNNING on the
   * claim's attempt, started when the claim was made: a retry counts attempts afresh (#4495).
   */
  private async markClaimed(
    claim: JobItemClaim,
    move: JobItemStatusMove<typeof JobItemStatus.QUEUED | typeof JobItemStatus.SUCCEEDED | typeof JobItemStatus.FAILED> | null,
    riders: WithoutStatus<Prisma.JobItemUpdateManyMutationInput>,
  ): Promise<boolean> {
    const { count } = await this.prisma.jobItem.updateMany({
      where: { id: claim.id, status: JobItemStatus.RUNNING, attempts: claim.attempts, startedAt: claim.startedAt },
      data: { ...riders, ...(move === null ? {} : { status: move.to }) },
    });
    return count === 1;
  }
}

function toJobItem(row: JobItemRow): JobItem {
  return {
    id: row.id,
    jobId: row.jobId,
    subject: row.subjectKind !== null && row.subjectId !== null ? { kind: row.subjectKind, id: row.subjectId } : { code: row.code ?? '' },
    name: row.name,
    status: row.status,
    runAt: row.runAt,
    attempts: row.attempts,
    leaseUntil: row.leaseUntil ?? undefined,
    startedAt: row.startedAt ?? undefined,
    completedAt: row.completedAt ?? undefined,
    changedCount: row.changedCount ?? undefined,
    errorType: row.errorType ?? undefined,
    lastError: row.lastError ?? undefined,
    createdAt: row.createdAt,
  };
}
