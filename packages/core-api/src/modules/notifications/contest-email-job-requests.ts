/**
 * The contest email jobs: "Contest is live" and "Final results" as a contest's move writes them
 * (#1387), and the event moved and cancelled emails one job per contest on the event
 * (#1458), and the tiebreaker game changed email one job per contest covering the slot (#2016), and "Event postponed, picks are open again" as a postponement reopens a contest (#1808). Their payloads
 * and the requests that build them; the handlers are in contest-email-jobs.
 */

import { z } from 'zod';
import { BackgroundJobType, ContestEventChangeKind, ContestStatus, PickWindowScope, SportEventStatus, type BackgroundJobRequest } from '@poolmaster/shared/domain';
import type { JobRequests } from '../background-jobs/background-job-queue';
import type { ContestLocksMoved, ContestStatusChanged, DomainEventType, SlotTiebreakerGameChange } from '../domain-events/domain-event';
import type { DomainEventHandler } from '../domain-events/domain-event-handler';
import type { SportEventChange } from './contest-notices';

export const ContestStartedEmailsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  /** The event whose start took the contest live. */
  sportEventId: z.string().min(1),
});
export type ContestStartedEmailsJobPayload = z.infer<typeof ContestStartedEmailsJobPayloadSchema>;

export const ContestSettledEmailsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
});
export type ContestSettledEmailsJobPayload = z.infer<typeof ContestSettledEmailsJobPayloadSchema>;

const isoInstant = z.iso.datetime();

/**
 * What happened to the event, as the job carries it: ids only (#3039). The job reads the event's
 * start, or the tiebreaker game's, when it runs, so the email tells the start as it is then; a
 * move tells only the start it moved to, never the one it left (Derek, 2026-12-16).
 */
export const ContestEventChangedEmailsChangeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal(ContestEventChangeKind.RESCHEDULED) }),
  z.object({ kind: z.literal(ContestEventChangeKind.CANCELLED) }),
  // A slot's tiebreaker game replaced (#2016): the event's own start did not change.
  z.object({
    kind: z.literal(ContestEventChangeKind.TIEBREAKER_GAME_CHANGED),
    seasonSlotId: z.string().min(1),
    tiebreakerGameId: z.string().min(1),
  }),
  // When the contest's entries close on the event moved (#3440): which of its pick windows, by id.
  // The job reads the window's lock when it runs, never a moment carried here.
  z.object({
    kind: z.literal(ContestEventChangeKind.LOCK_MOVED),
    window: z.discriminatedUnion('scope', [
      // The contest's one window on the event, for a contest picked once.
      z.object({ scope: z.literal(PickWindowScope.CONTEST) }),
      // One covered slot's window, for a contest picked slot by slot (18.A0).
      z.object({ scope: z.literal(PickWindowScope.SLOT), contestSeasonSlotId: z.string().min(1) }),
    ]),
  }),
]);
/** Which of a contest's pick windows on an event a lock-moved job tells of (#3440). */
export type LockMovedWindow = Extract<z.infer<typeof ContestEventChangedEmailsChangeSchema>, { kind: typeof ContestEventChangeKind.LOCK_MOVED }>['window'];

export const ContestEventChangedEmailsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  sportEventId: z.string().min(1),
  change: ContestEventChangedEmailsChangeSchema,
});
export type ContestEventChangedEmailsJobPayload = z.infer<typeof ContestEventChangedEmailsJobPayloadSchema>;

export const ContestReopenedEmailsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  /** The postponed event whose later start reopened the contest. */
  sportEventId: z.string().min(1),
  /** The contest's start the reopen set, when its picks close again. */
  startsAt: isoInstant,
});
export type ContestReopenedEmailsJobPayload = z.infer<typeof ContestReopenedEmailsJobPayloadSchema>;

