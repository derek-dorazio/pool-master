/**
 * Which rows a root admin's override holds (#3499; rules/domain-model-conventions-rules.md §17
 * *A fed value and an admin's override*): the one question every writer asks before it removes
 * rows. A writer never deletes a row a standing override (OPEN or KEPT_OVER_FEED) is keyed to. It
 * keeps the row and raises the override's FEED_DISAGREES_WITH_OVERRIDE warning, and the rest of
 * its write goes on. The override's subject key refuses the delete (ON DELETE RESTRICT) if a writer
 * forgets.
 */
import type { AdminOverrideRepository } from '@poolmaster/shared/db';
import { AdminOverrideSubject, type AdminOverrideRecord, type StandingAdminOverride } from '@poolmaster/shared/domain';

/** The rows of a batch that standing overrides hold, and those overrides. */
export interface RowsHeldByOverrides {
  held: ReadonlySet<string>;
  overrides: readonly StandingAdminOverride[];
}

/**
 * Which of these field rows of one event a standing override holds: one on the row itself, or on its tier or
 * price in any slot's set (#3287). Two reads for the batch, none for no rows.
 */
export async function fieldRowsHeldByOverrides(
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOn' | 'standingOverridesOnValuationsOf'>,
  sportEventId: string,
  rowIds: readonly string[],
): Promise<RowsHeldByOverrides> {
  if (rowIds.length === 0) return { held: new Set(), overrides: [] };
  const [onRows, onValuations] = await Promise.all([overrides.standingOverridesOn(AdminOverrideSubject.FIELD_ROW, rowIds), overrides.standingOverridesOnValuationsOf(sportEventId, rowIds)]);
  const standing = [...onRows, ...onValuations];
  return { held: new Set(standing.map(fieldRowOfOverride)), overrides: standing };
}

/** The field row an override of a field row, or of its tier or price, is about; an override of anything else was asked by mistake. */
function fieldRowOfOverride({ id, where }: StandingAdminOverride): string {
  switch (where.subject) {
    case AdminOverrideSubject.FIELD_ROW:
    case AdminOverrideSubject.SLOT_VALUATION:
      return where.sportEventParticipantId;
    case AdminOverrideSubject.GAME:
    case AdminOverrideSubject.GAME_SIDE:
    case AdminOverrideSubject.GAME_PLAYER_STAT:
      throw new Error(`Admin override ${id} is of a Game, read as a field row's.`);
    case AdminOverrideSubject.SEASON:
      throw new Error(`Admin override ${id} is of a Season, read as a field row's.`);
    case AdminOverrideSubject.PARTICIPANT:
      throw new Error(`Admin override ${id} is of a participant, read as a field row's.`);
    case AdminOverrideSubject.SEASON_SLOT:
      throw new Error(`Admin override ${id} is of a Season slot, read as a field row's.`);
    case AdminOverrideSubject.EVENT:
      throw new Error(`Admin override ${id} is of an event's own fact, read as a field row's.`);
  }
}

/** The Games of a batch that overrides hold, and those overrides. */
export interface GamesHeldByOverrides {
  held: ReadonlySet<string>;
  overrides: readonly AdminOverrideRecord[];
}

/**
 * Which of these Games an override holds, on the Game or on a side of it, of any status (#3500): a
 * closed override still offers its actions on the Findings page, and its key refuses the delete. A
 * writer that replaces Games whole (the bracket reload) keeps each one held. One read for the
 * batch, none for no Games.
 */
export async function gamesHeldByOverrides(
  overrides: Pick<AdminOverrideRepository, 'overridesOnGames'>,
  gameIds: readonly string[],
): Promise<GamesHeldByOverrides> {
  const found = await overrides.overridesOnGames(gameIds);
  return { held: new Set(found.map(gameOfOverride)), overrides: found };
}

/** The Game an override of a Game or of a side of one is keyed by; an override of anything else was asked by mistake. */
function gameOfOverride({ id, where }: AdminOverrideRecord): string {
  switch (where.subject) {
    case AdminOverrideSubject.GAME:
    case AdminOverrideSubject.GAME_SIDE:
    case AdminOverrideSubject.GAME_PLAYER_STAT:
      return where.gameId;
    case AdminOverrideSubject.FIELD_ROW:
    case AdminOverrideSubject.SLOT_VALUATION:
      throw new Error(`Admin override ${id} is of a field row or its valuation, read as a Game's.`);
    case AdminOverrideSubject.SEASON:
      throw new Error(`Admin override ${id} is of a Season, read as a Game's.`);
    case AdminOverrideSubject.SEASON_SLOT:
      throw new Error(`Admin override ${id} is of a Season slot, read as a Game's.`);
    case AdminOverrideSubject.PARTICIPANT:
      throw new Error(`Admin override ${id} is of a participant, read as a Game's.`);
    case AdminOverrideSubject.EVENT:
      throw new Error(`Admin override ${id} is of an event's own fact, read as a Game's.`);
  }
}
