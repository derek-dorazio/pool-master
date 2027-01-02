/**
 * The background job table (#1439): durable work a request hands off, claimed by any server task.
 */

import type {
  BackgroundJob,
  BackgroundJobActivityFilter,
  BackgroundJobAttention,
  BackgroundJobOutcome,
  BackgroundJobResult,
  BackgroundJobRequest,
  BackgroundJobStatus,
  BackgroundJobSubjectKind,
  BackgroundJobType,
  FirstFailedJobItem,
  JobErrorType,
  JobItem,
  JobItemCounts,
  JobItemRequest,
  JobItemStatus,
} from '../domain';

/** How many jobs are on one scope: a sport league's own jobs, or an event's, or neither (#1881, #3309). */
export type BackgroundJobScopeCount = {
  sportLeagueId: string | null;
  sportEventId: string | null;
  count: number;
};

/**
 * What names one try of anything claimed and tried, a job or a job's item: which it is, the attempt
 * the claim counted and when it started, as the claim's own write answered it (#4495). The start is
 * only ever compared for equality: it tells a try from one of the same attempt before a root
 * admin's retry, which counts tries afresh.
 */
export type TryClaim = Pick<BackgroundJob, 'id' | 'attempts' | 'startedAt'>;

/**
 * One claim of a job: the job, the attempt the claim counted, the step it was claimed at (#4552)
 * and when the run it belongs to started (#4495). A job's list and its close count their tries
 * apart, so an attempt number is unique only within a step; and a root admin's retry counts them
 * from the start again, so the step and attempt are unique only within a run. Every write fenced to
 * a claim checks all four: a list try that outlived its lease can never end the job's close, and a
 * try from before a retry can never end a try made after it.
 */
export type BackgroundJobClaim = TryClaim & Pick<BackgroundJob, 'step'>;

/** One claim of a job item. Its try always started: only a claim starts one. */
export type JobItemClaim = Required<TryClaim>;

/** A claimed item with the job it is an item of: the job's type, payload and start say how it runs and who tries it again. */
export interface ClaimedJobItem {
  item: JobItem & JobItemClaim;
  job: BackgroundJob;
}

/** How a job's items stand, as its close reads them: one grouped count, and the first failed item when any failed. */
export interface JobItemsEnded {
  counts: JobItemCounts;
  /** The rows its SUCCEEDED items changed, summed. */
  changedCount: number;
  /** The error type of each FAILED item's last try. */
  failedKinds: JobErrorType[];
  /** The first item to fail, for the job's own error text; null when none failed. */
  firstFailed: FirstFailedJobItem | null;
}

/** What a root admin's close of a job that failed, or finished with item errors, did (#3309, #4495). */
export type BackgroundJobClose =
  | { outcome: 'CLOSED'; job: BackgroundJob }
  | { outcome: 'NOT_FAILED' }
  | { outcome: 'NOT_FOUND' };

/** Where a page of the nightly cleanup's failed jobs ends: the next page starts after it. */
export interface BackgroundJobPageCursor {
  completedAt: Date;
  id: string;
}

/** What a retry of a FAILED job did (#2432). */
export type BackgroundJobRequeue =
  | { outcome: 'REQUEUED'; job: BackgroundJob }
  | { outcome: 'NOT_FAILED' }
  | { outcome: 'NOT_FOUND' };

/** What a retry of a job's failed items did (#4495): the job, waiting on `itemsToRun` of them again, or nothing. */
export type JobItemsRequeue =
  | { outcome: 'REQUEUED'; job: BackgroundJob; itemsToRun: number }
  | { outcome: 'NO_FAILED_ITEMS' };

/** What a retry of one failed item did (#4495). */
export type JobItemRequeue =
  | { outcome: 'REQUEUED'; job: BackgroundJob; itemsToRun: number }
  | { outcome: 'NOT_FAILED' }
  | { outcome: 'NOT_FOUND' };

/**
 * The two ports of the job table (#4552). Application code is handed the **record port**
 * (`BackgroundJobRepository`): ask for a job, and read jobs for Activity, Findings and Retry. It
 * has no method that claims, leases or ends a try. The job runner alone is handed the **delivery
 * port** (`BackgroundJobDelivery`): claim what is due, hold and renew a lease, record how a try
 * ended. The composition root hands the delivery port to nothing else, so a service or a handler
 * that tries to claim or end a job does not compile. One adapter implements both for now; a
 * different queue would replace the delivery port only, and the rows stay the record.
 */