export const ContestResultsCorrectedEmailsJobPayloadSchema = z.object({
  contestId: z.string().min(1),
  /** The Season slot re-settled, which the email names. */
  seasonSlotId: z.string().min(1),
  /** The RESETTLE_CONTEST job that settled the contest again: the email goes once per such job. */
  resettleJobId: z.string().min(1),
});
export type ContestResultsCorrectedEmailsJobPayload = z.infer<typeof ContestResultsCorrectedEmailsJobPayloadSchema>;

/** Builds the jobs a contest's move writes in its transaction. */
export type ContestEmailJobRequests = JobRequests;

/**
 * E1's job for one contest that went live for one event. Its dedupe key holds one such job per
 * contest still waiting for its first try, so a second move before it runs queues nothing more.
 */
export function contestStartedEmailsJob(jobs: ContestEmailJobRequests, contestId: string, sportEventId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CONTEST_STARTED_EMAILS, { contestId, sportEventId }, {
    dedupeKey: `${BackgroundJobType.CONTEST_STARTED_EMAILS}:${contestId}`,
  });
}

/** F1's job for one contest that completed, with a dedupe key as E1's. */
export function contestSettledEmailsJob(jobs: ContestEmailJobRequests, contestId: string): BackgroundJobRequest {
  return jobs.request(BackgroundJobType.CONTEST_SETTLED_EMAILS, { contestId }, {
    dedupeKey: `${BackgroundJobType.CONTEST_SETTLED_EMAILS}:${contestId}`,
  });
}

/**
 * An event change in its job's dedupe key. A move or a cancellation is the contest and event
 * alone: one job waits for its first try, and it tells the start as it is when it runs, so two
 * moves before it runs send one email. A replaced tiebreaker game is its slot and new game.
 * A job key only, never parsed.
 */
function sportEventChangeAbout(sportEventId: string, change: ContestEventChangedEmailsJobPayload['change']): string {
  switch (change.kind) {
    case ContestEventChangeKind.RESCHEDULED:
    case ContestEventChangeKind.CANCELLED:
      return `${sportEventId}:${change.kind.toLowerCase()}`;
    case ContestEventChangeKind.TIEBREAKER_GAME_CHANGED:
      return `${sportEventId}:tiebreaker-${change.seasonSlotId}-${change.tiebreakerGameId}`;
    // One job waits per window: two moves before it runs send one email, at the lock as it is then.
    case ContestEventChangeKind.LOCK_MOVED:
      return change.window.scope === PickWindowScope.SLOT
        ? `${sportEventId}:lock-slot-${change.window.contestSeasonSlotId}`
        : `${sportEventId}:lock`;
  }
}

/** C6 or C7's job for one contest on the event, with the dedupe key above. */
export function contestEventChangedEmailsJob(
  jobs: ContestEmailJobRequests,
  contestId: string,
  sportEventId: string,
  change: SportEventChange,
): BackgroundJobRequest {
  const carried: ContestEventChangedEmailsJobPayload['change'] = { kind: change.kind };
  return jobs.request(BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, { contestId, sportEventId, change: carried }, {
    dedupeKey: `${BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS}:${contestId}:${sportEventChangeAbout(sportEventId, carried)}`,
  });
}

/**
 * The change email's job for one contest covering a slot whose tiebreaker game was replaced
 * (#2016). Its dedupe key is the slot and its new game, so the same replacement told twice queues
 * one job, and a later one its own.
 */
export function tiebreakerGameChangedEmailsJob(
  jobs: ContestEmailJobRequests,
  contestId: string,
  sportEventId: string,
  slot: SlotTiebreakerGameChange,
): BackgroundJobRequest {
  const change: ContestEventChangedEmailsJobPayload['change'] = {
    kind: ContestEventChangeKind.TIEBREAKER_GAME_CHANGED,
    seasonSlotId: slot.seasonSlotId,
    tiebreakerGameId: slot.tiebreakerGameId,
  };
  return jobs.request(BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, { contestId, sportEventId, change }, {
    dedupeKey: `${BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS}:${contestId}:${sportEventChangeAbout(sportEventId, change)}`,
  });
}

