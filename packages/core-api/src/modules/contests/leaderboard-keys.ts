/**
 * The leaderboard cache's key read (#3114, epic #3089 §2): what each board is computed from, as
 * versions, in one statement however many boards (`ContestRepository.findLeaderboardInputVersions`).
 *
 * - **Structural** (a prior board is wrong): the contest's own row, its entries (how many, and the
 *   latest change to one or to a week it submitted), the latest change to a team entered in it (a
 *   board shows each entry's team name, #3910), the set of events its slots are played in, and
 *   the sum of their schedule versions: a kickoff, start or lock that moved can move when the board
 *   reveals picks, which its `validUntil` was worked out from. A change to the set is structural,
 *   so a sum of versions over another set is never compared. With them, the sums of what the event
 *   field cache keys each field on (#3688): the field versions (a tier or price) and the field's
 *   participants' versions (a name, nationality or status), since a board shows the shown event's
 *   field as that cache answers it (#3910). A renamed team or participant is never shown late.
 * - **Results** (a prior board is only late): the sum of those events' results versions, and the
 *   latest standing settlement froze for the contest.
 *
 * What time alone reveals is not here: each board says when it changes (`validUntil`), and a
 * write that moves that moment moves the schedule versions.
 */
import type { ContestLeaderboardInputVersions, ContestRepository } from '@poolmaster/shared/db';
import { createHash } from 'node:crypto';
import type { BoardSubject, LeaderboardKey } from './leaderboard-cache';

/** The key of each subject's board, read for all of them at once. A contest that is gone gets none. */
export function leaderboardKeysOf(contests: Pick<ContestRepository, 'findLeaderboardInputVersions'>) {
  return async <Subject extends BoardSubject>(subjects: readonly Subject[]): Promise<Map<Subject, LeaderboardKey>> => {
    const versions = new Map((await contests.findLeaderboardInputVersions([...new Set(subjects.map((subject) => subject.contestId))]))
      .map((row) => [row.contestId, row]));
    return new Map(subjects.flatMap((subject) => {
      const row = versions.get(subject.contestId);
      return row === undefined ? [] : [[subject, keyOf(row)] as const];
    }));
  };
}

/** One contest's key, the same for every board of it: each board's own subject names it in its tag. */
export function keyOf(row: ContestLeaderboardInputVersions): LeaderboardKey {
  const eventIds = row.events.map((event) => event.sportEventId).sort();
  const structural = JSON.stringify([
    timeOf(row.contestUpdatedAt),
    row.entryCount,
    timeOf(row.latestEntryUpdatedAt),
    timeOf(row.latestEntrySlotUpdatedAt),
    timeOf(row.latestTeamUpdatedAt),
    createHash('sha256').update(eventIds.join(',')).digest('base64url'),
    row.events.reduce((total, event) => total + event.scheduleVersion, 0),
    row.events.reduce((total, event) => total + event.fieldVersion, 0),
    row.events.reduce((total, event) => total + event.participantVersions, 0),
  ]);
  const results = JSON.stringify([
    row.events.reduce((total, event) => total + event.resultsVersion, 0),
    timeOf(row.latestStandingUpdatedAt),
  ]);
  return { structural, results };
}

function timeOf(at: Date | null): number | null {
  return at === null ? null : at.getTime();
}
