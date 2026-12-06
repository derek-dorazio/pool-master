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
 * The emails that fire on the clock rather than on an action, such as entry reminders and live
 * standings, sweep on timers of their own (`DueNotificationsScheduler`), so a slow one never
 * holds up an event's move or its contests going live.
 *
 * Every server task runs this scheduler, and the sweep runs on one of them (#1159): the task
 * holding the sweep's job lock. A sweep still running when the next is due is not overlapped.
 */

import type { FastifyBaseLogger } from 'fastify';
import type { AutoLifecycleCandidate, SportEventRepository } from '@poolmaster/shared/db';
import { SportEventStatus } from '@poolmaster/shared/domain';
import type { JobLock } from '../../core/job-lock';
import { LockedSweep } from '../../core/locked-sweep';
import type { EventLifecycleService } from './event-lifecycle-service';
import { errorMessage } from '../../core/error-message';

const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
const SWEEP_LOCK_KEY = 'event-lifecycle-sweep';

export interface EventLifecycleSchedulerOptions {
  sportEvents: Pick<SportEventRepository, 'findAutoLifecycleCandidates'>;
  eventLifecycleService: Pick<EventLifecycleService, 'activateContestsPastCutoff'>;
  /** Keeps the sweep to one server task. */
  jobLock: JobLock;
  logger?: FastifyBaseLogger;
  now?: () => Date;
}

export class EventLifecycleScheduler {
  private readonly lockedSweep: LockedSweep;
  private readonly sportEvents: EventLifecycleSchedulerOptions['sportEvents'];
  private readonly eventLifecycleService: EventLifecycleSchedulerOptions['eventLifecycleService'];
  private readonly logger?: FastifyBaseLogger;
  private readonly now: () => Date;

  constructor(options: EventLifecycleSchedulerOptions) {
    this.sportEvents = options.sportEvents;
    this.eventLifecycleService = options.eventLifecycleService;
    this.logger = options.logger;
    this.now = options.now ?? (() => new Date());
    this.lockedSweep = new LockedSweep({
      lockKey: SWEEP_LOCK_KEY,
      jobLock: options.jobLock,
      intervalMs: SWEEP_INTERVAL_MS,
      label: 'event lifecycle sweep',
      logger: options.logger,
    }, () => this.sweep());
  }

  start(): void {
    this.lockedSweep.start();
    this.logger?.info('Event lifecycle scheduler started');
  }

  stop(): void {
    this.lockedSweep.stop();
  }

  /**
   * One sweep pass, when this task holds the sweep's lock and no sweep is still running here.
   * Exposed directly so tests and manual triggers don't need to wait on the timer. One read memo
   * per sweep (#1200), as a request has: the contests of one event share its sport league's read,
   * and a write in the sweep forgets what it touches.
   */
  runSweep(): Promise<void> {
    return this.lockedSweep.run();
  }

  private async sweep(): Promise<void> {
    const now = this.now();
    const candidates = await this.sportEvents.findAutoLifecycleCandidates();

    for (const candidate of candidates) {
      try {
        await this.activateDueContests(candidate, now);
      } catch (error) {
        this.logger?.error({
          sportEventId: candidate.id,
          error: errorMessage(error),
        }, 'Event lifecycle scheduler failed to take an event\'s contests live');
      }
    }
  }

  private async activateDueContests(candidate: AutoLifecycleCandidate, now: Date): Promise<void> {
    // Nothing on an event is due before its start: the sync sets it to its earliest slot's, and no
    // contest's window opens earlier, so a future week reads nothing. Once it has started, a
    // contest goes live at its first covered Game, and a squares contest at its game's kickoff,
    // mid-event (#711).
    if (candidate.status === SportEventStatus.SCHEDULED && now < candidate.startDate) return;
    await this.eventLifecycleService.activateContestsPastCutoff(candidate, now);
  }
}

