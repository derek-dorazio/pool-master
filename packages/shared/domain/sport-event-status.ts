import { type ProviderSyncKind, SeasonSlotStatus, SportEventStatus, StartPrecision } from '@poolmaster/contract';
import { SLOT_START_SYNC_KINDS, ownedByAdmin } from './hand-entry';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';
import { dayOnlyDay } from './lock-time';

/**
 * A sport event's declared status moves (#3160), keyed by the status it is in. `DRAFT` to
 * `SCHEDULED` is the release (#431), which only the release action takes, after its readiness
 * checks. A released event then follows its Season slots (#2013), whichever of the feed or a root
 * admin's slot action moved them. Nothing leaves COMPLETED or CANCELLED. `EventLifecycleService`
 * is the one caller of the move.
 */
export const SPORT_EVENT_STATUS_MOVES = {
  [SportEventStatus.DRAFT]: [SportEventStatus.SCHEDULED, SportEventStatus.CANCELLED],
  [SportEventStatus.SCHEDULED]: [SportEventStatus.IN_PROGRESS, SportEventStatus.CANCELLED],
  [SportEventStatus.IN_PROGRESS]: [SportEventStatus.COMPLETED, SportEventStatus.CANCELLED],
  [SportEventStatus.COMPLETED]: [],
  [SportEventStatus.CANCELLED]: [],
} as const satisfies StatusMoves<SportEventStatus>;

/** The status a sport event is created in: a draft until it is released. */
export const SPORT_EVENT_INITIAL_STATUS = SportEventStatus.DRAFT;

/** A declared move of a sport event's status: into `To`, or any declared move. */
export type SportEventStatusMove<To extends SportEventStatus = SportEventStatus> = To extends SportEventStatus
  ? ([To] extends [AnyStatusMove<typeof SPORT_EVENT_STATUS_MOVES>['to']] ? StatusMove<typeof SPORT_EVENT_STATUS_MOVES, To> : never)
  : never;

/** Statuses an event reaches only once it has started: under way, or over (finished or called off). */
const STARTED_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = [
  SportEventStatus.IN_PROGRESS,
  SportEventStatus.COMPLETED,
  SportEventStatus.CANCELLED,
];

/** Statuses that finish an event: its results are in, or will never come. Nothing moves out of them. */
export const FINISHED_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = [
  SportEventStatus.COMPLETED,
  SportEventStatus.CANCELLED,
];

/** Statuses of an event that is not over: still to release, to start, or under way. */
export const NOT_OVER_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = Object.values(SportEventStatus)
  .filter((status) => !FINISHED_SPORT_EVENT_STATUSES.includes(status));

/**
 * Whether an event has been released (#431): any status past DRAFT. Its tier-set slot's set was
 * released with it, so the set is locked (`isTierSetEditable`) and the slot is kept
 * (`tierSetChoice`).
 */
export function isEventReleased(event: { status: SportEventStatus }): boolean {
  return event.status !== SportEventStatus.DRAFT;
}

/**
 * Whether the viewer may read the event at all (#431): a draft is a root admin's alone, and to
 * anyone else it does not exist. The one rule for every read that names an event (#4228); a read
 * answers a hidden event exactly as it answers an unknown one.
 */
export function isEventVisibleTo(event: { status: SportEventStatus }, viewer: { isRootAdmin: boolean }): boolean {
  return viewer.isRootAdmin || isEventReleased(event);
}

/** Whether a move of an event's status is its release (#431): out of draft, to be played. */
export function isSportEventRelease({ from, to }: { from: SportEventStatus; to: SportEventStatus }): boolean {
  return from === SportEventStatus.DRAFT && to === SportEventStatus.SCHEDULED;
}

/**
 * Whether the event is released and not called off, whether or not it has been played: its contests
 * can go live, and its feed's results are ones it could hold.
 * Don't use for: whether it takes a result now (`eventTakesScores`, `eventTakesAdminResults`).
 */
export function isEventStanding(event: { status: SportEventStatus }): boolean {
  return isEventReleased(event) && event.status !== SportEventStatus.CANCELLED;
}

/** Statuses of an event released and not over: still to start, or under way. */
export const CURRENT_SPORT_EVENT_STATUSES: readonly SportEventStatus[] = NOT_OVER_SPORT_EVENT_STATUSES
  .filter((status) => isEventReleased({ status }));

/** Whether the status says the event has started: under way, finished or called off. */
function isSportEventStatusStarted(status: SportEventStatus): boolean {
  return STARTED_SPORT_EVENT_STATUSES.includes(status);
}

