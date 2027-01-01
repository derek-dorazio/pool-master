/**
 * EventLifecycleScheduler: takes contests live at their cutoffs on the clock (plans/124 §3.6).
 *
 * Runs on its own interval (the regular check), platform-wide and not
 * admin-configurable (confirmed §9) — deliberately not folded into
 * the sync tick (`SyncTick`), since no provider is involved. Covers every event,
 * linked to a provider or not.
 *
 * It moves no event's status. Every event plays Season slots, and an event starts and completes
 * when its slots do (#2013, `SlotStatusService`), never on the clock: the feed's first score
 * starts a Match, its slot and then the event. A DRAFT event is never touched: only an admin's
 * release moves it (#431). This scheduler's job is taking contests live at their cutoffs while
 * the event is scheduled or in progress (a contest's first covered Game, a squares game, #711), so
 * a late feed leaves no window open. An event whose automatic lifecycle is held
 * (`autoLifecycleEnabled = false`: a rain delay, a dispute) is swept too, since the hold stops
 * only its status (#2642). Postponement belongs to a Game, which the feed marks POSTPONED (#2013).
 *
 * The sweep takes nothing live itself (#2913): it finds the events under way (or scheduled with a
 * start passed) that a contest at its cutoff covers, and queues one ACTIVATE_EVENT_CONTESTS job per
 * event in one insert, the job the lock-time writer's CONTEST_LOCKS_MOVED queues (#3078). Each job reads its event again
 * and works out which contests are past their cutoff, so one slow event holds up no other, and a
 * job that fails is retried by the runner. A job's dedupe key keeps one waiting job per event, so
 * a sweep that finds an event whose job has not run yet queues nothing more.
 *
 * The emails that fire on the clock rather than on an action, such as entry reminders and live
 * standings, sweep on timers of their own (`DueNotificationsScheduler`), so a slow one never
 * holds up an event's move or its contests going live.
 *
 * Every server task runs this scheduler, and the sweep runs on one of them (#1159): the task
 * holding the sweep's job lock. A sweep still running when the next is due is not overlapped.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { Clock } from '../../core/clock';
import type { SportEventRepository, UnitOfWork } from '@poolmaster/shared/db';
import { CONTEST_GOES_LIVE_FROM, NOT_BEGUN_CONTEST_STATUSES } from '@poolmaster/shared/domain';
import { JobLockKey, type JobLock } from '../../core/job-lock';
import type { Sweep, SweepFactory } from '../../core/locked-sweep';
import type { JobRequests, JobStarter } from '../background-jobs/background-job-queue';
import { activateEventContestsJob } from './event-contests-job-requests';

export interface EventLifecycleSchedulerOptions {
  sportEvents: Pick<SportEventRepository, 'findIdsWithContestsAtCutoff'>;
  jobs: JobRequests & Pick<JobStarter, 'enqueueAll'>;
  /** Keeps the sweep to one server task. */
  /** Makes its sweep: `lockedSweeps` in the app. */
  sweeps: SweepFactory;
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now: Clock;
  /** How often the sweep runs. */
  intervalMs: number;
}

export class EventLifecycleScheduler {
  private readonly lockedSweep: Sweep;
  private readonly now: Clock;

  constructor(private readonly options: EventLifecycleSchedulerOptions) {
    this.now = options.now;
    this.lockedSweep = options.sweeps({
      lockKey: JobLockKey.EVENT_LIFECYCLE_SWEEP,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: options.intervalMs,
      label: 'event lifecycle sweep',
      logger: options.logger,
    }, () => this.sweep());
  }

  /**
   * Starts this server task's sweep for events with a contest at its cutoff. Called at server
   * start.
   */
  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Event lifecycle scheduler started');
  }

  /** Ends the cutoff sweep on this server task, for shutdown. */
  stop(): void {
    this.lockedSweep.stop();
  }


  private async sweep(): Promise<void> {
    // Nothing on an event is due before its start, so the read skips a scheduled event not yet
    // started; once it has, a contest goes live at its first covered Game, and a squares contest
    // at its game's kickoff, mid-event (#711): the job works out which.
    // A completed event is swept too while an OPEN contest covers it: its go-live job was lost (#2927).
    const sportEventIds = await this.options.sportEvents.findIdsWithContestsAtCutoff(this.now(), NOT_BEGUN_CONTEST_STATUSES, CONTEST_GOES_LIVE_FROM);
    if (sportEventIds.length === 0) return;
    // The event lifecycle sweep's timer starts each event's go-live (a sweep holds the job starter, #3152).
    const queuedCount = await this.options.jobs.enqueueAll(sportEventIds.map((sportEventId) => activateEventContestsJob(this.options.jobs, sportEventId)));
    // An event whose job is still waiting is due again but queues nothing.
    this.options.logger?.info(
      { action: 'events.lifecycleSweep.queued', data: { dueCount: sportEventIds.length, queuedCount } },
      'Event lifecycle sweep queued its go-live jobs',
    );
  }
}
