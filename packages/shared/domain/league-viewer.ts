/**
 * Who manages a league and its contests (#2894): a root admin, or an active commissioner of the
 * league. The one rule behind the `COMMISSIONER` route access (`leagueScope`,
 * `leagues/permissions.ts`), seeing a contest in Set up (#117), the contest read's
 * `canManage` (#2873), and acting for any team on a squares board. Every caller asks this
 * function rather than comparing the role itself.
 */
import { isLeagueReadOnly, takesActivation, takesPermanentDelete } from './league-status';
import { isActiveCommissioner, isActiveMembership } from './membership-status';
import type { League, LeagueMembership } from './types';

/** Whether the viewer manages the league: a root admin, or holds an active commissioner membership in it. */
export function managesLeague(
  viewer: { isRootAdmin: boolean },
  membership: Pick<LeagueMembership, 'status' | 'role'> | null | undefined,
): boolean {
  return viewer.isRootAdmin || isActiveCommissioner(membership);
}

/** What the viewer may do to a league, or to their place in it, now (#4382). */
export interface LeagueViewerActions {
  canLeave: boolean;
  canActivate: boolean;
  canDelete: boolean;
}

/**
 * Which of leaving, activating and permanently deleting the league the viewer may do now (#4382),
 * each by its own write's rule. Leaving takes an active membership and a league that takes changes;
 * the last commissioner is still refused at the write, under the league's lock, as a demotion is.
 */
export function leagueViewerActions(
  viewer: { isRootAdmin: boolean },
  league: Pick<League, 'status'>,
  membership: Pick<LeagueMembership, 'status' | 'role'> | null | undefined,
): LeagueViewerActions {
  const manages = managesLeague(viewer, membership);
  return {
    canLeave: isActiveMembership(membership) && !isLeagueReadOnly(league),
    canActivate: manages && takesActivation(league),
    canDelete: manages && takesPermanentDelete(league),
  };
}
