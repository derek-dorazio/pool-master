/**
 * Multi-event contests (#713): the rules for reading a contest's events and an entry's status in
 * each covered slot (#2016), pure so the server and the web read them one way.
 */
import { ContestEntryStatus, ContestType } from '@poolmaster/contract';
import type { Contest, ContestCoveredSlot, ContestEntry } from './types';
import { firstAndLastBy } from './list-picks';
import type { ContestRoundCoverage } from './template-coverage';

/**
 * Which of a contest's covered slots its entries have a row for (#2016): `EVERY_SLOT`, a row per
 * covered slot, picked and submitted slot by slot (pick'em weeks, survivor weeks); `FIRST_SLOT`,
 * one row, for the first covered slot, standing for the whole contest (a bracket is submitted
 * once, a field contest never spans events).
 */
const ENTRY_SLOT_ROWS_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: 'FIRST_SLOT',
  [ContestType.BUDGET_PICK]: 'FIRST_SLOT',
  [ContestType.RANDOM_DRAW]: 'FIRST_SLOT',
  [ContestType.PICK_EM]: 'EVERY_SLOT',
  [ContestType.BRACKET]: 'FIRST_SLOT',
  [ContestType.SURVIVOR]: 'EVERY_SLOT',
  [ContestType.SQUARES]: 'FIRST_SLOT',
  [ContestType.CLUTCH_CARD]: 'FIRST_SLOT',
} as const satisfies Readonly<Record<ContestType, 'EVERY_SLOT' | 'FIRST_SLOT'>>;

type EntrySlotContest = Pick<Contest, 'contestType'> & { coveredSlots: readonly Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'playOrder'>[] };

/**
 * The covered slot a contest starts on: the first by `playOrder`, whatever order the list is in.
 * Its event (`sportEventId`) is the one the contest starts on, null while no event plays the slot:
 * a later slot's event never stands in for it. Undefined for a contest that covers no slot. The
 * one pick of where a contest starts: its lock and first start, the event it goes live on, its
 * salary cap, and the one slot a contest picked once keeps its entries' rows on.
 * Don't use for: the slot a page opens on now (`currentCoveredSlot`), or an event's own first
 * covered slot (`firstCoveredSlotOfEvent`).
 */
export function startingSlotOf<Slot extends Pick<ContestCoveredSlot, 'playOrder'>>(contest: { readonly coveredSlots: readonly Slot[] }): Slot | undefined {
  return firstAndLastBy(contest.coveredSlots, (left, right) => left.playOrder - right.playOrder)?.first;
}

/**
 * The one slot an entry has a row for, in a contest whose entries have one (`FIRST_SLOT`): its
 * starting slot (`startingSlotOf`). Null in a contest with a row per slot, or one that covers none.
 */
export function entryOnlySlotOf(contest: EntrySlotContest): string | null {
  if (ENTRY_SLOT_ROWS_BY_CONTEST_TYPE[contest.contestType] !== 'FIRST_SLOT') return null;
  return startingSlotOf(contest)?.contestSeasonSlotId ?? null;
}

/**
 * Whether the contest's entries pick and submit slot by slot (`EVERY_SLOT`, #2016): each covered
 * slot is then its own pick window. Otherwise the contest has one window, over all its slots.
 */
export function picksSlotBySlot(contest: Pick<Contest, 'contestType'>): boolean {
  return ENTRY_SLOT_ROWS_BY_CONTEST_TYPE[contest.contestType] === 'EVERY_SLOT';
}

/** The covered slots (`contestSeasonSlotId`) an entry of the contest has a row for, in play order. */
export function entrySlotIdsOf(contest: EntrySlotContest): string[] {
  if (ENTRY_SLOT_ROWS_BY_CONTEST_TYPE[contest.contestType] === 'EVERY_SLOT') return contest.coveredSlots.map((slot) => slot.contestSeasonSlotId);
  const only = entryOnlySlotOf(contest);
  return only === null ? [] : [only];
}

/**
 * The entry slot that holds an entry's status, picks and tiebreaker for one covered slot of the
 * contest (#2016, 18.A0): the slot itself in a contest picked slot by slot (a ONE_EVENT season's
 * week 5 is its own row, not week 1's), else the contest's one entry slot. Null for a slot the
 * contest does not cover.
 */
export function entrySlotOfCoveredSlot(contest: EntrySlotContest, contestSeasonSlotId: string): string | null {
  if (!contest.coveredSlots.some((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)) return null;
  return picksSlotBySlot(contest) ? contestSeasonSlotId : entryOnlySlotOf(contest);
}

/**
 * The event's first covered slot in play order (#2016); null when the contest covers none of it.
 * Until settlement works slot by slot (18.A), a contest picked once keeps an event's settled
 * standings and its shown board on this one slot.
 */
export function firstCoveredSlotOfEvent(contest: Pick<Contest, 'coveredSlots'>, sportEventId: string): string | null {
  return contest.coveredSlots.find((slot) => slot.sportEventId === sportEventId)?.contestSeasonSlotId ?? null;
}

/** The event a covered slot of the contest sits in; null for a slot the contest does not cover. */
export function eventOfCoveredSlot(contest: Pick<Contest, 'coveredSlots'>, contestSeasonSlotId: string): string | null {
  return contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.sportEventId ?? null;
}

/**
 * What one entry slot of a contest stands for (#2016, 18.A0): the event it is played in, the
 * covered slots its window closes on, and the slot definitions whose games it picks. A contest
 * picked slot by slot (`EVERY_SLOT`) has each covered slot as an entry slot of its own, on its own
 * games and its own window, whatever event plays it (a ONE_EVENT season's week 5 is week 5, not
 * the season). A contest picked once has its one entry slot stand for every covered slot. Null for
 * a slot that is no entry slot of the contest.
 */
export interface EntrySlotScope {
  sportEventId: string;
  coveredSlots: ContestCoveredSlot[];
  coverage: ContestRoundCoverage;
}

export function entrySlotScope(
  contest: Pick<Contest, 'contestType' | 'coveredSlots' | 'coveredSlotDefinitionIds'>,
  contestSeasonSlotId: string,
): EntrySlotScope | null {
  const covered = contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId);
  if (covered === undefined || covered.sportEventId === null) return null;
  if (picksSlotBySlot(contest)) {
    return { sportEventId: covered.sportEventId, coveredSlots: [covered], coverage: { slotDefinitionIds: [covered.slotDefinitionId] } };
  }
  if (entryOnlySlotOf(contest) !== contestSeasonSlotId) return null;
  return { sportEventId: covered.sportEventId, coveredSlots: [...contest.coveredSlots], coverage: { slotDefinitionIds: contest.coveredSlotDefinitionIds } };
}