/**
 * The lock-moved email's job for one pick window of a contest whose lock on the event moved
 * (#3440), with the dedupe key above.
 */
export function lockMovedEmailsJob(
  jobs: ContestEmailJobRequests,
  contestId: string,
  sportEventId: string,
  window: LockMovedWindow,
): BackgroundJobRequest {
  const change: ContestEventChangedEmailsJobPayload['change'] = { kind: ContestEventChangeKind.LOCK_MOVED, window };
  return jobs.request(BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS, { contestId, sportEventId, change }, {
    dedupeKey: `${BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS}:${contestId}:${sportEventChangeAbout(sportEventId, change)}`,
  });
}

/**
 * A reopen in its job's dedupe key: the contest, the event and the start it reopened to, so a
 * second postponement to a later start queues again and a retry does not. A job key only, never parsed.
 */
function contestReopenedAbout(payload: ContestReopenedEmailsJobPayload): string {
  return `${payload.contestId}:${payload.sportEventId}:reopened-${payload.startsAt}`;
}

/**
 * "Event postponed, picks are open again" for one contest a postponement took back to open (#1808), written with
 * its move. Its dedupe key is the reopen itself, so the same reopen told twice queues one job.
 */
export function contestReopenedEmailsJob(
  jobs: ContestEmailJobRequests,
  contestId: string,
  sportEventId: string,
  startsAt: Date,
): BackgroundJobRequest {
  const payload: ContestReopenedEmailsJobPayload = { contestId, sportEventId, startsAt: startsAt.toISOString() };
  return jobs.request(BackgroundJobType.CONTEST_REOPENED_EMAILS, payload, {
    dedupeKey: `${BackgroundJobType.CONTEST_REOPENED_EMAILS}:${contestReopenedAbout(payload)}`,
  });
}

/**
 * A cancellation tells the leagues on the event (C7) by one job per contest written with the
 * status, while the contests are still open: its settle job finishes them after. A contest the
 * cancellation leaves no event to play gets its no-scores result (F2) instead, so no job.
 */
export const tellLeaguesEventCancelledHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_STATUS_CHANGED> = {
  key: 'tell-leagues-event-cancelled',
  queues: [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS],
  when: (event) => event.to === SportEventStatus.CANCELLED && event.from !== SportEventStatus.CANCELLED,
  jobs: (event, { sportEventChanged }) => sportEventChanged.sportEventChangedJobs(event.sportEvent.id, { kind: ContestEventChangeKind.CANCELLED }),
};

/**
 * The change email to the entries that guessed a slot's tiebreaker game, when the game is replaced
 * by another (#2016): one job per open or live contest covering the slot.
 */
export const tellTiebreakerGameChangedHandler: DomainEventHandler<typeof DomainEventType.SLOT_TIEBREAKER_GAMES_CHANGED> = {
  key: 'tell-tiebreaker-game-changed',
  queues: [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS],
  jobs: (event, { sportEventChanged }) => sportEventChanged.tiebreakerGamesChangedJobs(event.sportEventId, event.slots),
};

/**
 * The statuses whose moved start is told to the leagues on the event: a draft's commissioners
 * can't see it yet, and a started event's picks are closed.
 */
const RESCHEDULE_TOLD: readonly SportEventStatus[] = [SportEventStatus.SCHEDULED];

/**
 * C6 for a released event whose start moved: one job per contest on it, written with the move
 * (#1464). Not for a feed's move inside the gap after members were told of an earlier one (#1735).
 */
export const tellLeaguesEventRescheduledHandler: DomainEventHandler<typeof DomainEventType.SPORT_EVENT_RESCHEDULED> = {
  key: 'tell-leagues-event-rescheduled',
  queues: [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS],
  when: (event) => !event.membersToldRecently && RESCHEDULE_TOLD.includes(event.sportEvent.status),
  jobs: (event, { sportEventChanged }) => sportEventChanged.sportEventChangedJobs(event.sportEvent.id, { kind: ContestEventChangeKind.RESCHEDULED }),
};

