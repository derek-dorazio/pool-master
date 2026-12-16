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
import type { ContestRepository, EmailMessageRepository, SlotTiebreakerRepository, SportEventRepository, SportEventRoundMatchRepository } from '@poolmaster/shared/db';
import type { EmailConfig } from '@poolmaster/shared/dto';
import { ACTIVE_LEAGUE_CONTEST_STATUSES, ContestEventChangeKind, ContestStatus, PickWindowScope, SportEventStatus, isSportEventStatusFinished, type BackgroundJobOutcome, type Contest, type SportEvent } from '@poolmaster/shared/domain';
import { RunAgainLater, type BackgroundJobEnd } from '../background-jobs/background-job-outcome';
import { areContestEntriesOpen, areEventPicksOpen, contestPickWindows, pickWindowsReadMatches, type ContestPickWindow } from '../contests/entry-window';
import type { BackgroundJobContext } from '../background-jobs/background-job-runner';
import { readFinalStandings, type FinalStandingsReadDeps } from '../contests/final-standings';
import type { ContestNotices, ToldLockMove, ToldSportEventChange } from './contest-notices';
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
  /** The event's slots and their tiebreaker games, for whether a replaced tiebreaker game still stands (#3112). */
  slots: Pick<SlotTiebreakerRepository, 'findBySportEvents'>;
  /**
   * The start a contest's members were last told its event moved to, for whether a move still
   * stands (#3039), and the lock they were last told its entries close at (#3440).
   */
  messages: Pick<EmailMessageRepository, 'findLastToldStartOfContest' | 'findLastToldLockOfContest'>;
  /** EMAIL_CONFIG as it stands: how long a lock moved again after a lock-moved email waits to be told (#1735's gap, #3440). */
  readEmailConfig: () => Pick<EmailConfig, 'rescheduleNoticeGapHours'>;
  notices: Pick<ContestNotices, 'contestStarted' | 'contestSettled' | 'contestEventChanged' | 'contestReopened' | 'contestResultsCorrected'>;
  logger?: FastifyBaseLogger;
  /** The clock a reopened contest's close is judged at (`contestClosesAt`); the real one by default. */
  now: Clock;
}

/** A job that found nothing to send. */
const NOTHING_SENT: BackgroundJobOutcome = { changedCount: 0 };

const HOUR_MS = 60 * 60 * 1000;

/** The handlers of the contest email jobs ("Contest is live" and "Final results"). */
export class ContestEmailJobs {
  constructor(private readonly deps: ContestEmailJobDeps) {}

