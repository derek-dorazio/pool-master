/**
 * A finishing order's places as a standing shows and reads them (#622).
 */
import { ParticipantStandingStatus, GameSideStatus, assertNever, scoreRankOf } from '@poolmaster/shared/domain';

/** A place as shown on a standing: "T2" for runners in a dead heat, else the place itself. */
export function displayPlace(place: number, places: readonly number[]): string {
  const sharing = places.filter((candidate) => candidate === place).length;
  return scoreRankOf(place, sharing > 1).displayPosition;
}

/**
 * A runner's standing status in the event from how its race ended: a runner that started is done
 * with the event, finished or not; one that did not start is out of it.
 */
export function standingStatusForResult(resultStatus: GameSideStatus): ParticipantStandingStatus {
  switch (resultStatus) {
    case GameSideStatus.FINISHED:
    case GameSideStatus.DID_NOT_FINISH:
    case GameSideStatus.DISQUALIFIED:
      return ParticipantStandingStatus.COMPLETE;
    case GameSideStatus.DID_NOT_START:
      return ParticipantStandingStatus.WITHDRAWN;
    default:
      return assertNever(resultStatus);
  }
}
