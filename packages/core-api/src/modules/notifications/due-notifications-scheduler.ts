/**
 * The emails that come due on the clock rather than on an action (#845): entry reminders, live
 * standings, commissioner digests and the rest. Each kind sweeps on a timer of its own, behind a
 * job lock of its own, so a slow kind (a Monday morning's digests across every league) never
 * holds up another, nor the event lifecycle sweep that puts contests live. Their sweeps are
 * staggered within each interval so they don't all reach the database on the same tick.
 *
 * Every server task that runs the background work starts one of these per kind, and each kind's
 * sweep runs on one of them (#1159): the task holding that kind's lock. The outbox's idempotency
 * key keeps a second sweep, or a second task, from sending an email twice.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { UnitOfWork } from '@poolmaster/shared/db';
import { JobLockKey, type JobLock } from '../../core/job-lock';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';

/**
 * One kind's sweep: each run finds what is due and queues the jobs that act on it, and writes
 * nothing else (#3415). Its root builds it from its due reads and the job starter only; the job's
 * handler, which sends, is built apart for the runner.
 */
export interface DueNotifications {
  queueDue(now: Date): Promise<void>;
}

/** Each kind of email that comes due on the clock; a kind's sweep takes its lock by this name. */
export const DueNotificationKind = {
  ENTRY_REMINDERS: 'ENTRY_REMINDERS',
  COMMISSIONER_NOTICES: 'COMMISSIONER_NOTICES',
  DRAFT_EVENT_NOTICES: 'DRAFT_EVENT_NOTICES',
  MEMBER_JOINED_NOTICES: 'MEMBER_JOINED_NOTICES',
  PLAN_PREVIEW_NOTICES: 'PLAN_PREVIEW_NOTICES',
  DRAW_RECEIPTS: 'DRAW_RECEIPTS',
} as const;
export type DueNotificationKind = (typeof DueNotificationKind)[keyof typeof DueNotificationKind];

/** One kind's notifications, with the kind they sweep as. */
export interface NamedDueNotifications {
  kind: DueNotificationKind;
  notifications: DueNotifications;
}

/** As often as the event lifecycle sweep, which the kinds once ran inside. */
export const DUE_NOTIFICATIONS_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

/**
 * How far apart the kinds' sweeps fall within each interval. Started together, every kind would
 * otherwise sweep on the same tick as the others and the lifecycle sweep, all sharing one task's
 * connection pool.
 */
export const DUE_NOTIFICATIONS_STAGGER_MS = 30 * 1000;

/** The job lock each kind's sweep holds. */
const DUE_NOTIFICATIONS_LOCK_KEYS: Readonly<Record<DueNotificationKind, JobLockKey>> = {
  ENTRY_REMINDERS: JobLockKey.NOTIFICATIONS_DUE_ENTRY_REMINDERS,
  COMMISSIONER_NOTICES: JobLockKey.NOTIFICATIONS_DUE_COMMISSIONER_NOTICES,
  DRAFT_EVENT_NOTICES: JobLockKey.NOTIFICATIONS_DUE_DRAFT_EVENT_NOTICES,
  MEMBER_JOINED_NOTICES: JobLockKey.NOTIFICATIONS_DUE_MEMBER_JOINED_NOTICES,
  PLAN_PREVIEW_NOTICES: JobLockKey.NOTIFICATIONS_DUE_PLAN_PREVIEW_NOTICES,
  DRAW_RECEIPTS: JobLockKey.NOTIFICATIONS_DUE_DRAW_RECEIPTS,
};

export interface DueNotificationsSchedulerOptions extends NamedDueNotifications {
  /** Keeps the kind's sweep to one server task. */
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now: Clock;
  intervalMs?: number;
  /** How long after `start` the kind first sweeps; a full interval unless staggered. */
  firstSweepAfterMs?: number;
}

export class DueNotificationsScheduler {
  private readonly sweep: Sweep;

  constructor(options: DueNotificationsSchedulerOptions) {
    const now = options.now;
    const intervalMs = options.intervalMs ?? DUE_NOTIFICATIONS_SWEEP_INTERVAL_MS;
    this.sweep = options.sweeps({
      lockKey: DUE_NOTIFICATIONS_LOCK_KEYS[options.kind],
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs,
      firstRunAfterMs: options.firstSweepAfterMs,
      label: `${options.kind} notifications sweep`,
      logger: options.logger,
    }, () => options.notifications.queueDue(now()));
  }

  /**
   * Starts this server task's sweep for one kind of email that comes due on the clock. Called at
   * server start.
   */
  start(): void {
    this.sweep.start();
  }

  /** Ends that kind's sweep on this server task, for shutdown. */
  stop(): void {
    this.sweep.stop();
  }

}

/**
 * One scheduler per kind, their sweeps spread `DUE_NOTIFICATIONS_STAGGER_MS` apart within each
 * interval and all after the lifecycle sweep's, which comes at the interval itself.
 */
export function staggeredDueNotificationsSchedulers(
  kinds: readonly NamedDueNotifications[],
  options: { jobLock: JobLock; sweeps: SweepFactory; unitOfWork: UnitOfWork; now: Clock; logger?: FastifyBaseLogger },
): DueNotificationsScheduler[] {
  return kinds.map((due, index) => new DueNotificationsScheduler({
    ...due,
    ...options,
    firstSweepAfterMs: DUE_NOTIFICATIONS_SWEEP_INTERVAL_MS + (index + 1) * DUE_NOTIFICATIONS_STAGGER_MS,
  }));
}
