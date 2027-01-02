/**
 * A job with items (#4552): the handler shape `WithItems`, and the three steps the job runner runs
 * it in. Its **list** answers the set of subjects once and the runner saves each as a `JobItem`;
 * the runner's item slots then claim and run each **item** in a unit of work of its own, with its
 * own tries; and once the last one has ended the runner **closes** the job, writing its end from
 * one grouped count of its own items (`jobEndOfItems`).
 *
 * What an item's handler is handed says what it may do: it answers how many rows it changed, a
 * wait, or jobs to queue, and nothing else. It is handed no way to list items, to write a job's
 * row or to claim anything, so none of that compiles. No handler opens a unit of work.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { BackgroundJobTypeDefinitionReader, ClaimedJobItem, JobItemClaim, JobRunnerDelivery, UnitOfWork } from '@poolmaster/shared/db';
import {
  BackgroundJobStep,
  ItemsEnd,
  JobItemStatus,
  jobEndOfItems,
  type BackgroundJob,
  type BackgroundJobRequest,
  type BackgroundJobType,
  type JobEndOfItems,
  type JobItemRequest,
  type JobStartedAs,
  type JobTrigger,
} from '@poolmaster/shared/domain';
import type { Clock } from '../../core/clock';
import type { JobStarts } from '../../core/job-start';
import { namingUnitsOfWork } from '../../core/unit-of-work';
import { BACKGROUND_JOB_PAYLOADS } from './background-job-payloads';
import { PermanentBackgroundJobError, RunAgainLater } from './background-job-outcome';
import { ClaimSlots } from './claim-slots';
import { ClaimLostError, JobTries, type JobTriesTuning, type TryWords } from './job-tries';

/**
 * A job whose work is a set of subjects (#4552). `BackgroundJobHandlers[T]` is this shape exactly
 * when the type's definition names claimed items (`itemsRun`), so the fact and the build cannot
 * disagree.
 */
export interface WithItems<Payload> {
  /**
   * The job's items, from one read: what each is about and its name, taken from that same read.
   * It runs in the unit of work that saves them, and the set is fixed from then on. A throw fails
   * the try with nothing listed. A job that lists nothing closes at once, Done with nothing changed.
   */
  list: (payload: Payload, context: JobListContext) => Promise<readonly JobItemRequest[]>;
  /** One item's work. */
  item: JobItemHandler<Payload>;
  /**
   * The job's last write, told how its items ended, in the unit of work that writes the job's end.
   * It runs for every job that reaches its close, one that listed nothing included, and may run
   * again if that unit of work fails, so it is safe to run twice. It decides nothing about that end.
   * It is told of its job what the list is, and what the job was started as (#4553).
   */
  close?: (payload: Payload, ended: JobEndOfItems, context: JobCloseContext) => Promise<void>;
}

/**
 * An item's handler: a function, which runs whole in the item's one unit of work and so calls no
 * provider, or a fetch answering its write (`FetchThenWrite`'s two steps, for one item).
 */
export type JobItemHandler<Payload> =
  | ((payload: Payload, item: JobItemRequest, context: JobItemContext) => Promise<JobItemAnswer>)
  | { fetch: (payload: Payload, item: JobItemRequest, context: JobItemContext) => Promise<() => Promise<JobItemAnswer>> };

/** What a job's list step is told about its job. */
export interface JobListContext {
  jobId: string;
  logger?: FastifyBaseLogger;
  /** What started the job (#1861). */
  trigger: JobTrigger;
}

/** What a job's close is told about its job. */
export interface JobCloseContext extends JobListContext {
  /** Whether a person asked for this job by name, a schedule's pass queued it, or other work did (#4529). */
  startedAs: JobStartedAs;
}

/** What an item's handler is told about its try. */
export interface JobItemContext {
  jobId: string;
  itemId: string;
  /** 1 on the first try. */
  attempt: number;
  /** When the job's list saved the item: what a wait with a stated end counts from. */
  listedAt: Date;
  logger?: FastifyBaseLogger;
  /** Holds this try's claim for another lease from now; false means another task has claimed the item, and this try should stop. */
  renewLease: () => Promise<boolean>;
  /** What started the item's job (#1861). */
  trigger: JobTrigger;
}

/** An item that did its work: how many rows it changed. */
export interface JobItemDone {
  changedCount: number;
}

/**
 * What an item answers when what it waits on is not done yet: it runs again at `at`, and the try
 * does not count. Every wait states its end (`endsAt`) and the words it fails with then
 * (`failsWith`), so a wait with no end does not compile. The runner holds the end, not the handler:
 * a wait answered at or past `endsAt` fails the item for good with those words, and a wait never
 * runs later than its end. A job's own wait (`RunAgainLater`) is not an item's answer.
 */
