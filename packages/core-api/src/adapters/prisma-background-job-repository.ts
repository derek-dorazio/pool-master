/**
 * Prisma adapter for the background job table (#1439): its record port (`BackgroundJobRepository`)
 * and its delivery port (`BackgroundJobDelivery`), which only the job runner is handed (#4552).
 */

import type { BackgroundJob as BackgroundJobRow, Prisma, User } from '@prisma/client';
import type { BackgroundJobClaim, BackgroundJobClose, BackgroundJobDelivery, BackgroundJobFailedWith, JobItemDelivery, BackgroundJobPageCursor, BackgroundJobRepository, BackgroundJobRequeue, BackgroundJobScopeCount, BackgroundJobTypeDefinitionReader, JobItemRequeue, JobItemsRequeue } from '@poolmaster/shared/db';
import {
  BACKGROUND_JOB_INITIAL_STATUS,
  BackgroundJobStatus,
  BackgroundJobStep,
  initialBackgroundJobStep,
  JOB_ENDS_WITH_WORK_UNDONE,
  JobItemStatus,
  RETRY_FAILED_ITEMS_OF_JOB,
  BackgroundJobType,
  CLOSE_FAILED_JOB,
  providerSyncJobTypes,
  REQUEUE_FAILED_JOB,
  type BackgroundJobStatusMove,
  type BackgroundJobStepMove,
  type JobItem,
  type JobItemCounts,
  type JobItemRequest,
  type BackgroundJob,
  type BackgroundJobActivityFilter,
  type BackgroundJobAttention,
  type BackgroundJobOutcome,
  type BackgroundJobRequest,
  type BackgroundJobResult,
  type BackgroundJobSubjectKind,
  type JobErrorType,
} from '@poolmaster/shared/domain';
import { toJsonValue } from './prisma-json-value';
import type { WithoutStatus } from './without-status';
import type { ClientFor } from '../composition/model-owners';
import type { DueRowClaims } from './due-row-claims';
import type { JobItemListing, JobItemRecords } from './prisma-job-item-repository';

