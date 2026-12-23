/**
 * Which stored stat rows state a stat (#3284): the one rule every reader of a player's box score
 * stats reads them by. A stat is not stated in two forms, alike to every reader: no row (the feed
 * never sent it), or a row with no value (a root admin's fill removed: a row an override has ever
 * keyed stays, so its history keeps its subject). Scoring, ratings, the box score read and the
 * override reads all go through these, so none tests a value for null itself.
 */

import type { Prisma } from '@prisma/client';

/** The query form of the rule: only rows whose value is stated. */
export const STATED_STAT = { value: { not: null } } as const satisfies Prisma.SportEventRoundMatchGamePlayerStatWhereInput;

/** The rows of a read that state their stat, each with its value. */
export function statedStatsOf<Row extends { value: number | null }>(rows: readonly Row[]): Array<Row & { value: number }> {
  return rows.flatMap((row) => (row.value === null ? [] : [{ ...row, value: row.value }]));
}