export class JobItemWait {
  constructor(
    /** When the item runs again. */
    readonly at: Date,
    /** What it is still waiting on, for the log. */
    readonly reason: string,
    /** When the wait ends, and what the item then fails with: words a root admin reads. */
    readonly bound: { readonly endsAt: Date; readonly failsWith: string },
  ) {}
}

/** How an item's try ends: done, or waiting on work not done yet (`JobItemWait`), which is no failure and does not count as a try. */
export type JobItemEnd = JobItemDone | JobItemWait;

/**
 * What an item answers when its try queues jobs: the requests, built through a door it was handed,
 * and how the try ends. The runner writes them in the item's unit of work, so a try that fails or
 * loses its claim queues none.
 */
export class JobItemQueues {
  constructor(readonly jobs: readonly BackgroundJobRequest[], readonly end: JobItemEnd) {}
}

/** Everything an item's handler may answer: its count, a wait, or either with jobs to queue. */
export type JobItemAnswer = JobItemEnd | JobItemQueues;

/** An item's try as the shared try mechanism names it: its claim, and what its log lines say of it. */
interface JobItemTry extends JobItemClaim {
  jobId: string;
  name: string;
  type: BackgroundJobType;
}

export interface JobItemStepsOptions {
  /** The delivery port: the job's list and close marks, and its items' claim and marks. */
  jobs: JobRunnerDelivery;
  /** Every job type's handler; a type whose definition names claimed items has a `WithItems`. */
  handlerOf: (type: BackgroundJobType) => WithItems<unknown>;
  backgroundJobTypeDefinitions: Pick<BackgroundJobTypeDefinitionReader, 'definitionOf'>;
  starts: Pick<JobStarts, 'runJobHandler'>;
  unitOfWork: UnitOfWork;
  tuning: JobTriesTuning & { readonly itemConcurrency: number };
  logger?: FastifyBaseLogger;
  now: Clock;
  /** An item ended, so an item slot is free and its job may be due for its close. */
  onItemEnd: () => void;
}

/** The steps of a job with items, run by the job runner: the only code that lists, runs and closes them. */
export class JobItemSteps {
  /** The item slots: apart from the job slots, so a job with many items never takes a slot a job needs. */
  private readonly slots: ClaimSlots<ClaimedJobItem>;
  /** Everything around an item's try: the same piece a job's try calls. */
  private readonly tries: JobTries<JobItemTry>;

  constructor(private readonly options: JobItemStepsOptions) {
    this.tries = new JobTries<JobItemTry>({
      store: options.jobs.items,
      backgroundJobTypeDefinitions: options.backgroundJobTypeDefinitions,
      unitOfWork: options.unitOfWork,
      tuning: options.tuning,
      words: ITEM_TRY_WORDS,
      refsOf: (item) => ({ itemId: item.id, jobId: item.jobId, type: item.type, item: item.name, attempt: item.attempts }),
      logger: options.logger,
      now: options.now,
    });
    this.slots = new ClaimSlots({
      slots: options.tuning.itemConcurrency,
      claim: (free) => this.claimDueItems(free),
      run: (claimed) => this.runInSlot(claimed),
      onEnd: options.onItemEnd,
    });
  }

  /** Whether an item is running on this task. */
  get busy(): boolean {
    return this.slots.busy;
  }

  /** Claims due items into the free item slots. */
  fill(stopping: () => boolean): Promise<void> {
    return this.slots.fill(stopping);
  }

  /**
   * Runs the step a claimed job with items is at: its list, or its close. A throw is a failed try
   * of the job, which the caller records as any job's. `ClaimLostError` means this try no longer
   * held the job, and nothing it wrote is kept.
   */
  async runStep(job: BackgroundJob, payload: unknown): Promise<void> {
    const handler = this.options.handlerOf(job.type);
    if (job.step === BackgroundJobStep.CLOSE) await this.close(job, handler, payload);
    else await this.list(job, handler, payload);
  }