/**
 * What ends one try, for anything claimed and tried: a job, and a job's item. The one mechanism
 * around a try (`JobTries`) writes through it, so a job and an item are retried, deferred, left
 * waiting and failed by the same code.
 */
export interface TryDelivery<Claim extends TryClaim> {
  /*
   * Each mark is fenced to the claim that ran the try: it writes only while the job is still
   * RUNNING on that attempt, and resolves to whether it did. A try that outran its lease was
   * claimed again elsewhere, so its late mark writes nothing over the newer attempt's.
   */
  /**
   * Holds a long try's claim until `leaseUntil` (#1819), so no other task claims the job while
   * it is still working; false when the claim is no longer this try's.
   */
  renewLease(claim: Claim, leaseUntil: Date): Promise<boolean>;
  /** Back to QUEUED, due at `runAt`, keeping the error of the try that failed and its type (#1861). */
  markRetry(claim: Claim, retry: { runAt: Date; error: string; errorType: JobErrorType }): Promise<boolean>;
  /**
   * Back to QUEUED, due at `runAt`, with the try handed back (league model slice 1c): the attempt
   * the claim counted is taken off again, so a try a provider's rate limit ended never counts
   * toward the job's attempts. Keeps the try's error and its type.
   */
  markDeferred(claim: Claim, deferred: { runAt: Date; error: string; errorType: JobErrorType }): Promise<boolean>;
  /**
   * Back to QUEUED, due at `runAt`, with the try handed back and no error (18.B): its handler is
   * waiting on work not done yet, which is no failure.
   */
  markWaiting(claim: Claim, waiting: { runAt: Date }): Promise<boolean>;
  /**
   * FAILED at `completedAt`, with its error and its type (#1861). A job that failed because not one
   * of its items was done (#4476) keeps them on its result, with how many.
   */
  markFailed(claim: Claim, failed: { error: string; errorType: JobErrorType; completedAt: Date }): Promise<boolean>;
}

/** What a job that failed because not one of its items was done keeps with its failure (#4476). */
export interface BackgroundJobFailedWith {
  result?: BackgroundJobResult;
  itemErrorCount?: number;
}

/**
 * The delivery port of job items (#4552): what the job runner's item slots, and nothing else, are
 * handed, through the job delivery port (`BackgroundJobDelivery.items`). An item's try ends through
 * `TryDelivery`, as a job's does. It has no method that writes a job's row or lists items: only the
 * job's own list step saves items (`BackgroundJobDelivery.markListed`), and only the job's close
 * writes the job's end.
 */
export interface JobItemDelivery extends TryDelivery<JobItemClaim> {
  /**
   * Claims up to `limit` due items of any job, earliest due first: queued ones whose run time has
   * come, and running ones whose lease ended (their task stopped mid-run). Each becomes RUNNING
   * with one more attempt, started at `now`, leased until `leaseUntil`, and is answered with its
   * job. Rows another task holds are passed over, so two tasks never claim one item. A fixed
   * number of statements however many are claimed.
   * Due: a queued item's run time, or a running item's lease end, has come: an item slot claims it.
   * Cases:
   * - due: a queued item whose time has come, and a running one whose lease ended, are claimed earliest first up to the limit
   * - leaves-others: an item queued for later, one still leased, and a finished one are not claimed
   */
  claimDue(claim: { now: Date; limit: number; leaseUntil: Date }): Promise<ClaimedJobItem[]>;
  /** SUCCEEDED at `completedAt` with how many rows it changed; an earlier try's error goes. Fenced to the claim, as every mark is. */
  markSucceeded(claim: JobItemClaim, completedAt: Date, done: { changedCount: number }): Promise<boolean>;
  /**
   * How the job's items stand, for its close: one grouped count by status, what the done ones
   * changed, each failed one's error type, and the first to fail when any did (one more read,
   * only then). The job runner calls it at the close and nothing else does: no reader works a
   * job's end out from its items.
   * Cases:
   * - counts: each of the job's items is counted in its status, with the done ones' changes summed
   * - leaves-others: another job's items are not counted
   * Don't use for: how a job ended. Use the job's status.
   */
  endedOf(jobId: string): Promise<JobItemsEnded>;
}