/**
 * The event a contest's move names as its cause. A contest goes live, or reopens, only because
 * its event started or was postponed, so a move without one is a caller's mistake: it fails the
 * write rather than queue an email that names no event.
 */
function causingSportEventId(event: ContestStatusChanged): string {
  if (event.sportEventId === undefined) {
    throw new Error(`Contest ${event.contest.id} moved from ${event.from.join('/')} to ${event.to} without the sport event that moved it`);
  }
  return event.sportEventId;
}

/** E1, "Contest is live": an open contest its event's start took live, written with the move (#1387). */
export const tellLeagueContestStartedHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'tell-league-contest-started',
  queues: [BackgroundJobType.CONTEST_STARTED_EMAILS],
  when: (event) => event.to === ContestStatus.ACTIVE && event.from.includes(ContestStatus.OPEN),
  jobs: (event, { queue }) => [contestStartedEmailsJob(queue, event.contest.id, causingSportEventId(event))],
};

/**
 * "Event postponed, picks are open again" (#1808, #1910): a live contest a postponement took back
 * to open, told the start its picks close at again.
 */
export const tellLeagueContestReopenedHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'tell-league-contest-reopened',
  queues: [BackgroundJobType.CONTEST_REOPENED_EMAILS],
  when: (event) => event.to === ContestStatus.OPEN && event.from.includes(ContestStatus.ACTIVE),
  jobs: (event, { queue }) => {
    if (event.startsAt === undefined) {
      throw new Error(`Contest ${event.contest.id} reopened without the start its picks close at again`);
    }
    return [contestReopenedEmailsJob(queue, event.contest.id, causingSportEventId(event), event.startsAt)];
  },
};

/** F1 or F2, the final results: a contest settlement completed (#1387). */
export const tellLeagueContestSettledHandler: DomainEventHandler<typeof DomainEventType.CONTEST_STATUS_CHANGED> = {
  key: 'tell-league-contest-settled',
  queues: [BackgroundJobType.CONTEST_SETTLED_EMAILS],
  when: (event) => event.to === ContestStatus.COMPLETED,
  jobs: (event, { queue }) => [contestSettledEmailsJob(queue, event.contest.id)],
};

/**
 * "Results corrected" (18.B): a Re-settle settled the contest again, so its league's commissioners
 * are told. Its dedupe key is the contest job that settled it again: a retry of the write queues one job.
 */
export const tellCommissionersResultsCorrectedHandler: DomainEventHandler<typeof DomainEventType.CONTEST_RESULTS_CORRECTED> = {
  key: 'tell-commissioners-results-corrected',
  queues: [BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS],
  jobs: (event, { queue }) => [queue.request(
    BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS,
    { contestId: event.contestId, seasonSlotId: event.seasonSlotId, resettleJobId: event.resettleJobId },
    { dedupeKey: `${BackgroundJobType.CONTEST_RESULTS_CORRECTED_EMAILS}:${event.resettleJobId}` },
  )],
};

/**
 * "Entries now close at a new time" (#3440): when a lock that had a value moves before it passes,
 * one job per pick window of each open or live contest on the event whose closing time it moved. A
 * lock set for the first time tells no one: the contest's members were never told one.
 */
export const tellContestsLockMovedHandler: DomainEventHandler<typeof DomainEventType.CONTEST_LOCKS_MOVED> = {
  key: 'tell-contests-lock-moved',
  queues: [BackgroundJobType.CONTEST_EVENT_CHANGED_EMAILS],
  when: (event) => hadLockBefore(event),
  jobs: (event, { sportEventChanged }) => sportEventChanged.lockMovedJobs(event),
};

/** Whether any lock the event names moved from one it had, rather than being set first. */
function hadLockBefore(event: ContestLocksMoved): boolean {
  return [...event.slotLocks, ...event.gameLocks].some((lock) => lock.previousLocksAt !== null);
}