/** An entry's status on each slot it has a row for, and nothing else the row holds. */
export interface EntrySlotStatuses {
  slots: readonly Pick<ContestEntry['slots'][number], 'contestSeasonSlotId' | 'status'>[];
}

/** The entry's status for one covered slot of its contest; a DRAFT when the entry has no row for it. */
export function contestEntrySlotStatus(
  entry: EntrySlotStatuses,
  contestSeasonSlotId: string | null,
): ContestEntryStatus {
  return entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.status ?? ContestEntryStatus.DRAFT;
}

/**
 * Whether the entry is submitted for one covered slot of its contest, so it plays that slot and is
 * ranked on it.
 * Don't use for: whether it has entered the contest at all (`hasEntered`).
 */
export function isEntrySubmittedOn(entry: EntrySlotStatuses, contestSeasonSlotId: string | null): boolean {
  return contestEntrySlotStatus(entry, contestSeasonSlotId) === ContestEntryStatus.SUBMITTED;
}

/** The entry's tiebreaker guess, kept on its row for one covered slot (#717, #2016); null until given. */
export function contestEntrySlotTiebreaker(
  entry: Pick<ContestEntry, 'slots'>,
  contestSeasonSlotId: string | null,
): number | null {
  return entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.tiebreakerValue ?? null;
}

/** When the entry submitted one covered slot of its contest (#2600); null while it is not submitted. */
export function contestEntrySlotSubmittedAt(
  entry: Pick<ContestEntry, 'slots'>,
  contestSeasonSlotId: string | null,
): Date | null {
  return entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.submittedAt ?? null;
}

/**
 * How many events a contest of each contest type may cover: 1 for a type played on one event,
 * null for a type that may cover several. A random draw deals one event's field, a bracket (#721)
 * is one knockout picked to its final, and squares (#711) is played on one game. The server
 * refuses more and the web offers no event change for these, both from this one table.
 */
export const MAX_EVENTS_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: null,
  [ContestType.BUDGET_PICK]: null,
  [ContestType.RANDOM_DRAW]: 1,
  [ContestType.PICK_EM]: null,
  [ContestType.BRACKET]: 1,
  [ContestType.SURVIVOR]: null,
  [ContestType.SQUARES]: 1,
  // A card covers slots of one event (#2030).
  [ContestType.CLUTCH_CARD]: 1,
} as const satisfies Readonly<Record<ContestType, 1 | null>>;

/** A contest type whose contests cover exactly one event. */
export type OneEventContestType = {
  [Type in ContestType]: (typeof MAX_EVENTS_BY_CONTEST_TYPE)[Type] extends 1 ? Type : never;
}[ContestType];

/** Whether a contest of this contest type covers exactly one event, so its events never change. */
export function coversOneEvent(contestType: ContestType): contestType is OneEventContestType {
  return MAX_EVENTS_BY_CONTEST_TYPE[contestType] === 1;
}

/**
 * Whether a contest of each contest type is played on one game its commissioner chooses as they
 * create it (#711, #4378): squares, whose grid is that game's score. Any other type plays every game
 * of the slots it covers.
 */
const NEEDS_GAME_BY_CONTEST_TYPE = {
  [ContestType.TIERED]: false,
  [ContestType.BUDGET_PICK]: false,
  [ContestType.RANDOM_DRAW]: false,
  [ContestType.PICK_EM]: false,
  [ContestType.BRACKET]: false,
  [ContestType.SURVIVOR]: false,
  [ContestType.SQUARES]: true,
  [ContestType.CLUTCH_CARD]: false,
} as const satisfies Readonly<Record<ContestType, boolean>>;

/** Whether a contest of this contest type is created on a game the commissioner chooses (`NEEDS_GAME_BY_CONTEST_TYPE`): Create contest refuses one without it, and any other type with one. */
export function needsGameChosen(contestType: ContestType): boolean {
  return NEEDS_GAME_BY_CONTEST_TYPE[contestType];
}

/**
 * Whose window a slot's picks follow (#2016): `SLOT`, its own, for a contest picked slot by slot
 * (pick'em and survivor weeks); `CONTEST`, the contest's one window, closing at its first covered
 * Game, for a contest picked once (a bracket over four rounds, a field contest).
 */
export const PickWindowScope = { SLOT: 'SLOT', CONTEST: 'CONTEST' } as const;
export type PickWindowScope = (typeof PickWindowScope)[keyof typeof PickWindowScope];
