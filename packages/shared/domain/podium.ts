/** The one podium rule every board shares (#4392): cups, championship years and final contests. */
import { ContestStatus, PodiumPlace } from '@poolmaster/contract';
import { countedForContest } from './slot-status';

const PODIUM_PLACE_BY_POSITION = new Map<number, PodiumPlace>([
  [1, PodiumPlace.FIRST],
  [2, PodiumPlace.SECOND],
  [3, PodiumPlace.THIRD],
]);

/**
 * The podium place of a finishing place, on any board (#4392): 1st, 2nd or 3rd, ties sharing it,
 * and null below 3rd. A shared place leaves the next one empty, as the places do: two tied for 1st,
 * then a 3rd. A row with no counted result has no place: its owner passes null, each deciding what
 * counted means (`tallyPodiumPlace` in `cup-points.ts` for points; a contest score of 0 is a result and places).
 */
export function podiumPlaceFor(position: number | null): PodiumPlace | null {
  return position === null ? null : PODIUM_PLACE_BY_POSITION.get(position) ?? null;
}

/**
 * The podium place an entry's finishing place holds on its contest's final board (#4386): none until
 * the contest is COMPLETED, since a live place still moves, and none in one whose every slot was
 * called off, which ranked nobody (`countedForContest`). An entry with a total of 0 can place.
 */
export function contestPodiumPlace(contest: { status: ContestStatus } & Parameters<typeof countedForContest>[0], position: number | null): PodiumPlace | null {
  return contest.status === ContestStatus.COMPLETED && countedForContest(contest) ? podiumPlaceFor(position) : null;
}
