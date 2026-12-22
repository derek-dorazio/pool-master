/**
 * The declared moves of a league's status (#3024). A league is created ACTIVE, goes INACTIVE when
 * a commissioner or a root admin inactivates it (the step before a permanent delete), and ACTIVE
 * again when one activates it. It moves only in `PrismaLeagueRepository`, by one of these moves;
 * the delete reads it behind the league's row lock, so only an INACTIVE league is ever deleted.
 */
import { LeagueStatus } from '@poolmaster/contract';
import type { AnyStatusMove, StatusMove, StatusMoves } from './status-moves';

export const LEAGUE_STATUS_MOVES = {
  [LeagueStatus.ACTIVE]: [LeagueStatus.INACTIVE],
  [LeagueStatus.INACTIVE]: [LeagueStatus.ACTIVE],
} as const satisfies StatusMoves<LeagueStatus>;

/** The status a league is created in. */
export const LEAGUE_INITIAL_STATUS = LeagueStatus.ACTIVE;

/** A declared move of a league's status: into `To`, or any declared move. */
export type LeagueStatusMove<To extends LeagueStatus = LeagueStatus> = To extends LeagueStatus
  ? ([To] extends [AnyStatusMove<typeof LEAGUE_STATUS_MOVES>['to']] ? StatusMove<typeof LEAGUE_STATUS_MOVES, To> : never)
  : never;

/** Whether the league is active: the one question every reader asks, never a comparison of its own. */
export function isActiveLeague(league: { status: LeagueStatus }): boolean {
  return league.status === LeagueStatus.ACTIVE;
}
