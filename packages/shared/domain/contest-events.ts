/**
 * Multi-event contests (#713): the rules for reading a contest's events and an entry's status in
 * each covered slot (#2016), pure so the server and the web read them one way.
 */
import { ContestEntryStatus, SelectionType } from './enums';
import type { Contest, ContestCoveredSlot, ContestEntry } from './types';

/**
 * Which of a contest's covered slots its entries have a row for (#2016): `EVERY_SLOT`, a row per
 * covered slot, picked and submitted slot by slot (pick'em weeks, survivor weeks); `FIRST_SLOT`,
 * one row, for the first covered slot, standing for the whole contest (a bracket is submitted
 * once, a field contest never spans events).
 */
const ENTRY_SLOT_ROWS_BY_SELECTION_TYPE = {
  [SelectionType.TIERED]: 'FIRST_SLOT',
  [SelectionType.BUDGET_PICK]: 'FIRST_SLOT',
  [SelectionType.RANDOM_DRAW]: 'FIRST_SLOT',
  [SelectionType.PICK_EM]: 'EVERY_SLOT',
  [SelectionType.BRACKET]: 'FIRST_SLOT',
  [SelectionType.SURVIVOR]: 'EVERY_SLOT',
  [SelectionType.SQUARES]: 'FIRST_SLOT',
} as const satisfies Readonly<Record<SelectionType, 'EVERY_SLOT' | 'FIRST_SLOT'>>;

type EntrySlotContest = Pick<Contest, 'selectionType'> & { coveredSlots: readonly Pick<ContestCoveredSlot, 'contestSeasonSlotId'>[] };

/**
 * The one slot an entry has a row for, in a contest whose entries have one (`FIRST_SLOT`): its
 * first covered slot. Null in a contest with a row per slot, or one that covers none.
 */
export function entryOnlySlotOf(contest: EntrySlotContest): string | null {
  if (ENTRY_SLOT_ROWS_BY_SELECTION_TYPE[contest.selectionType] !== 'FIRST_SLOT') return null;
  return contest.coveredSlots.at(0)?.contestSeasonSlotId ?? null;
}

/** The covered slots (`contestSeasonSlotId`) an entry of the contest has a row for, in play order. */
export function entrySlotIdsOf(contest: EntrySlotContest): string[] {
  if (ENTRY_SLOT_ROWS_BY_SELECTION_TYPE[contest.selectionType] === 'EVERY_SLOT') return contest.coveredSlots.map((slot) => slot.contestSeasonSlotId);
  const only = entryOnlySlotOf(contest);
  return only === null ? [] : [only];
}

/**
 * The covered slot whose entry row holds an entry's status and tiebreaker for one of the contest's
 * events (#2016); null when the contest covers no slot of it. With a row per slot, the event's
 * first covered slot: until pick windows (#2016 part C) make each slot its own week, a pick'em or
 * survivor week is still its event, which a weekly league plays in one slot. With one row, that row.
 */
export function entrySlotOfEvent(contest: Pick<Contest, 'selectionType' | 'coveredSlots'>, sportEventId: string): string | null {
  if (!contest.coveredSlots.some((slot) => slot.sportEventId === sportEventId)) return null;
  if (ENTRY_SLOT_ROWS_BY_SELECTION_TYPE[contest.selectionType] === 'FIRST_SLOT') return entryOnlySlotOf(contest);
  return firstCoveredSlotOfEvent(contest, sportEventId);
}

/**
 * The event's first covered slot in play order (#2016); null when the contest covers none of it.
 * Until settlement and the leaderboard work slot by slot (#2016 part C, slice 18), an event's
 * settled standings and its shown board are kept on this one slot.
 */
export function firstCoveredSlotOfEvent(contest: Pick<Contest, 'coveredSlots'>, sportEventId: string): string | null {
  return contest.coveredSlots.find((slot) => slot.sportEventId === sportEventId)?.contestSeasonSlotId ?? null;
}

/** The event a covered slot of the contest sits in; null for a slot the contest does not cover. */
export function eventOfCoveredSlot(contest: Pick<Contest, 'coveredSlots'>, contestSeasonSlotId: string): string | null {
  return contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.sportEventId ?? null;
}

/**
 * The event an entry slot named by a route stands for (#2016): the slot's event, when the slot is
 * the one its event's entry rows are kept on (`entrySlotOfEvent`); null for any other slot.
 */
export function eventOfEntrySlot(contest: Pick<Contest, 'selectionType' | 'coveredSlots'>, contestSeasonSlotId: string): string | null {
  const sportEventId = eventOfCoveredSlot(contest, contestSeasonSlotId);
  return sportEventId !== null && entrySlotOfEvent(contest, sportEventId) === contestSeasonSlotId ? sportEventId : null;
}

/** The entry's status for one covered slot of its contest; a DRAFT when the entry has no row for it. */
export function contestEntrySlotStatus(
  entry: Pick<ContestEntry, 'slots'>,
  contestSeasonSlotId: string | null,
): ContestEntryStatus {
  return entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.status ?? ContestEntryStatus.DRAFT;
}

/** The entry's tiebreaker guess, kept on its row for one covered slot (#717, #2016); null until given. */
export function contestEntrySlotTiebreaker(
  entry: Pick<ContestEntry, 'slots'>,
  contestSeasonSlotId: string | null,
): number | null {
  return entry.slots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.tiebreakerValue ?? null;
}

/** Whether the entry has submitted at least one slot: what makes it count as an entry (#481). */
export function hasSubmittedAnySlot(entry: Pick<ContestEntry, 'slots'>): boolean {
  return entry.slots.some((slot) => slot.status === ContestEntryStatus.SUBMITTED);
}

/**
 * How many events a contest of each selection type may cover: 1 for a type played on one event,
 * null for a type that may cover several. A random draw deals one event's field, a bracket (#721)
 * is one knockout picked to its final, and squares (#711) is played on one game. The server
 * refuses more and the web offers no event change for these, both from this one table.
 */
export const MAX_EVENTS_BY_SELECTION_TYPE = {
  [SelectionType.TIERED]: null,
  [SelectionType.BUDGET_PICK]: null,
  [SelectionType.RANDOM_DRAW]: 1,
  [SelectionType.PICK_EM]: null,
  [SelectionType.BRACKET]: 1,
  [SelectionType.SURVIVOR]: null,
  [SelectionType.SQUARES]: 1,
} as const satisfies Readonly<Record<SelectionType, 1 | null>>;

/** A selection type whose contests cover exactly one event. */
export type OneEventSelectionType = {
  [Type in SelectionType]: (typeof MAX_EVENTS_BY_SELECTION_TYPE)[Type] extends 1 ? Type : never;
}[SelectionType];

/** Whether a contest of this selection type covers exactly one event, so its events never change. */
export function coversOneEvent(selectionType: SelectionType): selectionType is OneEventSelectionType {
  return MAX_EVENTS_BY_SELECTION_TYPE[selectionType] === 1;
}