/** A runner's claim: a queued job, or a running one whose lease ran out. */
const CLAIM: BackgroundJobStatusMove<typeof BackgroundJobStatus.RUNNING> = { from: [BackgroundJobStatus.QUEUED, BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.RUNNING };
/** A try's ends, each from the RUNNING try that claimed it. */
const SUCCEED: BackgroundJobStatusMove<typeof BackgroundJobStatus.SUCCEEDED> = { from: [BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.SUCCEEDED };
const COMPLETE_WITH_ITEM_ERRORS: BackgroundJobStatusMove<typeof BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS> = { from: [BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS };
const FAIL: BackgroundJobStatusMove<typeof BackgroundJobStatus.FAILED> = { from: [BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.FAILED };
const REQUEUE_TRY: BackgroundJobStatusMove<typeof BackgroundJobStatus.QUEUED> = { from: [BackgroundJobStatus.RUNNING], to: BackgroundJobStatus.QUEUED };
/** A job's step moves (#4552): its list saved its items, or found none; and the close claim. */
const LISTED: BackgroundJobStepMove<typeof BackgroundJobStep.ITEMS> = { from: [BackgroundJobStep.LIST], to: BackgroundJobStep.ITEMS };
const LISTED_NOTHING: BackgroundJobStepMove<typeof BackgroundJobStep.CLOSE> = { from: [BackgroundJobStep.LIST], to: BackgroundJobStep.CLOSE };
const CLAIM_CLOSE: BackgroundJobStepMove<typeof BackgroundJobStep.CLOSE> = { from: [BackgroundJobStep.ITEMS], to: BackgroundJobStep.CLOSE };
/** A root admin's retry of its failed items (#4495): it waits on them again. */
const WAIT_ON_ITEMS_AGAIN: BackgroundJobStepMove<typeof BackgroundJobStep.ITEMS> = { from: [BackgroundJobStep.CLOSE], to: BackgroundJobStep.ITEMS };

/** The starter's columns a job is read with: what screens name a person by. */
const STARTED_BY_SELECT = { id: true, firstName: true, lastName: true, username: true, email: true } as const;
type StartedByRow = Pick<User, keyof typeof STARTED_BY_SELECT>;

/** Activity's order: newest first, ties by id. */
const ACTIVITY_ORDER: Prisma.BackgroundJobOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

export class PrismaBackgroundJobRepository implements BackgroundJobRepository, BackgroundJobDelivery {
  constructor(
    private readonly prisma: ClientFor<'jobQueue'>,
    private readonly claims: DueRowClaims,
    /** The stored error is cut to `errorMaxChars`: a stack or a provider body can be long. */
    private readonly limits: { readonly errorMaxChars: number },
    /** Which job types are provider syncs (#4422), and which are queued at a step (#4552). */
    private readonly typeDefinitions: Pick<BackgroundJobTypeDefinitionReader, 'allDefinitions' | 'definitionOf'>,
    /** The delivery port of the jobs' items (#4552), on the item table this adapter's owner holds too. */
    readonly items: JobItemDelivery & JobItemListing & JobItemRecords,
  ) {}

  async enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number> {
    if (requests.length === 0) return 0;
    // A dedupe key a job waiting for its first try holds writes nothing (ON CONFLICT DO NOTHING), so it never aborts the caller's unit of work.
    const definitions = this.typeDefinitions;
    const { count } = await this.prisma.backgroundJob.createMany({ data: requests.map((request) => toCreateData(request, definitions)), skipDuplicates: true });
    return count;
  }

  async hasDueProviderSync(now: Date): Promise<boolean> {
    const due = await this.prisma.backgroundJob.findFirst({
      where: { status: BackgroundJobStatus.QUEUED, runAt: { lte: now }, type: { in: providerSyncJobTypes(this.typeDefinitions.allDefinitions()) } },
      select: { id: true },
    });
    return due !== null;
  }

  async findLatestRemap(sportLeagueId: string, sportLeagueProviderMappingId: string): Promise<{ status: BackgroundJobStatus; result: unknown } | null> {
    const job = await this.prisma.backgroundJob.findFirst({
      where: { sportLeagueId, type: BackgroundJobType.REMAP_PROVIDER, payload: { path: ['sportLeagueProviderMappingId'], equals: sportLeagueProviderMappingId } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { status: true, result: true },
    });
    return job === null ? null : { status: job.status, result: job.status === BackgroundJobStatus.SUCCEEDED ? job.result : null };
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

  async queuedRunAtOf(dedupeKeys: readonly string[]): Promise<Map<string, Date>> {
    if (dedupeKeys.length === 0) return new Map();
    const waiting = await this.prisma.backgroundJob.findMany({ where: { dedupeKey: { in: [...dedupeKeys] } }, select: { dedupeKey: true, runAt: true } });
    return new Map(waiting.flatMap(({ dedupeKey, runAt }) => (dedupeKey === null ? [] : [[dedupeKey, runAt] as const])));
  }

  async enqueueReturning(request: BackgroundJobRequest): Promise<BackgroundJob> {
    // A dedupe key a waiting job holds writes no row and answers that job. A worker may claim
    // it, which frees the key, between the insert and the read: then the key is free, and a
    // second insert writes this request's own job.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      // poolmaster-allow-query-in-loop: at most two tries, the second only when a claim freed the key
      const written = await this.prisma.backgroundJob.createManyAndReturn({
        data: [toCreateData(request, this.typeDefinitions)],
        skipDuplicates: true,
        include: { startedBy: { select: STARTED_BY_SELECT } },
      });
      const [row] = written;
      if (row !== undefined) return toBackgroundJob(row, row.startedBy);
      const waiting = request.dedupeKey === undefined
        ? null
        // poolmaster-allow-query-in-loop: at most two tries, as above
        : await this.prisma.backgroundJob.findUnique({ where: { dedupeKey: request.dedupeKey }, include: { startedBy: { select: STARTED_BY_SELECT } } });
      if (waiting) return toBackgroundJob(waiting, waiting.startedBy);
    }
    throw new Error(`A ${request.type} job was neither written nor found waiting`);
  }

  async findActivity(filter: BackgroundJobActivityFilter): Promise<BackgroundJob[]> {
    const rows = await this.prisma.backgroundJob.findMany({
      // A league's activity is its own jobs and its events' jobs, on the (sport_league_id, created_at)
      // and (sport_event_id, created_at) indexes.
      where: {
        ...(filter.sportEventId !== undefined && { sportEventId: filter.sportEventId }),
        ...(filter.sportLeague !== undefined && {
          OR: [
            { sportLeagueId: filter.sportLeague.id },
            { sportEventId: { in: [...filter.sportLeague.sportEventIds] } },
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
    const rows = await this.prisma.backgroundJob.findMany({
      where: {
        AND: [
          {
            ...(filter.sportEventId !== undefined && { sportEventId: filter.sportEventId }),
            ...(filter.sportLeague !== undefined && {
              OR: [
                { sportLeagueId: filter.sportLeague.id },
                { sportEventId: { in: [...filter.sportLeague.sportEventIds] } },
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
    // waits for the next poll, or for the wake its queueing sends. Both reads go by the one due
    // rule (`DueRowClaims`, `jobDueFor`).
    if (!await this.claims.anyBackgroundJobDue(now)) return [];
    return this.prisma.$transaction(async (tx) => {
      // The claim skips rows another task holds: two tasks never claim the same job.
      const due = await this.claims.dueBackgroundJobs(now, limit);
      const tries = due.filter((job) => job.dueFor === 'TRY').map((job) => job.id);
      const closes = due.filter((job) => job.dueFor === 'CLOSE').map((job) => job.id);
      // One write answering the rows claimed for a try. A job waiting on its items is never one.
      const tried = tries.length === 0 ? [] : await tx.backgroundJob.updateManyAndReturn({
        where: { id: { in: tries }, status: { in: [...CLAIM.from] }, OR: [{ step: null }, { step: { not: BackgroundJobStep.ITEMS } }] },
        data: {
          status: CLAIM.to,
          attempts: { increment: 1 },
          startedAt: now,
          leaseUntil,
          dedupeKey: null,
        },
      });
      // The close claim (#4552): one guarded write that takes a job whose items have all ended
      // from waiting on them to its close, leased, as a try of the close.
      const closing = closes.length === 0 ? [] : await tx.backgroundJob.updateManyAndReturn({
        where: { id: { in: closes }, status: BackgroundJobStatus.RUNNING, step: { in: [...CLAIM_CLOSE.from] } },
        data: { step: CLAIM_CLOSE.to, attempts: { increment: 1 }, leaseUntil },
      });
      return [...tried, ...closing]
        .sort((a, b) => a.runAt.getTime() - b.runAt.getTime() || a.createdAt.getTime() - b.createdAt.getTime())
        .map((row) => toBackgroundJob(row));
    });
  }

  async markListed(claim: BackgroundJobClaim, items: readonly JobItemRequest[], now: Date): Promise<boolean> {
    const nothing = items.length === 0;
    const move = nothing ? LISTED_NOTHING : LISTED;
    const { count } = await this.prisma.backgroundJob.updateMany({
      where: { id: claim.id, status: BackgroundJobStatus.RUNNING, attempts: claim.attempts, startedAt: claim.startedAt ?? null, step: { in: [...move.from] } },
      // Listed, the job waits on its items and holds no lease; the close's tries are counted afresh.
      data: { step: move.to, itemCount: items.length, ...(nothing ? {} : { leaseUntil: null, attempts: 0 }) },
    });
    if (count !== 1) return false;
    if (nothing) return true;
    await this.items.saveListed(claim.id, items, now);
    return true;
  }

  async markSucceeded(claim: BackgroundJobClaim, completedAt: Date, outcome: BackgroundJobOutcome): Promise<boolean> {
    return this.markClaimed(claim, SUCCEED, {
      completedAt,
      leaseUntil: null,
      // A success leaves no error from an earlier failed try, retried by the runner or by a root admin (#2432).
      lastError: null,
      changedCount: outcome.changedCount,
      errorType: outcome.heldBack ?? null,
      // An earlier try's item errors go with its error: this try did every item.
      itemErrorCount: 0,
      ...(outcome.result !== undefined && { result: toJsonValue(outcome.result) }),
    });
  }

  async markCompletedWithItemErrors(claim: BackgroundJobClaim, completedAt: Date, outcome: BackgroundJobOutcome & { itemErrorCount: number }): Promise<boolean> {
    return this.markClaimed(claim, COMPLETE_WITH_ITEM_ERRORS, {
      completedAt,
      leaseUntil: null,
      lastError: null,
      changedCount: outcome.changedCount,
      errorType: outcome.heldBack ?? null,
      itemErrorCount: outcome.itemErrorCount,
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
      lastError: truncateError(retry.error, this.limits.errorMaxChars),
      errorType: retry.errorType,
    });
  }

  async markDeferred(claim: BackgroundJobClaim, deferred: { runAt: Date; error: string; errorType: JobErrorType }): Promise<boolean> {
    return this.markClaimed(claim, REQUEUE_TRY, {
      runAt: deferred.runAt,
      leaseUntil: null,
      attempts: { decrement: 1 },
      lastError: truncateError(deferred.error, this.limits.errorMaxChars),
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

  findItemWaits(jobIds: readonly string[], now: Date): Promise<ReadonlyMap<string, Date>> {
    return this.items.findWaits(jobIds, now);
  }

  async deleteClaimed(claim: BackgroundJobClaim): Promise<boolean> {
    const { count } = await this.prisma.backgroundJob.deleteMany({
      where: { id: claim.id, status: BackgroundJobStatus.RUNNING, attempts: claim.attempts, step: claim.step ?? null, startedAt: claim.startedAt ?? null },
    });
    return count === 1;
  }

  async markFailed(claim: BackgroundJobClaim, failed: { error: string; errorType: JobErrorType; completedAt: Date } & BackgroundJobFailedWith): Promise<boolean> {
    return this.markClaimed(claim, FAIL, {
      completedAt: failed.completedAt,
      leaseUntil: null,
      lastError: truncateError(failed.error, this.limits.errorMaxChars),
      errorType: failed.errorType,
      // A try that threw names no items: an earlier try's count goes.
      itemErrorCount: failed.itemErrorCount ?? 0,
      ...(failed.result !== undefined && { result: toJsonValue(failed.result) }),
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

  async requeueFailedItems(jobId: string, now: Date): Promise<JobItemsRequeue> {
    const job = await this.waitOnItemsAgain(jobId, {}, now);
    return job === null ? { outcome: 'NO_FAILED_ITEMS' } : { outcome: 'REQUEUED', job, itemsToRun: await this.items.requeueFailedOf(jobId, now) };
  }

  async requeueFailedItem({ jobId, itemId }: { jobId: string; itemId: string }, now: Date): Promise<JobItemRequeue> {
    const job = await this.waitOnItemsAgain(jobId, { id: itemId }, now);
    if (job !== null) return { outcome: 'REQUEUED', job, itemsToRun: await this.items.requeueFailedOne(itemId, now) };
    return { outcome: await this.items.existsOn(jobId, itemId) ? 'NOT_FAILED' : 'NOT_FOUND' };
  }

  /**
   * The job's half of a retry of its failed items (#4495): one guarded write that puts a finished
   * job holding a FAILED item (`among` the ones asked for) back to waiting on its items. It starts
   * the job's run again, so its close's tries count afresh, and `startedAt` tells them from the
   * tries of the close before (`BackgroundJobClaim`). The write holds the job's row, so a second
   * retry waits for it and then finds the job running. Null when the job was not moved.
   */
  private async waitOnItemsAgain(jobId: string, among: { id?: string }, now: Date): Promise<BackgroundJob | null> {
    const { count } = await this.prisma.backgroundJob.updateMany({
      where: {
        id: jobId,
        status: { in: [...RETRY_FAILED_ITEMS_OF_JOB.from] },
        step: { in: [...WAIT_ON_ITEMS_AGAIN.from] },
        items: { some: { ...among, status: JobItemStatus.FAILED } },
      },
      data: { status: RETRY_FAILED_ITEMS_OF_JOB.to, step: WAIT_ON_ITEMS_AGAIN.to, runAt: now, startedAt: now, attempts: 0, leaseUntil: null, completedAt: null, itemErrorCount: 0 },
    });
    return count === 1 ? this.findJob(jobId) : null;
  }

  async findJob(jobId: string): Promise<BackgroundJob | null> {
    const row = await this.prisma.backgroundJob.findUnique({ where: { id: jobId }, include: { startedBy: { select: STARTED_BY_SELECT } } });
    return row === null ? null : toBackgroundJob(row, row.startedBy);
  }

  countItemsByStatus(jobId: string): Promise<JobItemCounts> {
    return this.items.countByStatus(jobId);
  }

  findItems(jobId: string, statuses: readonly JobItemStatus[]): Promise<JobItem[]> {
    return this.items.findOf(jobId, statuses);
  }

  async closeFailed(jobId: string, close: { closedByUserId: string; now: Date }): Promise<BackgroundJobClose> {
    const { count } = await this.prisma.backgroundJob.updateMany({
      where: { id: jobId, status: { in: [...CLOSE_FAILED_JOB.from] } },
      data: { status: CLOSE_FAILED_JOB.to, closedAt: close.now, closedByUserId: close.closedByUserId },
    });
    const row = await this.prisma.backgroundJob.findUnique({ where: { id: jobId }, include: { startedBy: { select: STARTED_BY_SELECT } } });
    if (row === null) return { outcome: 'NOT_FOUND' };
    return count === 1 ? { outcome: 'CLOSED', job: toBackgroundJob(row, row.startedBy) } : { outcome: 'NOT_FAILED' };
  }

  async findOpenFailedOfTypes(types: readonly BackgroundJobType[]): Promise<BackgroundJob[]> {
    if (types.length === 0) return [];
    const failed = await this.prisma.backgroundJob.findMany({
      where: { status: { in: [...JOB_ENDS_WITH_WORK_UNDONE] }, type: { in: [...types] } },
      include: { startedBy: { select: STARTED_BY_SELECT } },
      orderBy: [{ completedAt: 'desc' }, { id: 'desc' }],
    });
    const done = await this.doneByNewerSuccess(failed);
    return failed.filter((row) => !done.has(row.id)).map((row) => toBackgroundJob(row, row.startedBy));
  }

  async findSubjectsWithOpenFailure(type: BackgroundJobType, subject: { kind: BackgroundJobSubjectKind; ids: readonly string[] }): Promise<ReadonlySet<string>> {
    if (subject.ids.length === 0) return new Set();
    const failed = await this.prisma.backgroundJob.findMany({
      where: { status: { in: [...JOB_ENDS_WITH_WORK_UNDONE] }, type, subjectKind: subject.kind, subjectId: { in: [...subject.ids] } },
      select: { id: true, type: true, subjectKind: true, subjectId: true, completedAt: true },
      orderBy: { id: 'asc' },
    });
    const done = await this.doneByNewerSuccess(failed);
    return new Set(failed.flatMap((row) => (done.has(row.id) || row.subjectId === null ? [] : [row.subjectId])));
  }

  async countOpenFailedOfTypesByScope(types: readonly BackgroundJobType[]): Promise<BackgroundJobScopeCount[]> {
    if (types.length === 0) return [];
    const failed = await this.prisma.backgroundJob.findMany({
      where: { status: { in: [...JOB_ENDS_WITH_WORK_UNDONE] }, type: { in: [...types] } },
      select: { id: true, type: true, subjectKind: true, subjectId: true, completedAt: true, sportLeagueId: true, sportEventId: true },
      orderBy: { id: 'asc' },
    });
    const done = await this.doneByNewerSuccess(failed);
    const counts: BackgroundJobScopeCount[] = [];
    for (const row of failed) {
      if (done.has(row.id)) continue;
      const scope = counts.find((each) => each.sportLeagueId === row.sportLeagueId && each.sportEventId === row.sportEventId);
      if (scope === undefined) counts.push({ sportLeagueId: row.sportLeagueId, sportEventId: row.sportEventId, count: 1 });
      else scope.count += 1;
    }
    return counts;
  }

  async deleteBatchFailedOfTypesBefore(types: readonly BackgroundJobType[], cutoff: Date, limit: number): Promise<number> {
    if (types.length === 0) return 0;
    const batch = await this.prisma.backgroundJob.findMany({
      where: { status: { in: [...JOB_ENDS_WITH_WORK_UNDONE] }, type: { in: [...types] }, completedAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { completedAt: 'asc' },
      take: limit,
    });
    if (batch.length === 0) return 0;
    const { count } = await this.prisma.backgroundJob.deleteMany({ where: { id: { in: batch.map((row) => row.id) } } });
    return count;
  }

  async deletePageDoneFailedBefore(
    types: readonly BackgroundJobType[],
    cutoff: Date,
    limit: number,
    after: BackgroundJobPageCursor | null,
  ): Promise<{ deleted: number; next: BackgroundJobPageCursor | null }> {
    if (types.length === 0) return { deleted: 0, next: null };
    const page = await this.prisma.backgroundJob.findMany({
      where: {
        status: { in: [...JOB_ENDS_WITH_WORK_UNDONE] },
        type: { in: [...types] },
        completedAt: { lt: cutoff },
        ...(after === null ? {} : { OR: [{ completedAt: { gt: after.completedAt } }, { completedAt: after.completedAt, id: { gt: after.id } }] }),
      },
      select: { id: true, type: true, subjectKind: true, subjectId: true, completedAt: true },
      orderBy: [{ completedAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    const last = page.at(-1);
    if (last?.completedAt == null) return { deleted: 0, next: null };
    const next = page.length < limit ? null : { completedAt: last.completedAt, id: last.id };
    const done = await this.doneByNewerSuccess(page);
    if (done.size === 0) return { deleted: 0, next };
    const { count } = await this.prisma.backgroundJob.deleteMany({ where: { id: { in: [...done] }, status: { in: [...JOB_ENDS_WITH_WORK_UNDONE] } } });
    return { deleted: count, next };
  }

  /**
   * The failed jobs among these whose work a newer job of the same type and subject has since done
   * (#3309): one grouped read of the newest success of each subject. A job with no subject is
   * never done this way.
   */
  private async doneByNewerSuccess(failed: ReadonlyArray<Pick<BackgroundJobRow, 'id' | 'type' | 'subjectKind' | 'subjectId' | 'completedAt'>>): Promise<Set<string>> {
    const subjects = failed.flatMap((row) => (row.subjectKind === null || row.subjectId === null ? [] : [{ type: row.type, subjectKind: row.subjectKind, subjectId: row.subjectId }]));
    if (subjects.length === 0) return new Set();
    const newest = await this.prisma.backgroundJob.groupBy({
      by: ['type', 'subjectKind', 'subjectId'],
      where: { status: BackgroundJobStatus.SUCCEEDED, OR: subjects },
      _max: { completedAt: true },
      orderBy: [{ type: 'asc' }, { subjectKind: 'asc' }, { subjectId: 'asc' }],
    });
    return new Set(failed.filter((row) => {
      if (row.subjectKind === null || row.completedAt === null) return false;
      const succeededAt = newest.find((group) => group.type === row.type && group.subjectKind === row.subjectKind && group.subjectId === row.subjectId)?._max.completedAt;
      return succeededAt != null && succeededAt > row.completedAt;
    }).map((row) => row.id));
  }

  /**
   * The one writer of a claimed job (#3160): `move` (a declared move from RUNNING, or none to only
   * renew the lease) and the columns that go with it, only while the job is still RUNNING on the
   * claim's attempt and, for a job with items, at the claim's step: a list try and a close try count
   * their attempts apart, so the attempt alone does not tell them apart (#4552). `startedAt` tells a
   * try from one of the same attempt before a root admin's retry (#4495).
   * Cases:
   * - plain: a job with no steps is written while its claim's attempt holds
   * - step: a job with items is written only while it is at the step the claim was made at
   */
  private async markClaimed(
    claim: BackgroundJobClaim,
    move: BackgroundJobStatusMove<typeof BackgroundJobStatus.QUEUED | typeof BackgroundJobStatus.SUCCEEDED | typeof BackgroundJobStatus.COMPLETED_WITH_ITEM_ERRORS | typeof BackgroundJobStatus.FAILED> | null,
    riders: Omit<WithoutStatus<Prisma.BackgroundJobUpdateManyMutationInput>, 'step'>,
  ): Promise<boolean> {
    const { count } = await this.prisma.backgroundJob.updateMany({
      where: { id: claim.id, status: BackgroundJobStatus.RUNNING, attempts: claim.attempts, step: claim.step ?? null, startedAt: claim.startedAt ?? null },
      data: { ...riders, ...(move === null ? {} : { status: move.to }) },
    });
    return count === 1;
  }

  async deleteBatchCompletedBefore(
    status: typeof BackgroundJobStatus.SUCCEEDED | typeof BackgroundJobStatus.CLOSED,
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

export function truncateError(error: string, maxChars: number): string {
  return error.length <= maxChars ? error : `${error.slice(0, maxChars - 1)}…`;
}

/**
 * The job a row holds. Its starter is read only where it is shown (Activity); elsewhere the job
 * names none.
 */
export function toBackgroundJob(row: BackgroundJobRow, startedBy?: StartedByRow | null): BackgroundJob {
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
    itemErrorCount: row.itemErrorCount,
    ...(row.step !== null && { step: row.step }),
    ...(row.itemCount !== null && { itemCount: row.itemCount }),
    trigger: row.trigger,
    startedAs: row.startedAs,
    startedBy: startedBy ?? undefined,
    startedAt: row.startedAt ?? undefined,
    changedCount: row.changedCount ?? undefined,
    errorType: row.errorType ?? undefined,
    createdAt: row.createdAt,
    completedAt: row.completedAt ?? undefined,
    ...(row.subjectKind !== null && row.subjectId !== null && { subject: { kind: row.subjectKind, id: row.subjectId } }),
    closedAt: row.closedAt ?? undefined,
  };
}

/** A queued job's row. Its first step comes from its type's definition (#4552), a static read, not a query. */
function toCreateData(request: BackgroundJobRequest, definitions: Pick<BackgroundJobTypeDefinitionReader, 'definitionOf'>): Prisma.BackgroundJobCreateManyInput {
  return {
    type: request.type,
    status: BACKGROUND_JOB_INITIAL_STATUS,
    payload: toJsonValue(request.payload),
    ...(request.runAt && { runAt: request.runAt }),
    dedupeKey: request.dedupeKey ?? null,
    // The step a job with items is queued at (#4552), from its type's definition; none for a type with no claimed items.
    step: initialBackgroundJobStep(definitions.definitionOf(request.type)),
    // What its work is about (#3309), from the payload through its type's definition.
    subjectKind: request.subject?.kind ?? null,
    subjectId: request.subject?.id ?? null,
    sportLeagueId: request.sportLeagueId ?? null,
    sportEventId: request.sportEventId ?? null,
    trigger: request.start.trigger,
    startedAs: request.startedAs,
    startedByUserId: 'startedByUserId' in request.start ? request.start.startedByUserId : null,
  };
}