  /**
   * The list step: the handler's list, the item rows, and the job's move to waiting on them, in
   * one unit of work. A list that throws leaves no item and no step change, and the next try lists
   * afresh. A job that lists nothing has nothing to wait on: this same try closes it, so its close
   * runs for every job, with items or none.
   */
  private async list(job: BackgroundJob, handler: WithItems<unknown>, payload: unknown): Promise<void> {
    const { jobs, starts, unitOfWork, logger } = this.options;
    const context: JobListContext = { jobId: job.id, logger, trigger: job.trigger };
    const listed = await unitOfWork.run(async () => {
      const items = await starts.runJobHandler(() => handler.list(payload, context));
      // An item is named by its subject, once: a list naming one twice would save fewer rows than it counts.
      const subjects = new Set(items.map(({ subject }) => JSON.stringify([subject.kind, subject.id, subject.code])));
      if (subjects.size !== items.length) throw new PermanentBackgroundJobError(`The list of job ${job.id} names a subject more than once`);
      if (!await jobs.markListed(job, items, this.options.now())) throw new ClaimLostError();
      return items.length;
    });
    if (listed > 0) {
      logger?.info({ action: 'backgroundJobs.listed', data: { jobId: job.id, type: job.type, items: listed } }, 'Background job listed its items; it waits on them');
      return;
    }
    logger?.info({ action: 'backgroundJobs.listed', data: { jobId: job.id, type: job.type, items: 0 } }, 'Background job listed no items; it closes now');
    // The job is at its close now, and so is this try's claim: a close that throws fails the try at CLOSE.
    const atClose: BackgroundJob = { ...job, step: BackgroundJobStep.CLOSE, itemCount: 0 };
    try {
      await this.close(atClose, handler, payload);
    } catch (err) {
      if (err instanceof ClaimLostError) throw err;
      throw new JobStepFailure(atClose, err);
    }
  }

  /**
   * The close step: one grouped count of the job's items, the handler's close if it has one, and
   * the job's end by the one rule, in one unit of work. An end of Failed is the job's end, not a
   * failed try: each item had its own tries, so nothing queues the job again.
   */
  private async close(job: BackgroundJob, handler: WithItems<unknown>, payload: unknown): Promise<void> {
    const { jobs, starts, unitOfWork, logger } = this.options;
    const { close } = handler;
    const ended = await unitOfWork.run(async () => {
      const items = await jobs.items.endedOf(job.id);
      const open = items.counts[JobItemStatus.QUEUED] + items.counts[JobItemStatus.RUNNING];
      if (open > 0) throw new Error(`Job ${job.id} was claimed for its close with ${String(open)} item(s) still to end`);
      const end = jobEndOfItems(items.counts, items.failedKinds, items.firstFailed);
      if (close !== undefined) await starts.runJobHandler(() => close(payload, end, { jobId: job.id, logger, trigger: job.trigger, startedAs: job.startedAs }));
      const completedAt = this.options.now();
      const held = end.end === ItemsEnd.COMPLETED
        ? await jobs.markSucceeded(job, completedAt, { changedCount: items.changedCount })
        : end.end === ItemsEnd.COMPLETED_WITH_ITEM_ERRORS
          ? await jobs.markCompletedWithItemErrors(job, completedAt, { changedCount: items.changedCount, itemErrorCount: end.itemErrorCount })
          : await jobs.markFailed(job, { error: end.error, errorType: end.errorType, completedAt, itemErrorCount: end.itemErrorCount });
      if (!held) throw new ClaimLostError();
      return end;
    });
    const refs = { jobId: job.id, type: job.type, attempt: job.attempts, items: job.itemCount };
    if (ended.end === ItemsEnd.COMPLETED) {
      logger?.info({ action: 'backgroundJobs.succeeded', data: refs }, 'Background job succeeded: every item was done');
    } else if (ended.end === ItemsEnd.COMPLETED_WITH_ITEM_ERRORS) {
      logger?.warn({ action: 'backgroundJobs.completedWithItemErrors', data: { ...refs, itemErrorCount: ended.itemErrorCount } }, 'Background job completed with item errors; nothing runs it again by itself');
    } else {
      logger?.error({ action: 'backgroundJobs.failed', data: { ...refs, itemErrorCount: ended.itemErrorCount, error: ended.error, errorType: ended.errorType } }, 'Background job failed: not one of its items was done; the job runner will not run it again');
    }
  }

  /** Claims up to `free` due items, each leased from now. */
  private claimDueItems(free: number): Promise<ClaimedJobItem[]> {
    const now = this.options.now();
    return this.options.unitOfWork.run(() => this.options.jobs.items.claimDue({ now, limit: free, leaseUntil: this.tries.leaseFromNow(now) }));
  }

  /** Runs one item in a slot. Every unit of work it opens is named by its job's type and the item, for the report of a slow one. */
  private runInSlot(claimed: ClaimedJobItem): Promise<void> {
    const { item, job } = claimed;
    const name = { entry: 'job' as const, name: job.type, part: item.name, ids: { jobId: job.id, jobItemId: item.id, sportLeagueId: job.sportLeagueId, sportEventId: job.sportEventId } };
    return namingUnitsOfWork(name, () => this.runItem(claimed));
  }

