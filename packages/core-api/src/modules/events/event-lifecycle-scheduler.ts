/**
 * EventLifecycleScheduler: takes contests live at their cutoffs on the clock (plans/124 §3.6).
 *
 * Runs on its own fixed 5-minute interval, platform-wide and not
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
 * event in one insert, the job an event's or a slot's start queues. Each job reads its event again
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
import type { SportEventRepository, UnitOfWork } from '@poolmaster/shared/db';
import type { JobLock } from '../../core/job-lock';
import { LockedSweep } from '../../core/locked-sweep';
import type { BackgroundJobQueue } from '../background-jobs/background-job-queue';
import { activateEventContestsJob, CONTEST_STATUSES_AT_CUTOFF, CONTEST_STATUSES_STARTABLE } from './event-contests-job-requests';

const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SWEEP_LOCK_KEY = 'event-lifecycle-sweep';

export interface EventLifecycleSchedulerOptions {
  sportEvents: Pick<SportEventRepository, 'findIdsWithContestsAtCutoff'>;
  jobs: Pick<BackgroundJobQueue, 'request' | 'enqueueAll'>;
  /** Keeps the sweep to one server task. */
  jobLock: JobLock;
  /** Each run of the sweep is one unit of work (#3005). */
  unitOfWork: UnitOfWork;
  logger?: FastifyBaseLogger;
  now?: () => Date;
}

export class EventLifecycleScheduler {
  private readonly lockedSweep: LockedSweep;
  private readonly now: () => Date;

  constructor(private readonly options: EventLifecycleSchedulerOptions) {
    this.now = options.now ?? (() => new Date());
    this.lockedSweep = new LockedSweep({
      lockKey: SWEEP_LOCK_KEY,
      jobLock: options.jobLock,
      unitOfWork: options.unitOfWork,
      intervalMs: SWEEP_INTERVAL_MS,
      label: 'event lifecycle sweep',
      logger: options.logger,
    }, () => this.sweep());
  }

  start(): void {
    this.lockedSweep.start();
    this.options.logger?.info('Event lifecycle scheduler started');
  }

  stop(): void {
    this.lockedSweep.stop();
  }

  /**
   * One sweep pass, when this task holds the sweep's lock and no sweep is still running here.
   * Exposed directly so tests and manual triggers don't need to wait on the timer.
   */
  runSweep(): Promise<void> {
    return this.lockedSweep.run();
  }

  private async sweep(): Promise<void> {
    // Nothing on an event is due before its start, so the read skips a scheduled event not yet
    // started; once it has, a contest goes live at its first covered Game, and a squares contest
    // at its game's kickoff, mid-event (#711): the job works out which.
    // A completed event is swept too while an OPEN contest covers it: its go-live job was lost (#2927).
    const sportEventIds = await this.options.sportEvents.findIdsWithContestsAtCutoff(this.now(), CONTEST_STATUSES_AT_CUTOFF, CONTEST_STATUSES_STARTABLE);
    if (sportEventIds.length === 0) return;
    // poolmaster-allow-direct-job: the event lifecycle sweep's timer starts each event's go-live
    const queuedCount = await this.options.jobs.enqueueAll(sportEventIds.map((sportEventId) => activateEventContestsJob(this.options.jobs, sportEventId)));
    // An event whose job is still waiting is due again but queues nothing.
    this.options.logger?.info(
      { action: 'events.lifecycleSweep.queued', data: { dueCount: sportEventIds.length, queuedCount } },
      'Event lifecycle sweep queued its go-live jobs',
    );
  }
}
