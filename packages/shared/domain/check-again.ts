/**
 * When an answer is asked for again (#4095, #4400): the one place that decides it. A client holds no
 * threshold and works out nothing from its own clock: `checkAgainAt` says when, and null says
 * nothing is left to watch for. Each rule is stated on values the caller has already loaded.
 */
import { ContestStatus, SeasonSlotStatus } from '@poolmaster/contract';
import { comingSoonFrom } from './contest-event-group';
import { startingSlotOf } from './contest-events';
import type { ContestCoveredSlot } from './types';
import { MINUTE_MS } from './durations';
import { hasContestBegun, isContestInSetUp } from './contest-status';

/** When an answer was given and when to read it again, worked out for one request and never kept with it. */
export interface CheckTimes {
  answeredAt: Date;
  checkAgainAt: Date | null;
}

/** How long before its lock a contest is watched (Derek 2026-12-28): until then nothing moves its status on its own. */
const WATCH_BEFORE_LOCK_MS = 30 * MINUTE_MS;
/** How often what is watched is read again (Derek 2026-12-28). */
const WATCH_EVERY_MS = 30 * 1000;

/** The first of `times` after `now`: when what shows them next changes. Null when none is ahead. */
export function soonestAfter(now: Date, times: readonly (Date | null)[]): Date | null {
  return times.reduce<Date | null>((soonest, time) => (time !== null && time > now && (soonest === null || time < soonest) ? time : soonest), null);
}

/**
 * When a page should check a contest again: half an hour before its lock while that is still
 * ahead, then every half minute until it is live. Null when there is nothing to watch for: it is
 * live (its leaderboard is read on its own clock) or final, it has no lock yet, or it is still in
 * Set up past its lock, which takes no draft live.
 */
export function contestCheckAgainAt({ status, locksAt }: { status: ContestStatus; locksAt: Date | null }, now: Date): Date | null {
  if (locksAt === null || hasContestBegun({ status })) return null;
  if (isContestInSetUp({ status }) && locksAt <= now) return null;
  const watchedFrom = new Date(locksAt.getTime() - WATCH_BEFORE_LOCK_MS);
  return now < watchedFrom ? watchedFrom : nextWatch(now);
}

/** A leaderboard is read again every half minute while its contest is live, and not on a timer otherwise: a final one no longer changes. */
export function boardCheckTimesOf(contestStatus: ContestStatus, now: Date): CheckTimes {
  return { answeredAt: now, checkAgainAt: contestStatus === ContestStatus.ACTIVE ? nextWatch(now) : null };
}

/** What a pick screen's or a squares board's answer is asked for again by (#4400). */
export interface PicksCheckFacts {
  contestStatus: ContestStatus;
  /** When its picks or claims close as a whole; null while it has no lock. */
  closesAt: Date | null;
  /** Whether its results are saved, so nothing on it moves again. */
  settled: boolean;
  /** Whether other members change what it shows now, at no known moment (boxes being claimed). */
  othersChangeIt: boolean;
  /** Every other time it shows: its games' locks and starts. */
  shownTimes: readonly (Date | null)[];
}

/**
 * When an answer about picks is read again (#4400): at the soonest time it shows that is still
 * ahead, and every half minute while it changes at no known moment: its contest is live, others
 * change it, or an open contest is past its lock and has still to go live. Null once it is settled
 * or its contest is final, and while no time it shows is ahead and nothing else changes it. So
 * `checkAgainAt` is never after a time the answer shows as still to come.
 */
export function picksCheckTimesOf({ contestStatus, closesAt, settled, othersChangeIt, shownTimes }: PicksCheckFacts, now: Date): CheckTimes {
  if (settled || contestStatus === ContestStatus.COMPLETED) return { answeredAt: now, checkAgainAt: null };
  const watched = contestStatus === ContestStatus.ACTIVE || isGoingLive({ contestStatus, closesAt }, now) || othersChangeIt;
  return { answeredAt: now, checkAgainAt: soonestAfter(now, [closesAt, ...shownTimes, watched ? nextWatch(now) : null]) };
}

/** What a squares board's answer is asked for again by (#4400). */
export interface SquaresCheckFacts extends Pick<PicksCheckFacts, 'contestStatus' | 'closesAt' | 'settled'> {
  /** Whether the numbers are drawn, after which no box is claimed or cleared. */
  isDrawn: boolean;
  kickoff: Date | null;
}

/** When a squares board is read again: as an answer about picks, others changing an open board with each box claimed or cleared, and the draw. */
export function squaresCheckTimesOf({ isDrawn, kickoff, ...facts }: SquaresCheckFacts, now: Date): CheckTimes {
  return picksCheckTimesOf({ ...facts, othersChangeIt: facts.contestStatus === ContestStatus.OPEN && !isDrawn, shownTimes: [kickoff] }, now);
}

/** What one contest on a list says of when its rows change (#4401). */
export interface ListedCheckFacts {
  contestStatus: ContestStatus;
  /** When its entries close; null while it has no lock. */
  closesAt: Date | null;
  /** Every other time its rows change at: its first start, its later slots' locks and starts. */
  changeTimes: readonly (Date | null)[];
  /** Whether a row says something now that a time the list has not read will end: a week's picks still open on its later games. */
  changesUnseen: boolean;
}

