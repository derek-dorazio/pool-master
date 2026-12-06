/**
 * League Home's derivations: which contests are heroes, a live hero's progress line, and the top
 * of a live leaderboard. Pure, so each rule is testable on its own.
 */
import { ContestStatus } from '@poolmaster/shared/domain';
import { displayString } from '@poolmaster/shared/display-strings';
import type { BracketLeaderboardResponse, ContestDto, ContestEntryStandingDto, ContestLeaderboardResponse, ContestProgressDto, PickEmLeaderboardResponse, SurvivorLeaderboardResponse } from '@/lib/api';
import { buildLeaderboardView } from '@/features/contests/contest-leaderboard';
import { areContestEntriesOpen } from '@/features/contests/contest-status';
import { bySoonestStart, orderCurrentContests } from '@/features/contests/current-contests';
import { contestCapacityCount, isContestFull } from '@/features/contests/my-contest-entry';
import { listedContestStartsAt } from '@/features/contests/use-contest-schedule';
import { formatNumber } from '@/features/shared/ui';

/** The most hero tiles Home shows: one row on a computer. */
export const MAX_HOME_HEROES = 3;

export type HomeContests = {
  /** Up to three: live contests first by start, then contests taking entries, soonest closing first. */
  heroes: ContestDto[];
  /** Every other current contest, in the shared list's order (Open, Live, Set up). */
  more: ContestDto[];
};

/**
 * Which of a league's current contests Home draws as heroes (#1763): every live contest and every
 * contest taking entries with room left, live first, then open by soonest closing, at most three.
 * A full contest, a set-up one and any beyond the three are in More contests.
 */
export function splitHomeContests(
  contests: readonly ContestDto[],
  { now, showDrafts }: { now: Date; showDrafts: boolean },
): HomeContests {
  const live = contests.filter((contest) => contest.status === ContestStatus.ACTIVE).sort(bySoonestStart);
  const open = contests
    .filter((contest) => areContestEntriesOpen(contest, listedContestStartsAt(contest), now)
      && !isContestFull(contest, contestCapacityCount(contest)))
    .sort(bySoonestStart);
  const heroes = [...live, ...open].slice(0, MAX_HOME_HEROES);
  const heroIds = new Set(heroes.map((contest) => contest.id));
  return {
    heroes,
    more: orderCurrentContests(contests.filter((contest) => !heroIds.has(contest.id)), { showDrafts }),
  };
}

/** The progress line's words for each unit the contest list counts in, singular and plural. */
const PROGRESS_LINE = {
  EVENTS: 'word.contestProgressEvents',
  GAMES: 'word.contestProgressGames',
  WEEKS: 'word.contestProgressWeeks',
  ROUNDS: 'word.contestProgressRounds',
} as const satisfies Record<ContestProgressDto['unit'], string>;

/**
 * A live hero's progress line from the contest list's own count (#1782): "9 of 14 games played",
 * "11 of 18 weeks played", "1 of 2 events played". Null where the server gives none: a contest not
 * live, one roster event (its leaderboard says more), or a single game.
 */
export function describeLiveProgress(contest: Pick<ContestDto, 'progress'>, locale: string): string | null {
  const progress = contest.progress;
  if (!progress) {
    return null;
  }
  return displayString(PROGRESS_LINE[progress.unit], {
    count: progress.total,
    played: formatNumber(progress.played, locale),
    total: formatNumber(progress.total, locale),
  }, locale);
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

/** The top `limit` entries of a leaderboard by entry name, in the server's order, marking the viewer's team. */
export function buildTopStandings(
  response: ContestLeaderboardResponse,
  mySquadId: string | null,
  limit = HERO_STANDINGS,
): TopStandings {
  // Home shows standings only on its live heroes.
  const view = buildLeaderboardView(response, undefined, { isLive: true });
  return topOf(response.entries.map((entry, index): StandingRow => ({
    entryId: entry.entryId,
    isMine: mySquadId !== null && entry.squadId === mySquadId,
    name: entry.entryName,
    position: view.entries[index]?.displayPosition ?? null,
    squadId: entry.squadId,
    total: view.entries[index]?.total ?? null,
  })), limit);
}

/** The top `limit` entries of a bracket contest's leaderboard (#721), by points. */
export function buildBracketTopStandings(
  response: BracketLeaderboardResponse,
  mySquadId: string | null,
  limit = HERO_STANDINGS,
): TopStandings {
  return rankedTopOf(response.entries, (entry) => String(entry.points), mySquadId, limit);
}

/** The top `limit` entries of a pick'em contest's season board (#2616), by points. */
export function buildPickEmTopStandings(
  response: PickEmLeaderboardResponse,
  mySquadId: string | null,
  limit = HERO_STANDINGS,
): TopStandings {
  return rankedTopOf(response.entries, (entry) => String(entry.totalPoints), mySquadId, limit);
}

/** The top `limit` entries of a survivor contest's board (#2616), by weeks survived. */
export function buildSurvivorTopStandings(
  response: SurvivorLeaderboardResponse,
  mySquadId: string | null,
  limit = HERO_STANDINGS,
): TopStandings {
  return rankedTopOf(response.entries, (entry) => String(entry.weeksSurvived), mySquadId, limit);
}

/** An entry of a board that ranks its entries itself: its own place, ties shown as the board shows them. */
type RankedBoardEntry = Pick<ContestEntryStandingDto, 'entryId' | 'entryName' | 'squadId' | 'displayPosition'>;

/** The top `limit` entries of a board that ranks its entries itself, with the total each shows. */
function rankedTopOf<Entry extends RankedBoardEntry>(entries: readonly Entry[], totalOf: (entry: Entry) => string, mySquadId: string | null, limit: number): TopStandings {
  return topOf(entries.map((entry): StandingRow => ({
    entryId: entry.entryId,
    isMine: mySquadId !== null && entry.squadId === mySquadId,
    name: entry.entryName,
    position: entry.displayPosition,
    squadId: entry.squadId,
    total: totalOf(entry),
  })), limit);
}

function topOf(rows: StandingRow[], limit: number): TopStandings {
  return { rows: rows.slice(0, limit), myRowsBelow: rows.slice(limit).filter((row) => row.isMine) };
}