  /**
   * One try of one item. One unit of work holds the item's work, the jobs it queues and its guarded
   * mark; a throw rolls all of it back, and a second unit of work records the failed try, by its
   * job's type and its job's `startedAs` (`JobTries`).
   */
  private async runItem({ item, job }: ClaimedJobItem): Promise<void> {
    const { jobs, starts, unitOfWork, logger } = this.options;
    const tried: JobItemTry = { id: item.id, attempts: item.attempts, startedAt: item.startedAt, jobId: job.id, name: item.name, type: job.type };
    try {
      if (this.tries.leasesKeptLapsing(tried)) {
        // Only a lease that lapsed again and again gets here: each task running the item stopped mid-run.
        if (await this.tries.giveUp(tried)) this.tries.logGivenUp(tried);
        return;
      }
      const parsed = BACKGROUND_JOB_PAYLOADS[job.type].safeParse(job.payload);
      // Its job's list ran on this payload, so only a schema changed since then gets here: no try can fix it.
      if (!parsed.success) throw new PermanentBackgroundJobError(`Invalid payload: ${parsed.error.message}`);
      const handler = this.options.handlerOf(job.type).item;
      const request: JobItemRequest = { subject: item.subject, name: item.name };
      const context: JobItemContext = {
        jobId: job.id,
        itemId: item.id,
        attempt: item.attempts,
        listedAt: item.createdAt,
        logger,
        renewLease: () => this.tries.renewLease(tried),
        trigger: job.trigger,
      };
      const startedAt = this.options.now().getTime();
      // An item that reads a provider fetches first, with no unit of work open; its write is the step that runs in the unit.
      const write = typeof handler === 'function'
        ? () => handler(parsed.data, request, context)
        : await starts.runJobHandler(() => handler.fetch(parsed.data, request, context));
      const end = await unitOfWork.run(async () => {
        const answer = await starts.runJobHandler(write);
        const ended = answer instanceof JobItemQueues ? answer.end : answer;
        // A wait that has reached its stated end fails the item for good, with its words: nothing it wrote or queued stays.
        if (ended instanceof JobItemWait && this.options.now().getTime() >= ended.bound.endsAt.getTime()) throw new PermanentBackgroundJobError(ended.bound.failsWith);
        if (answer instanceof JobItemQueues && answer.jobs.length > 0) await jobs.enqueueAll(answer.jobs);
        const held = ended instanceof JobItemWait
          // It looks again at its time, and never later than its wait's end.
          ? await this.tries.waiting(tried, new RunAgainLater(new Date(Math.min(ended.at.getTime(), ended.bound.endsAt.getTime())), ended.reason))
          : await jobs.items.markSucceeded(tried, this.options.now(), { changedCount: ended.changedCount });
        if (!held) throw new ClaimLostError();
        return ended;
      });
      if (end instanceof JobItemWait) {
        this.tries.logWaiting(tried, new RunAgainLater(end.at, end.reason));
        return;
      }
      logger?.info({ action: 'backgroundJobs.item.succeeded', data: { itemId: item.id, jobId: job.id, type: job.type, item: item.name, attempt: item.attempts, durationMs: this.options.now().getTime() - startedAt } }, 'Job item succeeded');
    } catch (err) {
      if (err instanceof ClaimLostError) {
        this.tries.lostClaim(tried);
        return;
      }
      await this.tries.recordFailure(tried, job, err);
    }
  }
}

/**
 * A step that threw after its try moved the job to another step (a job that listed nothing closes
 * in the same try): the failure is recorded against the claim as it stands now, which `job` is.
 */
export class JobStepFailure extends Error {
  constructor(readonly job: BackgroundJob, override readonly cause: unknown) {
    super('A job step failed after its try moved the job on');
  }
}

/** An item's try in the job runner's words (`JobTries`). */
const ITEM_TRY_WORDS: TryWords = {
  gaveUpError: 'Gave up: every lease on this item lapsed',
  abandoned: { action: 'backgroundJobs.item.abandoned', message: 'Gave up on a job item whose leases kept lapsing' },
  claimLost: { action: 'backgroundJobs.item.claimLost', message: 'A job item outran its lease and was claimed again; this try\'s outcome was not recorded' },
  recordFailure: { action: 'backgroundJobs.item.recordFailure', message: 'Could not record a job item failure' },
  deferred: { action: 'backgroundJobs.item.deferred', message: 'Job item was turned away for now; it will run again then, and the try does not count' },
  retry: { action: 'backgroundJobs.item.retry', message: 'Job item failed; it will be tried again' },
  failed: { action: 'backgroundJobs.item.failed', message: 'Job item failed; nothing runs it again by itself' },
  waiting: { action: 'backgroundJobs.item.waiting', message: 'Job item is not done yet; it will run again then, and the try does not count' },
};
