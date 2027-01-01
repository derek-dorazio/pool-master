/**
 * The declared moves of a league's status (#3024). A league is created ACTIVE, goes INACTIVE when
 * a commissioner or a root admin inactivates it (the step before a permanent delete), and ACTIVE
 * again when one activates it. It moves only in `PrismaLeagueRepository`, by one of these moves;
 * the delete reads it behind the league's row lock, so only an INACTIVE league is ever deleted.
 */
import { LeagueChangeRefusal, LeagueDeleteRefusal, LeagueStatus } from '@poolmaster/contract';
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

/** The most sport leagues a league's favorites may list in one save. */
export const FAVORITE_SPORT_LEAGUES_MAX = 200;

/** Whether the league is active: the one question every reader asks, never a comparison of its own. */
export function isActiveLeague(league: { status: LeagueStatus }): boolean {
  return league.status === LeagueStatus.ACTIVE;
}

/**
 * Why the league takes no changes now, or null while it takes them (#4382): the league-context
 * read's `changeRefusal`, and through `isLeagueReadOnly` what the writes `LeagueChangeRefusal` lists
 * refuse by.
 */
export function leagueChangeRefusal(league: { status: LeagueStatus }): LeagueChangeRefusal | null {
  return isActiveLeague(league) ? null : LeagueChangeRefusal.LEAGUE_INACTIVE;
}

/**
 * Whether the league takes no writes now, for whichever reason `leagueChangeRefusal` gives. An
 * inactive league is read-only (#2692): the one rule behind "Stops new entries and changes. Members
 * can still see standings and history." Every member and commissioner write in a league (entries,
 * picks, squares boxes, team edits, contest setup) is refused while it is inactive, and every "can I
 * change this?" answer the API gives is false. Settlement, standings and results go on; only
 * activating the league again lifts it.
 */
export function isLeagueReadOnly(league: { status: LeagueStatus }): boolean {
  return leagueChangeRefusal(league) !== null;
}

/** Whether the league takes an activation (#4382): only an inactive one. `activateLeague` refuses through this. */
export function takesActivation(league: { status: LeagueStatus }): boolean {
  return !isActiveLeague(league);
}

/** Why the league cannot be permanently deleted now (#4382, #4404), or null for an inactive one, the only kind that can: what `deleteInactiveLeague` refuses by. */
export function leagueDeleteRefusal(league: { status: LeagueStatus }): LeagueDeleteRefusal | null {
  return isActiveLeague(league) ? LeagueDeleteRefusal.LEAGUE_ACTIVE : null;
}
