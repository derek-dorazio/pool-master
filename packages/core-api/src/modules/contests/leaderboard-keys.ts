/**
 * The leaderboard cache's key read (#3114, epic #3089 §2): what each board is computed from, as
 * versions, in one statement however many boards (`ContestRepository.findLeaderboardInputVersions`).
 *
 * - **Structural** (a prior board is wrong): the contest's own row, its entries (how many, and the
 *   latest change to one or to a week it submitted), the latest change to a team entered in it (a
 *   board shows each entry's team name, #3910), the set of events its slots are played in, and
 *   the sum of their schedule versions: a kickoff, start or lock that moved can move when the board
 *   reveals picks, which its `validUntil` was worked out from. A change to the set is structural,
 *   so a sum of versions over another set is never compared. A participant's new name moves the
 *   schedule versions too: its writer queues RAISE_PARTICIPANT_EVENT_VERSIONS, which raises the
 *   version of every event whose field holds them, seconds later (#3910), so the key reads no
 *   participant. An event's own name and a seed group's name this Season raise them in their
 *   writer's unit (#3914). With them, the sum of the field versions (a tier or price, #3688), and
 *   the sport league's row (#3914: a week with no stored name is worded from the league's name). A
 *   renamed team, participant, event, seed group or league is never shown late once its write (and
 *   a participant's job) has committed.
 *   Names only a migration writes are not keyed: a slot definition's name and a competition's. A
 *   deploy restarts every task, which empties every kept board; the first runtime writer of one of
 *   those names owes this key a version (#3914).
 * - **Results** (a prior board is only late): the sum of those events' results versions, and the
 *   latest standing settlement froze for the contest.
 * - **Settled** (`ContestBoardKey.settled`, #4098): what the settled part of a board is read from,
 *   which the cache does not compare: the structural part with the latest standing settlement froze.
 *   A live score moves the results and leaves it; a settle or a Re-settle moves it
 *   (`SettledBoardParts`).
 *
 * What time alone reveals is not here: each board says when it changes (`validUntil`), and a
 * write that moves that moment moves the schedule versions.
 */
import type { ContestLeaderboardInputVersions, ContestRepository } from '@poolmaster/shared/db';
import { createHash } from 'node:crypto';
import type { BoardSubject, LeaderboardKey } from './leaderboard-cache';

/** A contest board's key: the two parts the cache compares, and the version of the board's settled part. */
export interface ContestBoardKey extends LeaderboardKey {
  settled: string;
}

/** The key of each subject's board, read for all of them at once. A contest that is gone gets none. */
export function leaderboardKeysOf(contests: Pick<ContestRepository, 'findLeaderboardInputVersions'>) {
  return async <Subject extends BoardSubject>(subjects: readonly Subject[]): Promise<Map<Subject, ContestBoardKey>> => {
    const versions = new Map((await contests.findLeaderboardInputVersions([...new Set(subjects.map((subject) => subject.contestId))]))
      .map((row) => [row.contestId, row]));
    return new Map(subjects.flatMap((subject) => {
      const row = versions.get(subject.contestId);
      return row === undefined ? [] : [[subject, keyOf(row)] as const];
    }));
  };
}

/** One contest's key, the same for every board of it: each board's own subject names it in its tag. */
export function keyOf(row: ContestLeaderboardInputVersions): ContestBoardKey {
  const eventIds = row.events.map((event) => event.sportEventId).sort();
  const structural = JSON.stringify([
    timeOf(row.contestUpdatedAt),
    row.entryCount,
    timeOf(row.latestEntryUpdatedAt),
    timeOf(row.latestEntrySlotUpdatedAt),
    timeOf(row.latestTeamUpdatedAt),
    timeOf(row.sportLeagueUpdatedAt),
    createHash('sha256').update(eventIds.join(',')).digest('base64url'),
    row.events.reduce((total, event) => total + event.scheduleVersion, 0),
    row.events.reduce((total, event) => total + event.fieldVersion, 0),
  ]);
  const results = JSON.stringify([
    row.events.reduce((total, event) => total + event.resultsVersion, 0),
    timeOf(row.latestStandingUpdatedAt),
  ]);
  return { structural, results, settled: JSON.stringify([structural, timeOf(row.latestStandingUpdatedAt)]) };
}

function timeOf(at: Date | null): number | null {
  return at === null ? null : at.getTime();
}