/** The delivery port of jobs (#4552): what the job runner, and nothing else, is handed. */
export interface BackgroundJobDelivery extends TryDelivery<BackgroundJobClaim> {
  /** The delivery port of the jobs' items: the item slots' claim and each item try's end. */
  readonly items: JobItemDelivery;
  /**
   * The end of a job's list step (#4552), fenced to the claim that ran it: saves its items, each
   * QUEUED and due at `now`, and moves the job to step ITEMS with how many there are, no lease
   * and its attempts reset, so it waits on its items and the close's tries are its own. With no
   * items it moves the job to step CLOSE, still claimed, for the caller to end at once. An item
   * the job already holds is not written again: the set is fixed once listed. False, writing
   * nothing, when this try no longer holds the claim.
   * Cases:
   * - items: the items are saved and the job waits on them at step ITEMS, with no lease
   * - none: nothing is saved and the job moves to step CLOSE, still claimed
   * - leaves-others: another job and its items are not touched
   */
  markListed(claim: BackgroundJobClaim, items: readonly JobItemRequest[], now: Date): Promise<boolean>;
  /** As `TryDelivery.markFailed`, and what a job that failed because not one of its items was done keeps with it. */
  markFailed(claim: BackgroundJobClaim, failed: { error: string; errorType: JobErrorType; completedAt: Date } & BackgroundJobFailedWith): Promise<boolean>;
  /**
   * Claims up to `limit` due jobs, earliest due first: queued ones whose run time has come, and
   * running ones whose lease ended (their task stopped mid-run). Each becomes RUNNING with one
   * more attempt, started at `now` (#1861), leased until `leaseUntil`, and loses its dedupe key for good (a retry has none). Rows another task holds
   * are passed over, so two tasks never claim one job.
   *
   * A job waiting on its items (step ITEMS) holds no lease and is never claimed for a try. Once
   * none of its items is QUEUED or RUNNING it is due for its close (#4552): the same claim takes
   * it, in one guarded statement that sets its step to CLOSE with a lease and one more attempt,
   * so two tasks never close one job. What a job is due for is one rule (`DueRowClaims`, `jobDueFor`).
   * Due: a queued job's run time, or a running job's lease end, has come, or the last of its items ended: the runner claims it.
   */
  claimDue(claim: { now: Date; limit: number; leaseUntil: Date }): Promise<BackgroundJob[]>;
  /**
   * SUCCEEDED at `completedAt`, with what its handler reported it did (#1819, #1861): the rows it
   * changed, a hold, and its result. An earlier try's error type goes unless the outcome is a hold.
   */
  markSucceeded(claim: BackgroundJobClaim, completedAt: Date, outcome: BackgroundJobOutcome): Promise<boolean>;
  /**
   * COMPLETED_WITH_ITEM_ERRORS at `completedAt` (#4476): the handler finished, some of its items
   * were done and `itemErrorCount` were not, each kept on its result, or as its own row for a job
   * whose items are claimed (#4552), which keeps no list. Called only by the job runner,
   * when `endOfItems` says so: nothing else decides this end. A job that reads a feed keeps no
   * count here (0): its sync run's `errorCount` is that (#4494). Otherwise as `markSucceeded`.
   */
  markCompletedWithItemErrors(claim: BackgroundJobClaim, completedAt: Date, outcome: BackgroundJobOutcome & { itemErrorCount: number }): Promise<boolean>;
  /**
   * Deletes the job its try ran, leaving no row (#1865): for a try that did nothing worth showing
   * in Activity, such as a release check that held an event for the same reason as before.
   * Cases:
   * - plain: a job with no steps is deleted while its claim holds
   * - step: a job with items is deleted only while it is at the step the claim was made at
   */
  deleteClaimed(claim: BackgroundJobClaim): Promise<boolean>;
}

/**
 * What the job runner is handed (#4552): the delivery port, and the record port's one method it
 * writes a handler's answered jobs with, in the unit of work of the try that answered them.
 */
export type JobRunnerDelivery = BackgroundJobDelivery & Pick<BackgroundJobRepository, 'enqueueAll'>;