/** Whether the status finishes the event: completed or cancelled. */
export function isSportEventStatusFinished(status: SportEventStatus): boolean {
  return FINISHED_SPORT_EVENT_STATUSES.includes(status);
}

/**
 * Whether the event is past its contest cutoff: its start time has passed, or its status says it
 * has started or been called off. The server and the web both ask this one question (#117, #431).
 * A contest's window with no start yet (a later playoff round not yet scheduled, #2013) has started
 * only once its status says so.
 */
export function hasSportEventStarted(
  event: { status: SportEventStatus; startDate: Date | string | null },
  now: Date,
): boolean {
  if (isSportEventStatusStarted(event.status)) return true;
  if (event.startDate === null) return false;
  const startsAt = typeof event.startDate === 'string' ? Date.parse(event.startDate) : event.startDate.getTime();
  return startsAt <= now.getTime();
}

/** A Season slot as the "has it started" rule reads it: its status, its posted start (null before the sync places one) and how precise it is, and whether it is test data. */
export interface SeasonSlotStartTiming {
  status: SeasonSlotStatus;
  startsAt: Date | null;
  startsAtPrecision: StartPrecision | null;
  isTestData: boolean;
}

/**
 * An event as the slot start rules read it: its own timing, and the provider each kind it takes is
 * synced from (a test event only the kinds loaded as documents for it, #3290).
 */
export interface SlotEventTiming {
  status: SportEventStatus;
  startDate: Date | string | null;
  kindSyncProviders: readonly { syncKind: ProviderSyncKind }[];
}

/**
 * Whether a Season slot's dates are a root admin's (#3706): a test slot whose event no provider
 * feeds its start, by the one "is this fact fed" rule (`ownedByAdmin`). Its event was made by
 * hand and a root admin moves it, so the slot goes by its event's timing. A test slot loaded as
 * documents is fed, and is dated and started as any fed slot.
 */
export function isSlotDatedByHand(slot: Pick<SeasonSlotStartTiming, 'isTestData'>, event: Pick<SlotEventTiming, 'kindSyncProviders'>): boolean {
  return ownedByAdmin({ testEvent: slot.isTestData, fedKinds: event.kindSyncProviders.map((each) => each.syncKind) }, SLOT_START_SYNC_KINDS);
}

/**
 * The slot statuses that say a slot with a day-only start has started (#3097): its Matches are
 * under way or over. A day with no time is a missing time (Derek 12-22, #3260), so the day alone
 * never starts a slot; until a time arrives from the feed or a root admin, its play does.
 */
export const DAY_ONLY_SLOT_STARTED_STATUSES: readonly SeasonSlotStatus[] = [SeasonSlotStatus.IN_PROGRESS, SeasonSlotStatus.COMPLETED];

/**
 * The one rule for whether a Season slot has started (#2013, #2049, #3010), which a contest's
 * cutoff, a draft that can never open and a release's next slot all read: picks lock at the posted
 * start. A synced slot has started once, not cancelled, its posted start (`startsAt`, its first
 * game's scheduled start) has passed, however late the feed is; the feed's status never decides
 * it, so a slot the feed calls under way early has not started until its posted start. One with no
 * posted start yet is not scheduled, so it has not. A posted start that is a day only (#3097) is a
 * missing time: the day never starts the slot; it has started once its play is under way or over
 * (`DAY_ONLY_SLOT_STARTED_STATUSES`), until a time arrives. The feed keeps `startsAt` current while a game
 * moves before it starts. A test slot whose dates are a root admin's (`isSlotDatedByHand`) goes by
 * its event's timing, which they move by hand; one loaded as documents is fed and starts as any fed
 * slot (#3706). The reads that pick rows by it use the same rule
 * as Prisma filters (`prisma-season-slot-started.ts`).
 */
export function hasSeasonSlotStarted(
  slot: SeasonSlotStartTiming,
  event: SlotEventTiming,
  now: Date,
): boolean {
  if (isSlotDatedByHand(slot, event)) return hasSportEventStarted(event, now);
  if (slot.status === SeasonSlotStatus.CANCELLED || slot.startsAt === null) return false;
  // A day-only start is a missing time (#3097): only the slot's own play starts it.
  if (slot.startsAtPrecision === StartPrecision.DATE) return DAY_ONLY_SLOT_STARTED_STATUSES.includes(slot.status);
  return slot.startsAt.getTime() <= now.getTime();
}

/**
 * When a Season slot is due to start (#3097): its posted start, or for a day-only start the
 * beginning of its day in the sport league's time zone (`dayOnlyDay`), or null with no posted
 * start. Due is not started: a day-only slot is due from its day's first moment, but has not started
 * until its play does (`hasSeasonSlotStarted`).
 */
