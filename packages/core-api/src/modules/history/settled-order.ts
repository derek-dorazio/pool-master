/**
 * The one order the league's history puts its final contests in, for the record book's runs and the
 * trophies' plates alike.
 */

import type { TrophyRun } from '@poolmaster/shared/db';

type SettledRun = Pick<TrophyRun, 'id' | 'name' | 'settledAt'>;

/**
 * In the order they settled. Contests whose last slot finished at the same moment, as every contest
 * on one event does, go by name, which a year's close copies unchanged, so its close moves none of
 * them; the row's id, which the close does not keep, only parts two of the same name.
 */
export function inSettledOrder(left: SettledRun, right: SettledRun): number {
  return left.settledAt.getTime() - right.settledAt.getTime() || left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
}