/** The record port of jobs (#4552): what application code is handed. No method claims, leases or ends a try. */
export interface BackgroundJobRepository {
  /**
   * For each of these jobs whose items are all waiting at `now`, when the earliest of them is due
   * to look again (#4552): a job with a queued item, none running and none due yet. A job with an
   * item running or already due, or with no item still to end, is not in the answer. Worked out
   * at read time, never stored. For the Activity row of a running job, which says that nothing is
   * working on it now and when that ends; any other read of a job that states the same fact
   * calls this. One grouped read however many jobs.
   * Cases:
   * - waiting: a job whose open items are all queued for later answers the earliest of their run times
   * - leaves-others: a job with an item running, one with an item already due, one whose items have all ended, one with no items, and a job not asked for, are not in it
   *
   * Don't use for: what is due to run (the runner's claim), or how a job ended (its status).
   */
  findItemWaits(jobIds: readonly string[], now: Date): Promise<ReadonlyMap<string, Date>>;
  /**
   * Queues jobs in one write, each unless a job waiting for its first try holds its dedupe key;
   * resolves to how many were written. It writes in the unit of work that is open, so an adapter of
   * another owner that is handed it (`composition/owners.ts`) queues a job with the change that
   * caused it: both commit or neither does.
   */
  enqueueAll(requests: readonly BackgroundJobRequest[]): Promise<number>;
  /**
   * Queues one job and answers it, for a caller that shows the job it queued (an admin's Sync
   * now, #1819). When a job waiting for its first try holds the dedupe key, answers that job.
   */
  enqueueReturning(request: BackgroundJobRequest): Promise<BackgroundJob>;
  /**
   * Whether a queued provider sync (`providerSyncJobTypes`), of any provider, is due by
   * `now` (#2029, #3383): one read. A box score backfill for ratings gives way while one is.
   * Due: a queued job's run time has come.
   * Don't use for: one event's job of a named type (`hasActiveJob`).
   */
  hasDueProviderSync(now: Date): Promise<boolean>;
  /**
   * The league's newest re-map onto one of its provider mappings (#2032): its status and what it
   * answered, null until it SUCCEEDED; null when none was queued. One read.
   * Called by: `ProviderRemapRows`, for a provider change that waits on it.
   * Don't use for: what runs or waits now (`findActivity`).
   */
  findLatestRemap(sportLeagueId: string, sportLeagueProviderMappingId: string): Promise<{ status: BackgroundJobStatus; result: unknown } | null>;
  /**
   * Whether a job of `type` about this event runs, or is queued due by `now` (#2927): one read.
   * Due: a queued job's run time has come: a sweep queues no second job while one runs or is due.
   * Don't use for: whether any provider sync is due (`hasDueProviderSync`).
   */
  hasActiveJob(input: { type: BackgroundJobType; sportEventId: string; now: Date }): Promise<boolean>;
  /**
   * When the job waiting for its first try under each of `dedupeKeys` is due (#3346, #3088), by
   * key: one read however many keys. A key no job waits under is absent. Only a waiting job holds
   * its key, so a claimed or finished one is never it. Due: the waiting job's run time, as queued.
   */
  queuedRunAtOf(dedupeKeys: readonly string[]): Promise<Map<string, Date>>;
  /**
   * A root admin's retry of a FAILED job (#2432): back to QUEUED, due at `now`, with its attempts
   * reset and its lease and finish time cleared. Its payload, trigger and starter are untouched,
   * and its last error and its type stay until the next try. Writes only while the job is FAILED,
   * so two retries requeue it once. Answers the requeued job (with its starter, as Activity reads
   * it), NOT_FAILED for a job in any other status, or NOT_FOUND.
   */
  requeueFailed(jobId: string, now: Date): Promise<BackgroundJobRequeue>;
  /**
   * A root admin's retry of a job's failed items (#4495), on the same job: each FAILED item is
   * QUEUED again, due at `now` with its tries reset, and the job is RUNNING at step ITEMS from `now`,
   * so it waits on them and closes again. No item is added or dropped, and one that is done is not
   * touched. Writes only while the job FAILED or ended COMPLETED_WITH_ITEM_ERRORS and holds a failed
   * item, so two retries queue each item once. NO_FAILED_ITEMS, writing nothing, for any other job.
   * It writes two tables, in the caller's unit of work.
   * Don't use for: a job with no failed item (`requeueFailed`), or one item (`requeueFailedItem`).
   */
  requeueFailedItems(jobId: string, now: Date): Promise<JobItemsRequeue>;
  /**
   * A root admin's retry of one failed item (#4495), as `requeueFailedItems` but for that item
   * alone: the job's other failed items stay failed. NOT_FAILED for an item in another status, or
   * whose job is running or closed; NOT_FOUND when the job has no such item.
   */
  requeueFailedItem(item: { jobId: string; itemId: string }, now: Date): Promise<JobItemRequeue>;
  /**
   * One job by its id, with its starter (#4495): what a root admin opens. Null when there is none.
   * Don't use for: the Activity grid (`findActivity`), or its items (`findItems`).
   */
  findJob(jobId: string): Promise<BackgroundJob | null>;
  /**
   * How many of a job's items are in each status (#4495): one grouped count, for a root admin who
   * opened the job. Don't use for: how the job ended, which is its status.
   * Cases:
   * - counts: each of the job's items is counted in its status
   * - leaves-others: another job's items are not counted
   */
  countItemsByStatus(jobId: string): Promise<JobItemCounts>;
  /**
   * A job's items in these statuses (#4495), failed first, then done, running and waiting,
   * each by name: one read, for a root admin who opened the job.
   * Cases:
   * - statuses: the job's items in a listed status, in that order
   * - leaves-others: another job's items, and this one's in another status, are not in it
   */
  findItems(jobId: string, statuses: readonly JobItemStatus[]): Promise<JobItem[]>;
  /**
   * A root admin's close of a job that FAILED, or ended COMPLETED_WITH_ITEM_ERRORS (#4495), without
   * running it again (#3309): CLOSED, with who closed it and when; its items stay as they ended.
   * Writes only while the job is in one of those, so two closes close it once, and a close
   * after a retry closes nothing. Answers the closed job (with its starter, as Activity reads it),
   * NOT_FAILED for a job in any other status, or NOT_FOUND.
   */
  closeFailed(jobId: string, close: { closedByUserId: string; now: Date }): Promise<BackgroundJobClose>;
  /**
   * The jobs of these types that ended with work undone (`JOB_ENDS_WITH_WORK_UNDONE`: FAILED, or
   * COMPLETED_WITH_ITEM_ERRORS, #4495) and are still open (#3309), most recently ended first, each with its
   * starter: those no newer job of the same type and subject (`BackgroundJob.subject`, from its typed
   * payload) has since done. A job whose type names no subject stays open until it is run again or
   * closed. Two reads however many: the
   * failed jobs, then the newest success (SUCCEEDED) of each of their subjects. None for no types.
   * Cases:
   * - open: a failed job of a listed type with no newer success of its subject is in it
   * - item-errors: so is one that finished with item errors
   * - leaves-others: a job of another type or status, one a newer success of its subject did, and one whose subject's success is older, are judged apart
   *
   * Don't use for: the Activity grid (`findActivity`, `findAttentionActivity`), or how many are
   * open per scope, the Findings count (`countOpenFailedOfTypesByScope`).
   */
  findOpenFailedOfTypes(types: readonly BackgroundJobType[]): Promise<BackgroundJob[]>;
  /**
   * Which of these subjects have a job of the type that ended with work undone still open, by subject id, judged as
   * `findOpenFailedOfTypes` judges one: what a check of those subjects leaves to the failed job's own
   * place on Findings. Two reads however many. None for no subjects.
   * Don't use for: the failed jobs themselves (`findOpenFailedOfTypes`).
   * Cases:
   * - open: a named subject with a failed job of the type and no newer success is in it
   * - item-errors: so is one whose job finished with item errors
   * - leaves-others: a subject not named, a job of another type or status, and one a newer success did, are not
   */
  findSubjectsWithOpenFailure(type: BackgroundJobType, subject: { kind: BackgroundJobSubjectKind; ids: readonly string[] }): Promise<ReadonlySet<string>>;
  /**
   * How many jobs of these types that ended with work undone are still open (#3309), as `findOpenFailedOfTypes` judges
   * them, per scope (the league and event the job names): what the Findings count reads, without
   * reading the jobs whole. Two reads however many. None for no types.
   * Cases:
   * - open: a failed job of a listed type with no newer success of its subject is counted in its scope
   * - item-errors: so is one that finished with item errors
   * - leaves-others: a job of another type or status, and one a newer success of its subject did, are not counted
   *
   * Don't use for: the failed jobs themselves (`findOpenFailedOfTypes`), or the failure alert's
   * count of one error type (`countByScope`).
   */
  countOpenFailedOfTypesByScope(types: readonly BackgroundJobType[]): Promise<BackgroundJobScopeCount[]>;
  /**
   * Deletes up to `limit` jobs in `status` (SUCCEEDED or CLOSED) completed before `cutoff`;
   * returns how many. One batch per call.
   * Due: retention: a finished job completed before the kept window is deleted.
   */
  deleteBatchCompletedBefore(
    status: typeof BackgroundJobStatus.SUCCEEDED | typeof BackgroundJobStatus.CLOSED,
    cutoff: Date,
    limit: number,
  ): Promise<number>;
  /**
   * Deletes up to `limit` jobs of these types that ended with work undone (FAILED, or with item
   * errors) before `cutoff` (#3309, #4495): the types whose next run replaces them. Returns how many. One batch per call.
   * Due: retention: a failed job completed before the kept window is deleted.
   */
  deleteBatchFailedOfTypesBefore(types: readonly BackgroundJobType[], cutoff: Date, limit: number): Promise<number>;
  /**
   * One page, after `after`, of jobs of these types that ended with work undone (FAILED, or with
   * item errors) before `cutoff`, deleting those
   * no longer open (#3309): a newer job of the same type and subject has since done their work. An
   * open one is kept however old, so a failure that needs a root admin never leaves Findings by age.
   * `next` is where the next page starts; null after the last.
   * Due: retention: a failed job completed before the kept window and since done is deleted.
   * Cases:
   * - first-page: no `after`, the page starts at the oldest failure
   * - after-cursor: the page starts after the failure `after` names, by when it failed and then its id
   */
  deletePageDoneFailedBefore(
    types: readonly BackgroundJobType[],
    cutoff: Date,
    limit: number,
    after: BackgroundJobPageCursor | null,
  ): Promise<{ deleted: number; next: BackgroundJobPageCursor | null }>;
  /**
   * Activity (#1819): the jobs created inside the filter's window that match it, newest first,
   * in a fixed number of reads however many there are, each with the person who started it
   * (#1861). Nothing pages it; the grid filters by kind and status itself (Derek 11-18).
   * Cases:
   * - window-only: every job created inside the window, whatever its scope, and none outside it
   * - by-event: only the event's own jobs
   * - by-league: the league's own jobs and its events' jobs, not another league's
   * - league-without-events: a league with no events, by its own jobs alone
   * Due: the window the root admin's Activity grid asks for, by when each job was created.
   * Don't use for: Activity's default view (`findAttentionActivity`), or the failed jobs a finding
   * lists (`findOpenFailedOfTypes`).
   */
  findActivity(filter: BackgroundJobActivityFilter): Promise<BackgroundJob[]>;
  /**
   * Activity's default read (#3297): `findActivity`'s jobs narrowed to those a root admin acts on,
   * a job in any one of the attention lists (its status, its type or its trigger), newest first,
   * in the same reads.
   * Cases:
   * - failed: a FAILED job of any type and trigger is in it
   * - by-type: a job of a listed type that did not fail and no person started is in it
   * - by-trigger: a job a listed trigger started is in it, whatever its type
   * - none-of-them: a job that matches no list is left out, as is one outside the window or scope
   * - window-only: with no scope, every matching job inside the window, whatever its league or event
   * - by-league: the league's own matching jobs and its events', not another league's
   * - league-without-events: a league with no events, by its own matching jobs alone
   * Due: the window the root admin's Activity grid asks for, by when each job was created.
   * Don't use for: the whole window (`findActivity`), or the failed jobs a finding lists
   * (`findOpenFailedOfTypes`).
   */
  findAttentionActivity(filter: BackgroundJobActivityFilter, attention: BackgroundJobAttention): Promise<BackgroundJob[]>;
  /**
   * The jobs whose latest try hit `errorType` since `since` (#1881), counted per scope in one
   * grouped read: those that ended FAILED on it (by completion time), and those waiting to retry
   * after it (by when that try started). A job that later succeeded no longer counts.
   * Due: the window the failure alert counts over, since the caller's time.
   * Don't use for: the Findings count of open failed jobs (`countOpenFailedOfTypesByScope`).
   */
  countByScope(filter: { errorType: JobErrorType; since: Date }): Promise<BackgroundJobScopeCount[]>;
  /**
   * When each subject's latest job of `type` due by `dueBy` was due (#2009): its `runAt`, whatever
   * its status, by the sport league's or the event's id (`by`), in one grouped read. A job due
   * later (a follow-up queued for the future) is not counted, so it never holds back the schedule.
   * A subject with no such job kept is left out. The sync tick paces each sync by it, so no server
   * task remembers it.
   * Due: a job due by the tick's time: the sync tick paces each sync by its latest.
   */
  findLatestRunAt(filter: { type: BackgroundJobType; by: 'sportLeagueId' | 'sportEventId'; ids: readonly string[]; dueBy: Date }): Promise<Map<string, Date>>;
}
