/**
 * Multi-event contests (#713): the rules for reading a contest's events and an entry's status in
 * each covered slot (#2016), pure so the server and the web read them one way.
 */
import { ContestEntryStatus } from '@poolmaster/contract';
import type { ContestTypeDefinition } from './contest-type-definition';
import type { Contest, ContestCoveredSlot, ContestEntry } from './types';
import { firstAndLastBy } from './list-picks';
import type { ContestRoundCoverage } from './template-coverage';

/** A contest with whether its type's entries have a row for every covered slot, or one (`ContestTypeDefinition.picksSlotBySlot`, #2016). */
export interface ContestPickedBySlot { readonly typeDefinition: Pick<ContestTypeDefinition, 'picksSlotBySlot'> }

type EntrySlotContest = ContestPickedBySlot & { coveredSlots: readonly Pick<ContestCoveredSlot, 'contestSeasonSlotId' | 'playOrder'>[] };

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
 * The one slot an entry has a row for, in a contest whose entries have one (not `picksSlotBySlot`): its
 * starting slot (`startingSlotOf`). Null in a contest with a row per slot, or one that covers none.
 */
export function entryOnlySlotOf(contest: EntrySlotContest): string | null {
  if (contest.typeDefinition.picksSlotBySlot) return null;
  return startingSlotOf(contest)?.contestSeasonSlotId ?? null;
}

/** The covered slots (`contestSeasonSlotId`) an entry of the contest has a row for, in play order. */
export function entrySlotIdsOf(contest: EntrySlotContest): string[] {
  if (contest.typeDefinition.picksSlotBySlot) return contest.coveredSlots.map((slot) => slot.contestSeasonSlotId);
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
  return contest.typeDefinition.picksSlotBySlot ? contestSeasonSlotId : entryOnlySlotOf(contest);
}

/**
 * The event's first covered slot in play order (#2016); null when the contest covers none of it.
 * Until settlement works slot by slot (18.A), a contest picked once keeps an event's settled
 * standings and its shown board on this one slot.
 */
export function firstCoveredSlotOfEvent(contest: Pick<Contest, 'coveredSlots'>, sportEventId: string): string | null {
  return contest.coveredSlots.find((slot) => slot.sportEventId === sportEventId)?.contestSeasonSlotId ?? null;
}

/**
 * Whether the contest ranks its entries in more than one part, each with a result of its own: its
 * covered slots in a contest picked slot by slot (a season's weeks, whatever events play them), else
 * its events, whose slots a lineup is ranked over together. With one part its result is the contest's.
 */
export function hasSeveralResults(contest: ContestPickedBySlot & Pick<Contest, 'coveredSlots'>): boolean {
  if (contest.typeDefinition.picksSlotBySlot) return contest.coveredSlots.length > 1;
  return new Set(contest.coveredSlots.flatMap(({ sportEventId }) => sportEventId ?? [])).size > 1;
}

/** The event a covered slot of the contest sits in; null for a slot the contest does not cover. */
export function eventOfCoveredSlot(contest: Pick<Contest, 'coveredSlots'>, contestSeasonSlotId: string): string | null {
  return contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId)?.sportEventId ?? null;
}

/**
 * What one entry slot of a contest stands for (#2016, 18.A0): the event it is played in, the
 * covered slots its window closes on, and the slot definitions whose games it picks. A contest
 * picked slot by slot (`picksSlotBySlot`) has each covered slot as an entry slot of its own, on its own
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
  contest: ContestPickedBySlot & Pick<Contest, 'coveredSlots' | 'coveredSlotDefinitionIds'>,
  contestSeasonSlotId: string,
): EntrySlotScope | null {
  const covered = contest.coveredSlots.find((slot) => slot.contestSeasonSlotId === contestSeasonSlotId);
  if (covered === undefined || covered.sportEventId === null) return null;
  if (contest.typeDefinition.picksSlotBySlot) {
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
 * The entry's status on a covered slot of its contest, read from the row that holds it
 * (`entrySlotOfCoveredSlot`): that slot's own in a contest picked slot by slot, else the entry's one row.
 * Don't use for: a status already asked for by the entry's own row (`contestEntrySlotStatus`).
 */
export function entryStatusOnCoveredSlot(contest: EntrySlotContest, entry: EntrySlotStatuses, contestSeasonSlotId: string): ContestEntryStatus {
  return contestEntrySlotStatus(entry, entrySlotOfCoveredSlot(contest, contestSeasonSlotId));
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
 * Whose window a slot's picks follow (#2016): `SLOT`, its own, for a contest picked slot by slot
 * (pick'em and survivor weeks); `CONTEST`, the contest's one window, closing at its first covered
 * Game, for a contest picked once (a bracket over four rounds, a field contest).
 */
export const PickWindowScope = { SLOT: 'SLOT', CONTEST: 'CONTEST' } as const;
export type PickWindowScope = (typeof PickWindowScope)[keyof typeof PickWindowScope];
