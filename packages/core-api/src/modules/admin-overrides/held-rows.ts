/**
 * Which rows a root admin's override holds (#3499; rules/domain-model-conventions-rules.md §17
 * *A fed value and an admin's override*): the one question every writer asks before it removes
 * rows. A writer never deletes a row a standing override (OPEN or KEPT_OVER_FEED) is keyed to. It
 * keeps the row and raises the override's FEED_DISAGREES_WITH_OVERRIDE warning, and the rest of
 * its write goes on. The override's subject key refuses the delete (ON DELETE RESTRICT) if a writer
 * forgets.
 */
import type { AdminOverrideRepository } from '@poolmaster/shared/db';
import type { AdminOverrideSubject, StandingAdminOverride } from '@poolmaster/shared/domain';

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
