/**
 * What a completed contest's settle must have saved (#4052). A completed contest's board answers
 * from its saved standings and never works one out from results, so a board reads a gap as one of
 * two things: nothing counted there, which shows unscored, or a saved row that is missing, which is
 * refused here.
 */
import type { Contest } from '@poolmaster/shared/domain';
import { isSlotCounted } from '@poolmaster/shared/domain';

/**
 * Whether a covered slot of the contest was played and counted, in `sportEventId` where one is
 * named: its settle then saved a standing for every submitted entry. False when every such slot was
 * cancelled (#743), or finished with no event playing it: a completed contest then ranked nobody.
 * Called by the roster and bracket boards of a completed contest. Don't use for: whether a slot of
 * a contest still in play has settled (`findSettledGameSlots`).
 */
export function countedForContest(contest: Pick<Contest, 'coveredSlots'>, sportEventId?: string): boolean {
  return contest.coveredSlots.some((slot) => slot.sportEventId !== null
    && (sportEventId === undefined || slot.sportEventId === sportEventId) && isSlotCounted(slot.status));
}

/** Refuses a completed contest's board when an entry its settle ranked has no saved standing. Called by the roster, bracket and pick'em boards of a completed contest. */
export function requireSavedStandings(contestId: string, rankedEntryIds: Iterable<string>, standings: Iterable<{ contestEntryId: string }>): void {
  const saved = new Set([...standings].map((standing) => standing.contestEntryId));
  const missing = [...rankedEntryIds].find((entryId) => !saved.has(entryId));
  if (missing !== undefined) throw new Error(`Completed contest ${contestId} saved no standing for entry ${missing}.`);
}

/** Each entry's place in a completed contest, as its settle saved it; refuses an entry with none. Called by the survivor board, whose settle places every entry in the season. */
export function savedPlaces(contestId: string, standings: readonly { contestEntryId: string; position: number | null; displayPosition: string | null }[]): (entryId: string) => { position: number; displayPosition: string } {
  const placeOf = new Map(standings.map((standing) => [standing.contestEntryId, standing]));
  return (entryId) => {
    const { position = null, displayPosition = null } = placeOf.get(entryId) ?? {};
    if (position === null || displayPosition === null) throw new Error(`Completed contest ${contestId} saved no place for entry ${entryId}.`);
    return { position, displayPosition };
  };
}

/** Refuses a completed contest's board when a week that counts has nothing saved, so none is scored live. Called by the pick'em and survivor boards. */
export function requireSettledWeeks(contest: Pick<Contest, 'id'>, weeks: readonly { contestSeasonSlotId: string; settled: boolean; cancelled: boolean }[]): void {
  const open = weeks.find((week) => !week.settled && !week.cancelled);
  if (open !== undefined) throw new Error(`Completed contest ${contest.id} saved nothing for its week ${open.contestSeasonSlotId}.`);
}

/** A saved standing, of a contest or one covered slot, as the standings calculator reads it. */
export function toSettledStanding(standing: {
  contestEntryId: string;
  position: number | null;
  displayPosition: string | null;
  scoredPickCount: number;
  totalScore: number | null;
}) {
  return {
    contestEntryId: standing.contestEntryId,
    position: standing.position,
    displayPosition: standing.displayPosition,
    scoredPickCount: standing.scoredPickCount,
    score: standing.totalScore,
  };
}
