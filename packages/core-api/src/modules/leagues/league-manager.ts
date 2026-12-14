/**
 * Who manages a league and its contests (#2894): a root admin, or an active commissioner of the
 * league. The one rule behind the commissioner-only route gates (`requireCommissioner`,
 * `requireCommissionerForContest`), seeing a contest in Set up (#117), the contest read's
 * `canManage` (#2873), and acting for any team on a squares board. Every caller asks this
 * function rather than comparing the role itself.
 */
import { LeagueMembershipStatus, LeagueRole, type LeagueMembership } from '@poolmaster/shared/domain';

/** Whether the viewer manages the league: a root admin, or holds an active commissioner membership in it. */
export function managesLeague(
  viewer: { isRootAdmin: boolean },
  membership: Pick<LeagueMembership, 'status' | 'role'> | null | undefined,
): boolean {
  return viewer.isRootAdmin || isActiveCommissioner(membership);
}

/**
 * Whether the membership is an active commissioner's (#2962): the viewer's own seat, with no
 * root-admin bypass. It answers what is a commissioner's own rather than what they may do: the
 * setup guide (#2705) and the league selector's Commissioner label.
 */
export function isActiveCommissioner(
  membership: Pick<LeagueMembership, 'status' | 'role'> | null | undefined,
): boolean {
  return membership?.status === LeagueMembershipStatus.ACTIVE && membership.role === LeagueRole.COMMISSIONER;
}

/**
 * Which role changes a league member's seat takes (#3134), as `changeMemberRole` accepts them: an
 * active member may be made a commissioner, an active commissioner made a member. An inactive or
 * missing seat takes neither. Demoting the last active commissioner is still refused at the write,
 * under the league's lock. A team's owner rows carry this, so a screen offers only what the
 * write takes; whether the viewer may change roles at all is `managesLeague`.
 */
export function leagueRoleChanges(
  membership: Pick<LeagueMembership, 'status' | 'role'> | null | undefined,
): { canPromote: boolean; canDemote: boolean } {
  const active = membership?.status === LeagueMembershipStatus.ACTIVE;
  return {
    canPromote: active && membership.role === LeagueRole.MEMBER,
    canDemote: active && membership.role === LeagueRole.COMMISSIONER,
  };
}

/**
 * Whether a seat takes a move to `newRole` (#3134): promotion to commissioner for a seat that
 * `canPromote`, demotion to member for one that `canDemote`. `changeMemberRole` refuses through
 * this, so the flags a screen reads and the write cannot drift.
 */
export function takesRoleChange(
  membership: Pick<LeagueMembership, 'status' | 'role'> | null | undefined,
  newRole: LeagueRole,
): boolean {
  const changes = leagueRoleChanges(membership);
  return newRole === LeagueRole.COMMISSIONER ? changes.canPromote : changes.canDemote;
}