  /**
   * E1 for one contest that went live for one event. A contest no longer live by the time the job
   * runs has nothing to announce (#3112): it already finished, and its final results say so. (Since
   * #3078 a passed lock is frozen, so no contest moves back to OPEN; only a job queued before then
   * could still find one reopened.)
   */
  async contestStarted(payload: ContestStartedEmailsJobPayload): Promise<BackgroundJobOutcome> {
    const [contest, sportEvent] = await Promise.all([
      this.deps.contests.findById(payload.contestId),
      this.deps.sportEvents.findById(payload.sportEventId),
    ]);
    if (!contest || !sportEvent) {
      this.skipped('email.contestStarted.skipped', payload.contestId, 'Skipped the contest is live email because its contest or event is gone');
      return NOTHING_SENT;
    }
    if (contest.status !== ContestStatus.ACTIVE) {
      this.skipped('email.contestStarted.skipped', payload.contestId, 'Skipped the contest is live email because the contest is no longer live (already finished)');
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
   * C6 or C7 for one contest on the event. The job carries ids only (#3039): the event is read
   * again, and the email tells its start as it is now, and a replaced tiebreaker game's start as
   * its Game has it. The contest's status is not checked: a cancellation's job may run after
   * settlement finished a contest that went on. The change itself is checked (#3112): see
   * `toldChange`.
   */
  async contestEventChanged(payload: ContestEventChangedEmailsJobPayload, context: Pick<BackgroundJobContext, 'jobId'>): Promise<BackgroundJobEnd> {
    const [contest, sportEvent] = await Promise.all([
      this.deps.contests.findById(payload.contestId),
      this.deps.sportEvents.findById(payload.sportEventId),
    ]);
    if (!contest || !sportEvent) {
      this.skipped('email.sportEventChanged.skipped', payload.contestId, 'Skipped the event changed email because its contest or event is gone');
      return NOTHING_SENT;
    }
    if (payload.change.kind === ContestEventChangeKind.LOCK_MOVED) {
      return this.lockMoved(contest, sportEvent, payload.change.window, context.jobId);
    }
    if (payload.change.kind === ContestEventChangeKind.RESCHEDULED && await this.takesPicksOn(contest, sportEvent)) {
      this.skipped('email.sportEventChanged.skipped', payload.contestId, 'Skipped the event moved email because the contest still takes picks on the event: its lock-moved email tells when they close');
      return NOTHING_SENT;
    }
    const told = await this.toldChange(contest.id, sportEvent, payload.change, context.jobId);
    if (told === null) {
      this.skipped('email.sportEventChanged.skipped', payload.contestId, 'Skipped the event changed email because the change no longer stands');
      return NOTHING_SENT;
    }
    return { changedCount: await this.deps.notices.contestEventChanged(contest, sportEvent, told) };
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
    const closesAt = rules === undefined ? null : await contestClosesAt(this.deps, contest, rules, sportEvent);
    if (closesAt?.getTime() !== new Date(payload.startsAt).getTime()) {
      this.skipped('email.contestReopened.skipped', payload.contestId, 'Skipped the picks are open again email because the contest is no longer open to that start');
      return NOTHING_SENT;
    }
    return { changedCount: await this.deps.notices.contestReopened(contest, sportEvent, payload) };
  }

  /**
   * The change as the job tells it, or null when it no longer stands and is not told. A move is
   * told while the event's start differs from the start this contest's members were last told it
   * moved to by any other job, so a move told already, or undone, is not told again; this job's own
   * earlier try is left out, so a retry tells whom it missed. A cancellation is told while the
   * event is still cancelled, and a replaced tiebreaker game while it is still its slot's.
   */
  private async toldChange(
    contestId: string,
    sportEvent: SportEvent,
    change: ContestEventChangedEmailsJobPayload['change'],
    jobId: string,
  ): Promise<ToldSportEventChange | null> {
    switch (change.kind) {
      case ContestEventChangeKind.RESCHEDULED: {
        const toldStart = await this.deps.messages.findLastToldStartOfContest({ contestId, sportEventId: sportEvent.id, exceptBackgroundJobId: jobId });
        return toldStart?.getTime() === sportEvent.startDate.getTime() ? null : { kind: change.kind, jobId };
      }
      case ContestEventChangeKind.CANCELLED:
        return sportEvent.status === SportEventStatus.CANCELLED ? { kind: change.kind } : null;
      case ContestEventChangeKind.TIEBREAKER_GAME_CHANGED: {
        const slot = (await this.deps.slots.findBySportEvents([sportEvent.id]))
          .find((read) => read.seasonSlotId === change.seasonSlotId && read.tiebreakerGameId === change.tiebreakerGameId);
        const game = slot?.games.find((read) => read.id === change.tiebreakerGameId);
        return game === undefined ? null : { ...change, gameStartsAt: game.scheduledDate };
      }
      case ContestEventChangeKind.LOCK_MOVED:
        throw new Error('A lock-moved change is told by lockMoved, which reads its pick window');
    }
  }

  /**
   * "Entries now close at a new time" for one pick window of a contest (#3440). The job carries
   * which window only: its lock is read as it is when the job runs. Nothing is told when the window
   * is gone, has no lock or one already passed, the contest no longer takes part, the event is over
   * or cancelled, or the lock is the one its members were last told by any other job. A lock-moved
   * email told inside the reschedule notice gap holds this one until the gap ends (`RunAgainLater`),
   * when it tells the lock as it stands then, once.
   */
  private async lockMoved(contest: Contest, sportEvent: SportEvent, carried: LockMovedWindowOf, jobId: string): Promise<BackgroundJobEnd> {
    const skip = (why: string): BackgroundJobOutcome => {
      this.skipped('email.lockMoved.skipped', contest.id, `Skipped the lock-moved email because ${why}`);
      return NOTHING_SENT;
    };
    if (!ACTIVE_LEAGUE_CONTEST_STATUSES.includes(contest.status)) return skip('the contest is no longer open or live');
    if (sportEvent.status === SportEventStatus.CANCELLED || isSportEventStatusFinished(sportEvent.status)) return skip('its event is over or cancelled');
    const windows = await this.windowsOf(contest, sportEvent);
    const window = windows.find((candidate) => (carried.scope === PickWindowScope.SLOT
      ? candidate.contestSeasonSlotId === carried.contestSeasonSlotId
      : candidate.contestSeasonSlotId === null));
    const now = this.deps.now();
    const entriesCloseAt = window?.window.startDate ?? null;
    if (window === undefined) return skip('the contest no longer has that pick window on the event');
    if (entriesCloseAt === null) return skip('the window has no lock');
    if (entriesCloseAt <= now) return skip('the window\'s lock has passed');
    const told = await this.deps.messages.findLastToldLockOfContest({ contestId: contest.id, sportEventId: sportEvent.id, exceptBackgroundJobId: jobId });
    if (told?.locksAt.getTime() === entriesCloseAt.getTime()) return skip('its members were last told this lock');
    const gapEndsAt = told === undefined ? null : new Date(told.toldAt.getTime() + this.deps.readEmailConfig().rescheduleNoticeGapHours * HOUR_MS);
    if (gapEndsAt !== null && gapEndsAt > now) {
      return new RunAgainLater(gapEndsAt, 'a lock-moved email went to this contest inside the reschedule notice gap');
    }
    const change: ToldLockMove = {
      kind: ContestEventChangeKind.LOCK_MOVED,
      jobId,
      entriesCloseAt,
      window: window.contestSeasonSlotId === null
        ? { scope: PickWindowScope.CONTEST }
        : { scope: PickWindowScope.SLOT, contestSeasonSlotId: window.contestSeasonSlotId, slotName: slotNameOf(contest, window.contestSeasonSlotId) },
      entriesOpen: areContestEntriesOpen(contest, windows.map((candidate) => candidate.window), now),
    };
    return { changedCount: await this.deps.notices.contestEventChanged(contest, sportEvent, change) };
  }

  /** Whether any of the contest's pick windows on the event still takes picks now: then a moved start is told by the lock-moved email, not "Event moved" (#3440). */
  private async takesPicksOn(contest: Contest, sportEvent: SportEvent): Promise<boolean> {
    const now = this.deps.now();
    return (await this.windowsOf(contest, sportEvent)).some(({ window }) => areEventPicksOpen(contest, window, now));
  }

  /** The contest's pick windows on the event as they stand (`contestPickWindows`), reading its rules, and its event's Games only where they decide a window. */
  private async windowsOf(contest: Contest, sportEvent: SportEvent): Promise<Array<ContestPickWindow<SportEvent>>> {
    const rules = (await this.deps.finalStandings.configurations.findByContest(contest.id))?.rules;
    const matches = pickWindowsReadMatches(contest, rules) ? await this.deps.matches.findBySportEvent(sportEvent.id) : [];
    return contestPickWindows(contest, rules, [sportEvent], matches);
  }

  private skipped(action: string, contestId: string, message: string): void {
    this.deps.logger?.warn({ action, data: { contestId } }, message);
  }
}

/** Which window a lock-moved job tells of, as it carries it. */
type LockMovedWindowOf = Extract<ContestEventChangedEmailsJobPayload['change'], { kind: typeof ContestEventChangeKind.LOCK_MOVED }>['window'];

/** A covered slot's name as the contest names it ("Week 5"). */
function slotNameOf(contest: Contest, contestSeasonSlotId: string): string {
  const slot = contest.coveredSlots.find((covered) => covered.contestSeasonSlotId === contestSeasonSlotId);
  if (slot === undefined) throw new Error(`Contest ${contest.id} has no covered slot ${contestSeasonSlotId}`);
  return slotLabel(slot);
}
