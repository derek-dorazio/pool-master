/** The one podium rule every board shares (#4392): cups, championship years and final contests. */
import { PodiumPlace } from '@poolmaster/contract';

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
