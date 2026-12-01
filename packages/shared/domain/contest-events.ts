/**
 * Multi-event contests (#713): the rules for reading a contest's events and an entry's status in
 * each, pure so the server and the web read them one way.
 */
import { ContestEntryStatus, ContestType } from './enums';
import type { ContestEntry } from './types';

/** The entry's status for one event of its contest; a DRAFT when the entry has no row for it. */
export function contestEntryEventStatus(
  entry: Pick<ContestEntry, 'events'>,
  sportEventId: string,
): ContestEntryStatus {
  return entry.events.find((event) => event.sportEventId === sportEventId)?.status ?? ContestEntryStatus.DRAFT;
}

/** The entry's tiebreaker guess for one event of a prediction contest (#717); null until given. */
export function contestEntryEventTiebreaker(
  entry: Pick<ContestEntry, 'events'>,
  sportEventId: string,
): number | null {
  return entry.events.find((event) => event.sportEventId === sportEventId)?.tiebreakerValue ?? null;
}

/** Whether the entry has submitted at least one event: what makes it count as an entry (#481). */
export function hasSubmittedAnyEvent(entry: Pick<ContestEntry, 'events'>): boolean {
  return entry.events.some((event) => event.status === ContestEntryStatus.SUBMITTED);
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
} as const satisfies Readonly<Record<ContestType, 1 | null>>;

/** A contest type whose contests cover exactly one event. */
export type OneEventContestType = {
  [Type in ContestType]: (typeof MAX_EVENTS_BY_CONTEST_TYPE)[Type] extends 1 ? Type : never;
}[ContestType];

/** Whether a contest of this contest type covers exactly one event, so its events never change. */
export function coversOneEvent(contestType: ContestType): contestType is OneEventContestType {
  return MAX_EVENTS_BY_CONTEST_TYPE[contestType] === 1;
}
