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

/** Which of these rows of one kind a standing override holds: one read for the batch, none for no rows. */
export async function rowsHeldByOverrides(
  overrides: Pick<AdminOverrideRepository, 'standingOverridesOn'>,
  subject: AdminOverrideSubject,
  rowIds: readonly string[],
): Promise<RowsHeldByOverrides> {
  const standing = await overrides.standingOverridesOn(subject, rowIds);
  return { held: new Set(standing.map((override) => override.subjectId)), overrides: standing };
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
      return where.gameId;
    case AdminOverrideSubject.FIELD_ROW:
      throw new Error(`Admin override ${id} is of a field row, read as a Game's.`);
    case AdminOverrideSubject.SEASON:
      throw new Error(`Admin override ${id} is of a Season, read as a Game's.`);
    case AdminOverrideSubject.SEASON_SLOT:
      throw new Error(`Admin override ${id} is of a Season slot, read as a Game's.`);
    case AdminOverrideSubject.PARTICIPANT:
      throw new Error(`Admin override ${id} is of a participant, read as a Game's.`);
  }
}
