import { AsyncLocalStorage } from 'node:async_hooks';
import { JobTrigger, type JobStart } from '@poolmaster/shared/domain';

/**
 * What started the work in progress (#1861, #3152), so every background job it queues records it.
 * Each entry point opens one scope and everything under it shares it, however deep the service
 * that queues the job:
 *
 * - a request: ADMIN or COMMISSIONER, the role its route requires, with the signed-in person,
 *   once the gates have run; SYSTEM for upkeep a member's request asks for
 *   (`plugins/request-job-start.ts`);
 * - the provider webhook receiver: WEBHOOK (the same plugin, for a `WEBHOOK_SIGNED` route);
 * - a timed sweep or the sync scheduler: SCHEDULE (`LockedSweep`);
 * - a background job's handler: SYSTEM, for the jobs it queues in turn (`BackgroundJobRunner`).
 *
 * A job queued under none of these has no honest trigger, so queueing it throws
 * (`JobStartMissingError`) rather than guessing one. No caller names a job's start itself.
 *
 * The start says only the entry point. Why one job was queued (a run of its schedule, a person's
 * own request for this work, a follow-up to a change) is a second fact, `startedAs`, stated by the
 * job queue door that builds the request (#4529) and never worked out from the start: a root
 * admin's result entry and their Sync now share a start and differ in it.
 *
 * The scope is an instance, not a module's singleton: the composition root makes the one the app
 * uses and hands it only to those four entry points and, as `current`, to the job queue. Nothing
 * else is given it, so a service or adapter cannot open or change the start its jobs record; one
 * that made a `JobStarts` of its own would open a scope the queue never reads.
 *
 * The scope travels with the async context (`AsyncLocalStorage`): every promise, callback and
 * await begun inside it carries it. Work handed to a timer started outside it, or to a callback
 * a library registered before the scope opened, would run with no scope, and its job would throw.
 */
type JobStartSource = () => JobStart | undefined;

/** A job was queued with no entry point having said what started it. */
export class JobStartMissingError extends Error {
  constructor() {
    super('A background job was queued outside any request, webhook, sweep or job, so nothing says what started it');
    this.name = 'JobStartMissingError';
  }
}

/** The start a timed sweep or scheduler records. */
const SCHEDULE_START: JobStart = { trigger: JobTrigger.SCHEDULE };
/** The start the provider webhook receiver records. */
export const WEBHOOK_START: JobStart = { trigger: JobTrigger.WEBHOOK };
/** The start a job's handler records for the jobs it queues. */
const SYSTEM_START: JobStart = { trigger: JobTrigger.SYSTEM };

/** The app's one job start scope, made by the composition root. */
export class JobStarts {
  private readonly scope = new AsyncLocalStorage<JobStartSource>();

  /** What started the work in progress; throws when no entry point opened a scope that says. */
  current(): JobStart {
    const start = this.scope.getStore()?.();
    if (start === undefined) throw new JobStartMissingError();
    return start;
  }

  /** A sweep's run: the jobs it queues record SCHEDULE. */
  runSweep<T>(work: () => T): T {
    return this.scope.run(() => SCHEDULE_START, work);
  }

  /** A job's handler: the jobs it queues record SYSTEM, never the start of the job that runs. */
  runJobHandler<T>(work: () => T): T {
    return this.scope.run(() => SYSTEM_START, work);
  }

  /**
   * A request: its start is read when a job is queued, as `source` answers then, since the person
   * is known only once the auth guard has run.
   */
  runRequest<T>(source: JobStartSource, work: () => T): T {
    return this.scope.run(source, work);
  }
}
