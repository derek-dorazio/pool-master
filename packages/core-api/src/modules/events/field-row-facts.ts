/**
 * The facts of a field row a root admin may enter that the field sync also writes (#3286; rules/
 * domain-model-conventions-rules.md §17 *A fed value and an admin's override*): each number column
 * of the row named by its `AdminOverrideFact`, so the sync's decision, the admin's entry and the
 * override actions read one table. The row's status is the fourth such fact
 * (`AdminOverrideFact.FIELD_ROW_STATUS`), written only by its own move.
 */
import { AdminOverrideFact } from '@poolmaster/shared/domain';

/** A field row's number columns a root admin may fill in where the feed states none. */
export type FieldRowNumberColumn = 'ranking' | 'seedNumber' | 'oddsToWin';

/** Each number column's fact. */
export const FIELD_ROW_NUMBER_FACTS = {
  ranking: AdminOverrideFact.FIELD_ROW_RANKING,
  seedNumber: AdminOverrideFact.FIELD_ROW_SEED,
  oddsToWin: AdminOverrideFact.FIELD_ROW_ODDS_TO_WIN,
} as const satisfies { readonly [Column in FieldRowNumberColumn]: AdminOverrideFact };

/** The number columns, as a write walks them. */
export const FIELD_ROW_NUMBER_COLUMNS = ['ranking', 'seedNumber', 'oddsToWin'] as const satisfies readonly FieldRowNumberColumn[];

/** Every fact of a field row: what one read of a field write's standing overrides asks for. */
export const FIELD_ROW_FACTS: readonly AdminOverrideFact[] = [...Object.values(FIELD_ROW_NUMBER_FACTS), AdminOverrideFact.FIELD_ROW_STATUS];
