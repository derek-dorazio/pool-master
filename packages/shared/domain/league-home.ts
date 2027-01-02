/**
 * What League Home leads with (#4267): which of a league's current contests are its leading ones,
 * and which rows of a live one's leaderboard it shows. The API answers both, so a client draws the
 * lists as they come.
 */
import { ContestStatus } from '@poolmaster/contract';

/** How many contests lead League Home. */
export const LEADING_CONTESTS_MAX = 3;

/** How many of a leaderboard's first rows a leading contest shows, above the viewer's own. */
export const TOP_STANDINGS_MAX = 3;

/** What deciding whether a contest leads reads of it. */
interface LeadingContestFacts {
  contest: { status: ContestStatus };
  /** Whether it takes entries now (`areContestEntriesOpen`). */
  entriesOpen: boolean;
}

/**
 * The league's current contests in two: the ones League Home leads with, live first and then
 * those taking entries, at most three, and every other. `contests` come in the one order every list
 * keeps (each status by its lock, soonest first), and both parts keep it.
 */
export function splitLeadingContests<C extends LeadingContestFacts>(contests: readonly C[]): { leading: C[]; others: C[] } {
  const live = contests.filter(({ contest }) => contest.status === ContestStatus.ACTIVE);
  const open = contests.filter(({ contest, entriesOpen }) => entriesOpen && contest.status !== ContestStatus.ACTIVE);
  const leading = [...live, ...open].slice(0, LEADING_CONTESTS_MAX);
  return { leading, others: contests.filter((contest) => !leading.includes(contest)) };
}

/**
 * A leaderboard's first rows, then the viewer's team's own below them, each marked as theirs or not.
 * `entries` are the whole board in its order; `mySquadId` is null for a viewer with no team.
 */
export function topStandingsOf<Entry extends { squad: { id: string } }>(entries: readonly Entry[], mySquadId: string | null): { entry: Entry; isMine: boolean }[] {
  return entries
    .map((entry) => ({ entry, isMine: entry.squad.id === mySquadId }))
    .filter(({ isMine }, index) => index < TOP_STANDINGS_MAX || isMine);
}
