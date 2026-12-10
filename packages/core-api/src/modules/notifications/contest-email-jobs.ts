/**
 * The contest emails built by background jobs rather than in the request that caused them:
 * "Contest is live" (E1) as a contest goes live and "Final results" (F1 to F3) as it completes
 * (#1387), both written with the contest's status move, and an event on the contest
 * moved or cancelled (C6, C7; #1458), written after the event's change, and "Event postponed, picks are open again"
 * as a postponement reopens a contest (#1808), written with its move. Each job reads what it
 * needs again and queues the emails exactly as the request once did.
 *
 * A job that throws is retried. Each email's outbox idempotency key is the contest (and for E1
 * the event) and the person, so a retry queues only what the failed try did not. Each job reports
 * the emails it queued as the rows it changed (#1861); one with nothing to send reports none.
 */

import type { Clock } from '../../core/clock';
import type { FastifyBaseLogger } from 'fastify';
import type { ContestRepository, SportEventRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import { ContestEventChangeKind, ContestStatus, type BackgroundJobOutcome } from '@poolmaster/shared/domain';
import { readFinalStandings, type FinalStandingsReadDeps } from '../contests/final-standings';
import type { ContestNotices } from './contest-notices';
import { contestClosesAt } from './contest-summary';
import { slotLabel } from '@poolmaster/shared/display-strings';
import type {
  ContestEventChangedEmailsJobPayload,
  ContestReopenedEmailsJobPayload,
  ContestResultsCorrectedEmailsJobPayload,
  ContestSettledEmailsJobPayload,
  ContestStartedEmailsJobPayload,
} from './contest-email-job-requests';

export interface ContestEmailJobDeps {
  contests: Pick<ContestRepository, 'findById'>;
  sportEvents: Pick<SportEventRepository, 'findById'>;
  finalStandings: FinalStandingsReadDeps;
  /** The event's games, for a squares grid's cutoff: a reopened contest is checked against its computed start (#2015). */
  matches: Pick<SportEventRoundMatchRepository, 'findBySportEvent'>;
  notices: Pick<ContestNotices, 'contestStarted' | 'contestSettled' | 'contestEventChanged' | 'contestReopened' | 'contestResultsCorrected'>;
  logger?: FastifyBaseLogger;
  /** The clock a reopened contest's close is judged at (`contestClosesAt`); the real one by default. */
  now: Clock;
}

/** A job that found nothing to send. */
const NOTHING_SENT: BackgroundJobOutcome = { changedCount: 0 };

/** The handlers of the contest email jobs ("Contest is live" and "Final results"). */
export class ContestEmailJobs {
  constructor(private readonly deps: ContestEmailJobDeps) {}

  /** E1 for one contest that went live for one event. */
  async contestStarted(payload: ContestStartedEmailsJobPayload): Promise<BackgroundJobOutcome> {
    const [contest, sportEvent] = await Promise.all([
      this.deps.contests.findById(payload.contestId),
      this.deps.sportEvents.findById(payload.sportEventId),
    ]);
    if (!contest || !sportEvent) {
      this.skipped('email.contestStarted.skipped', payload.contestId, 'Skipped the contest is live email because its contest or event is gone');
      return NOTHING_SENT;
    }
    return { changedCount: await this.deps.notices.contestStarted(contest, sportEvent) };
  }

  /**
   * F1 or F2 for one contest that completed, from the final places frozen at settlement. A
   * contest no longer completed by the time the job runs is being settled again, and that
   * settlement queues its own job.
   */
  async contestSettled(payload: ContestSettledEmailsJobPayload): Promise<BackgroundJobOutcome> {
    const contest = await this.deps.contests.findById(payload.contestId);
    if (contest?.status !== ContestStatus.COMPLETED) {
      this.skipped('email.contestSettled.skipped', payload.contestId, 'Skipped the final results email because the contest is gone or no longer completed');
      return NOTHING_SENT;
    }
    return { changedCount: await this.deps.notices.contestSettled(contest, await readFinalStandings(this.deps.finalStandings, contest)) };
  }

  /**
   * "Results corrected" for one contest a Re-settle changed (18.B), naming the slot re-settled as
   * the contest covers it. A contest gone, or no longer covering the slot, has nothing to tell.
   */
  async contestResultsCorrected(payload: ContestResultsCorrectedEmailsJobPayload): Promise<BackgroundJobOutcome> {
    const contest = await this.deps.contests.findById(payload.contestId);
    const slot = contest?.coveredSlots.find((covered) => covered.seasonSlotId === payload.seasonSlotId);
    if (!contest || slot === undefined) {
      this.skipped('email.contestResultsCorrected.skipped', payload.contestId, 'Skipped the results corrected email because its contest is gone or no longer covers the slot');
      return NOTHING_SENT;
    }
    return { changedCount: await this.deps.notices.contestResultsCorrected(contest, { seasonSlotId: payload.seasonSlotId, name: slotLabel(slot) }, this.deps.now()) };
  }

  /**
   * C6 or C7 for one contest on the event. The event is read again for its name and details, at
   * the start the change left it (a later move queues its own job). The contest's status is not
   * checked: a cancellation's job may run after settlement finished a contest that went on.
   */
  async contestEventChanged(payload: ContestEventChangedEmailsJobPayload): Promise<BackgroundJobOutcome> {
    const [contest, sportEvent] = await Promise.all([
      this.deps.contests.findById(payload.contestId),
      this.deps.sportEvents.findById(payload.sportEventId),
    ]);
    if (!contest || !sportEvent) {
      this.skipped('email.sportEventChanged.skipped', payload.contestId, 'Skipped the event changed email because its contest or event is gone');
      return NOTHING_SENT;
    }
    // A move or a cancellation is told with the start it left; a replaced tiebreaker game left the start alone.
    const { change } = payload;
    const told = change.kind === ContestEventChangeKind.TIEBREAKER_GAME_CHANGED ? sportEvent : { ...sportEvent, startDate: new Date(change.startsAt) };
    return { changedCount: await this.deps.notices.contestEventChanged(contest, told, change) };
  }

  /**
   * "Event postponed, picks are open again" for one contest a postponement reopened. A contest that is live again,
   * or open to another start (its cutoff computed again, #2015), by the time the job runs has nothing to say: picks closed, or a
   * later reopen queued its own job.
   */
  async contestReopened(payload: ContestReopenedEmailsJobPayload): Promise<BackgroundJobOutcome> {
    const [contest, sportEvent] = await Promise.all([
      this.deps.contests.findById(payload.contestId),
      this.deps.sportEvents.findById(payload.sportEventId),
    ]);
    if (!contest || !sportEvent) {
      this.skipped('email.contestReopened.skipped', payload.contestId, 'Skipped the picks are open again email because its contest or event is gone');
      return NOTHING_SENT;
    }
    const rules = contest.status === ContestStatus.OPEN ? (await this.deps.finalStandings.configurations.findByContest(contest.id))?.rules : undefined;
    const closesAt = rules === undefined ? null : await contestClosesAt(this.deps, contest, rules, sportEvent, this.deps.now());
    if (closesAt?.getTime() !== new Date(payload.startsAt).getTime()) {
      this.skipped('email.contestReopened.skipped', payload.contestId, 'Skipped the picks are open again email because the contest is no longer open to that start');
      return NOTHING_SENT;
    }
    return { changedCount: await this.deps.notices.contestReopened(contest, sportEvent, payload) };
  }

  private skipped(action: string, contestId: string, message: string): void {
    this.deps.logger?.warn({ action, data: { contestId } }, message);
  }
}
