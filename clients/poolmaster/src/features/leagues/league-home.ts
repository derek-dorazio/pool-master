/**
 * League Home's derivations: which contests are heroes, and the top of a live leaderboard. Pure, so each rule is testable on its own.
 */
import { ContestStatus } from '@poolmaster/contract';
import type { ContestLeaderboardResponse, ContestSummaryDto } from '@/lib/api';
import { shownCurrentContests } from '@/features/contests/current-contests';

/** The most hero tiles Home shows: one row on a computer. */
export const MAX_HOME_HEROES = 3;

export type HomeContests = {
  /** Up to three: live contests first by start, then contests taking entries, soonest closing first. */
  heroes: ContestSummaryDto[];
  /** Every other current contest, in the shared list's order (Open, Live, Set up). */
  more: ContestSummaryDto[];
};

/**
 * Which of a league's current contests Home draws as heroes (#1763): every live contest and every
 * contest taking entries, live first, then open by soonest closing, at most three. A set-up one
 * and any beyond the three are in More contests. Whether a contest is full is not a list's to
 * say (#3980): a full one still shows, and the entry it refuses says why.
 */
export function splitHomeContests(
  contests: readonly ContestSummaryDto[],
  { showDrafts }: { showDrafts: boolean },
): HomeContests {
  // The API lists current contests each by start, soonest first (#3140), so both picks keep its order.
  const live = contests.filter((contest) => contest.status === ContestStatus.ACTIVE);
  // Whether a contest takes entries is the API's answer (#2881).
  const open = contests.filter((contest) => contest.entriesOpen);
  const heroes = [...live, ...open].slice(0, MAX_HOME_HEROES);
  const heroIds = new Set(heroes.map((contest) => contest.id));
  return {
    heroes,
    more: shownCurrentContests(contests.filter((contest) => !heroIds.has(contest.id)), { showDrafts }),
  };
}

export type StandingRow = {
  entryId: string;
  isMine: boolean;
  /** The entry's name; its (i) says whose it is. */
  name: string;
  position: string | null;
  /** The entry's team, which the (i) reads when opened. */
  squadId: string;
  total: string | null;
};

export type TopStandings = {
  rows: StandingRow[];
  /** The viewer's entries that rank below the rows shown, so they still see where each stands. */
  myRowsBelow: StandingRow[];
};

/** How many leaders a live hero shows above the viewer's own rows. */
const HERO_STANDINGS = 3;

/** The top `limit` entries of any leaderboard (#4097), each at the place and with the total its board gives it, in the server's order, marking the viewer's team. */
export function buildTopStandings(
  { entries }: Pick<ContestLeaderboardResponse, 'entries'>,
  mySquadId: string | null,
  limit = HERO_STANDINGS,
): TopStandings {
  const rows = entries.map((entry): StandingRow => ({
    entryId: entry.id,
    isMine: mySquadId !== null && entry.squad.id === mySquadId,
    name: entry.name,
    position: entry.displayPosition,
    squadId: entry.squad.id,
    total: entry.totalText,
  }));
  return { rows: rows.slice(0, limit), myRowsBelow: rows.slice(limit).filter((row) => row.isMine) };
}