/**
 * When a list of contests, or of entries in them, is read again (#4401): one time for the whole
 * list, the soonest that any of its rows changes at, from what the list has read. Every half
 * minute while a row changes at a time it has not: an open contest past its lock has still to go
 * live, or a week under way takes picks on its later games. Null when no row has a change ahead: a
 * live contest's own pages watch its results, not a list.
 */
export function listCheckTimesOf(contests: readonly ListedCheckFacts[], now: Date): CheckTimes {
  const watched = contests.some((contest) => contest.changesUnseen || isGoingLive(contest, now));
  return { answeredAt: now, checkAgainAt: soonestAfter(now, [...contests.flatMap(({ closesAt, changeTimes }) => [closesAt, ...changeTimes]), watched ? nextWatch(now) : null]) };
}

/**
 * When the rows of a contest the viewer has entered change (#4401): as each slot it covers locks
 * and starts, a cancelled one left out. `openSlots` are the slots waiting for picks now, of any
 * contest: one past its first lock closes with a later game, whose time the list has not read.
 */
export function enteredContestCheckFactsOf(contest: { status: ContestStatus; coveredSlots: readonly ContestCoveredSlot[] }, openSlots: readonly Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'locksAt'>[], now: Date): ListedCheckFacts {
  const slots = contest.coveredSlots.filter((slot) => slot.status !== SeasonSlotStatus.CANCELLED);
  const startingEventId = startingSlotOf(contest)?.sportEventId ?? null;
  const closingLocks = slots.flatMap((slot) => (slot.sportEventId === startingEventId && slot.locksAt !== null ? [slot.locksAt] : []));
  return {
    contestStatus: contest.status,
    closesAt: closingLocks.reduce<Date | null>((soonest, lock) => (soonest === null || lock < soonest ? lock : soonest), null),
    changeTimes: slots.flatMap((slot) => [slot.locksAt, slot.startsAt]),
    changesUnseen: openSlots.some((open) => open.locksAt !== null && open.locksAt <= now && slots.some((slot) => slot.contestSeasonSlotId === open.contestSeasonSlotId)),
  };
}

/** What a page of offers shows that a time ends: each offer's close, and its slot's start and end. */
export interface TimedOfferPage {
  offers: readonly { closesAt: Date | null; nextSlot: { startDate: Date | null; endDate: Date | null } }[];
}

/**
 * When event pages read at `readAt` next change: the soonest time after it that one of their offers
 * closes, or its slot starts or ends. Until then each page shows as it does now, so no copy of it
 * may be kept past it (#1181), and a list of them is read again then (#4401). Null when no offer
 * has a time ahead.
 */
export function eventPagesChangeAt(pages: readonly TimedOfferPage[], readAt: Date): Date | null {
  return soonestAfter(readAt, pages.flatMap((page) => page.offers.flatMap(({ closesAt, nextSlot }) => [closesAt, nextSlot.startDate, nextSlot.endDate])));
}

/** What Create contest's event list shows that a time ends. */
export interface TimedContestEventList {
  listings: readonly { event: { startDate: Date }; contestTypes: readonly { offerings: readonly { closesAt: Date | null; startsAt: Date | null }[] }[] }[];
  nextLaterStartDate: Date | null;
}

/**
 * When Create contest's event list read at `readAt` next changes (#4401): the soonest time after it
 * that what a setup offers on a listed event closes, at its slots' first lock, or that it or the
 * event starts, or that the next event further off comes within the Coming soon window. Null when nothing on it has a time ahead.
 */
export function contestEventListChangeAt({ listings, nextLaterStartDate }: TimedContestEventList, readAt: Date): Date | null {
  return soonestAfter(readAt, [
    ...listings.flatMap(({ event, contestTypes }) => [event.startDate, ...contestTypes.flatMap(({ offerings }) => offerings.flatMap(({ closesAt, startsAt }) => [closesAt, startsAt]))]),
    nextLaterStartDate === null ? null : comingSoonFrom(nextLaterStartDate),
  ]);
}

/**
 * When what can be made on one event is read again (#4401): the soonest time ahead that one
 * of its offerings closes, starts or ends, that the event starts, or that its next slot locks and
 * another is named next. Null when none is ahead.
 */
export function offeringsCheckTimesOf(event: { startDate: Date; nextSlotLocksAt: Date | null }, offerings: readonly { closesAt: Date | null; startsAt: Date | null; endsAt: Date | null }[], now: Date): CheckTimes {
  return { answeredAt: now, checkAgainAt: soonestAfter(now, [event.startDate, event.nextSlotLocksAt, ...offerings.flatMap(({ closesAt, startsAt, endsAt }) => [closesAt, startsAt, endsAt])]) };
}

/** An open contest past its lock, which the job queued for the lock has still to take live. */
function isGoingLive({ contestStatus, closesAt }: Pick<PicksCheckFacts, 'contestStatus' | 'closesAt'>, now: Date): boolean {
  return contestStatus === ContestStatus.OPEN && closesAt !== null && closesAt <= now;
}

function nextWatch(now: Date): Date {
  return new Date(now.getTime() + WATCH_EVERY_MS);
}
