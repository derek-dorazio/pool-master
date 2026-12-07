import type { SurvivorLeaderboardResponse } from '@poolmaster/shared/dto';

/**
 * The place, from 1, among the board's weeks of the week an entry went out in (#2634: the board
 * keys it by covered slot); null for an entry still in. Lets a scenario read its expectations as
 * "out in the second week" while the API names the week by slot.
 */
export function weekPlaceOf(board: Pick<SurvivorLeaderboardResponse, 'weeks'>, contestSeasonSlotId: string | null): number | null {
  if (contestSeasonSlotId === null) return null;
  const index = board.weeks.findIndex((week) => week.contestSeasonSlotId === contestSeasonSlotId);
  if (index === -1) throw new Error(`The board has no week ${contestSeasonSlotId}`);
  return index + 1;
}