export function seasonSlotDueAt(slot: Pick<SeasonSlotStartTiming, 'startsAt' | 'startsAtPrecision'>, timeZone: string): Date | null {
  if (slot.startsAt === null) return null;
  return slot.startsAtPrecision === StartPrecision.DATE ? dayOnlyDay(slot.startsAt, timeZone).begins : slot.startsAt;
}

/**
 * When a Season slot's play is over by (#3570): a timed end at its instant; a day-only end
 * (`StartPrecision.DATE`, stored at 00:00 UTC of its last day) at the end of that day in the sport
 * league's time zone (`dayOnlyDay`), never the stored instant; null with no end. Every reader of
 * a slot's end as a time (past its end, quiet since its end, the correction window, the cup's
 * crowning) reads it here.
 */
export function seasonSlotEndsBy(slot: { endsAt: Date | null; endsAtPrecision: StartPrecision | null }, timeZone: string): Date | null {
  return endsByOf(slot.endsAt, slot.endsAtPrecision, timeZone);
}

/**
 * When a sport event is over by (#3570): its end at its instant when timed; a day-only end (a
 * slotless feed's end date, or its latest slot's day-only end) at the end of that day in the sport
 * league's time zone (`dayOnlyDay`); null with no end. Its correction window counts from here
 * (`eventTakesScores`, `eventSyncKindsOf`), and the adapters read an event's `endsBy` through it.
 */
export function sportEventEndsBy(event: { endDate: Date | null; endDatePrecision: StartPrecision | null }, timeZone: string): Date | null {
  return endsByOf(event.endDate, event.endDatePrecision, timeZone);
}

/** An end as a time: a day-only one at the end of its day in the zone, a timed one at its instant. */
function endsByOf(end: Date | null, precision: StartPrecision | null, timeZone: string): Date | null {
  if (end === null) return null;
  return precision === StartPrecision.DATE ? dayOnlyDay(end, timeZone).ends : end;
}

/**
 * Of Season slots still to start, those due first in each league (#3537): the earliest by their
 * due time (`seasonSlotDueAt`) in their league's time zone, never by the stored instant, which for a
 * day-only start is its day's 00:00 UTC and would beat a timed slot earlier that day. A tie keeps
 * every slot due at that moment. A slot with no posted start is never due first.
 */
export function slotsDueFirstByLeague<T extends { sportLeagueId: string } & Pick<SeasonSlotStartTiming, 'startsAt' | 'startsAtPrecision'>>(
  slots: readonly T[],
  timeZoneOf: (slot: T) => string,
): T[] {
  const due = slots.flatMap((slot) => {
    const dueAt = seasonSlotDueAt(slot, timeZoneOf(slot));
    return dueAt === null ? [] : [{ slot, dueAt: dueAt.getTime() }];
  });
  const first = new Map<string, number>();
  for (const { slot, dueAt } of due) first.set(slot.sportLeagueId, Math.min(first.get(slot.sportLeagueId) ?? dueAt, dueAt));
  return due.filter(({ slot, dueAt }) => first.get(slot.sportLeagueId) === dueAt).map(({ slot }) => slot);
}

/** Whether a Season slot's end has passed by `now` (#3570), read as a time by `seasonSlotEndsBy`; never with no end. */
export function hasSeasonSlotEnded(slot: { endsAt: Date | null; endsAtPrecision: StartPrecision | null }, timeZone: string, now: Date): boolean {
  const endsBy = seasonSlotEndsBy(slot, timeZone);
  return endsBy !== null && endsBy.getTime() <= now.getTime();
}

/**
 * The one rule for whether a Season slot is due to start (#3097): it has started by the one rule
 * (`hasSeasonSlotStarted`), or, not cancelled, its due time (`seasonSlotDueAt`) has come. The readers
 * that ask when play is expected rather than whether it is under way read it: the next slot to start,
 * the slot whose start webhook or sync is due, the slot in progress for an overdue load, and the slots
 * whose games should be placed. A slot dated by hand goes by its event's timing, as the started rule does.
 */
export function isSeasonSlotDue(
  slot: SeasonSlotStartTiming,
  event: SlotEventTiming,
  timeZone: string,
  now: Date,
): boolean {
  if (hasSeasonSlotStarted(slot, event, now)) return true;
  if (isSlotDatedByHand(slot, event) || slot.status === SeasonSlotStatus.CANCELLED) return false;
  const dueAt = seasonSlotDueAt(slot, timeZone);
  return dueAt !== null && dueAt.getTime() <= now.getTime();
}

