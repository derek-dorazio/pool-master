/**
 * What a provider's list of games may still decide when one of its games could not be read (#4602).
 * Every writer that works a fact out from the list as a whole asks here; none tests the list itself.
 *
 * - A Game already stored is found by its provider id, so it is scored and dated whatever happened
 *   to its neighbour.
 * - Nothing is concluded by absence: no game is dropped, and no stored id is re-issued, because the
 *   list does not show it.
 * - A series' games are numbered and placed only from a list in which every row of that series, or
 *   every row where the series cannot be named, was read.
 * - A Season's slot takes its dates, and its event, only from a slate in which every game that may be
 *   its own was read.
 */

import { samePlace, SyncRowFailureReason, SyncWriteDisposition, SyncWriteSubject, type ProviderCode, type ProviderPlace } from '@poolmaster/shared/domain';
import type { ProviderGameTeams } from '@poolmaster/shared/dto';
import type { FailedSyncRow } from './sync-write-diagnostics';

/** A game the provider sent that could not be read, as far as it names itself. */
export interface UnreadGame {
  /** Its FAILED row, under the provider's id for the game where that much of it read. */
  failedRow: FailedSyncRow;
  /** Its two teams by the provider's ids; null where either did not read. */
  teams: ProviderGameTeams | null;
}

/** One series as a writer knows it: its two teams by the provider's ids, and the ids its stored Games hold. */
export interface KnownSeries {
  teams: ProviderGameTeams;
  storedGameIds: ReadonlySet<string>;
}

/**
 * Whether a list's unread games leave a series' games unnumbered: one of them is the series' by the
 * stored Game that holds its id, or by its two teams, or cannot be tied to any series. `isStored`
 * says whether any Game of the event holds a provider id. A game on its own never waits this way:
 * ask `hasUnreadOfPair`.
 */
export function seriesWaitsOnUnread(unread: readonly UnreadGame[], series: KnownSeries, isStored: (providerGameId: string) => boolean): boolean {
  return unread.some(({ failedRow: { externalId }, teams }) => {
    if (externalId !== undefined && isStored(externalId)) return series.storedGameIds.has(externalId);
    return teams === null || sameTeams(teams, series.teams);
  });
}

/**
 * Whether one of a list's unread games is another game of these two teams that no Game holds yet, so
 * the one that read cannot be taken for the match the pair has: either of them may be it.
 */
export function hasUnreadOfPair(unread: readonly UnreadGame[], pair: ProviderGameTeams, isStored: (providerGameId: string) => boolean): boolean {
  return unread.some(({ failedRow: { externalId }, teams }) => teams !== null && sameTeams(teams, pair) && !(externalId !== undefined && isStored(externalId)));
}

/** Whether a stored id may still be in the provider's list, though no game that read has it: its own row did not read, or one that names no id did not. */
export function mayStillBeListed(unread: readonly UnreadGame[], providerGameId: string): boolean {
  return unread.some(({ failedRow: { externalId } }) => externalId === undefined || externalId === providerGameId);
}

/**
 * Whether a slot its games reach by `place` waits on a slate's unread games, by the place each names
 * (null where that much of it did not read): one of the slot's own place, or one that may be any
 * slot's. A slot its games reach by no place (a date window's) waits on every one: which slot an
 * unread game belongs to is then told by its date and teams, which did not read.
 */
export function slotWaitsOnUnread(unreadPlaces: ReadonlyArray<ProviderPlace | null>, place: ProviderPlace | null): boolean {
  return unreadPlaces.some((unread) => unread === null || place === null || samePlace(unread, place));
}

/** The FAILED row of a game new to a series that waits (`seriesWaitsOnUnread`). */
export function seriesNotWholeRow(externalId: string, providerCode: ProviderCode): FailedSyncRow {
  return {
    entityType: SyncWriteSubject.SPORT_EVENT_ROUND_MATCH_GAME,
    disposition: SyncWriteDisposition.FAILED,
    failureReason: SyncRowFailureReason.SERIES_NOT_WHOLE,
    error: 'Another game that could not be read may be of this series, whose games are numbered from all of them.',
    providerCode,
    externalId,
  };
}

/** Two teams, whichever is at home. */
function sameTeams(left: ProviderGameTeams, right: ProviderGameTeams): boolean {
  return (left.homeExternalId === right.homeExternalId && left.awayExternalId === right.awayExternalId)
    || (left.homeExternalId === right.awayExternalId && left.awayExternalId === right.homeExternalId);
}
