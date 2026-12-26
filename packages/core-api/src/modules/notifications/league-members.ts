import type { LeagueMembershipRepository, UserRepository } from '@poolmaster/shared/db';
import { isActiveAccount, LeagueRole, type LeagueMembership, type User } from '@poolmaster/shared/domain';

export interface LeagueMemberDeps {
  memberships: Pick<LeagueMembershipRepository, 'findByLeagues'>;
  users: Pick<UserRepository, 'findActiveByLeagues'>;
}

/**
 * The people a league email goes to: the league's active members whose accounts are active,
 * each once, commissioners included.
 * Don't use for: an email only some of them get. Use `activeCommissionersByLeague`, or
 * `UserRepository.findActiveCommissionersAnd` or `findActiveMembersAmong` with the people's ids.
 */
export async function activeLeagueMembers(deps: LeagueMemberDeps, leagueId: string): Promise<User[]> {
  return (await activeLeagueMembersByLeague(deps, [leagueId])).get(leagueId) ?? [];
}

/**
 * The same people for several leagues, by league, in two reads whatever the number of leagues
 * (#1255): a sweep or an event-wide email reads every league it tells at once. Each league's
 * people come in the users read's order; a league with none has an empty list. Given `roles`,
 * only the members holding one of them are read (#1336).
 */
async function activeLeagueMembersByLeague(
  deps: LeagueMemberDeps,
  leagueIds: readonly string[],
  roles?: readonly LeagueRole[],
): Promise<Map<string, User[]>> {
  const ids = [...new Set(leagueIds)];
  if (ids.length === 0) return new Map();
  const [memberships, users] = await Promise.all([
    deps.memberships.findByLeagues(ids, roles),
    deps.users.findActiveByLeagues(ids, roles),
  ]);
  const byLeague = new Map(ids.map((leagueId): [string, User[]] => [leagueId, []]));
  const membershipsByUser = new Map<string, LeagueMembership[]>();
  for (const membership of memberships) {
    membershipsByUser.set(membership.userId, [...(membershipsByUser.get(membership.userId) ?? []), membership]);
  }
  for (const user of users) {
    if (!isActiveAccount(user)) continue;
    for (const { leagueId } of membershipsByUser.get(user.id) ?? []) byLeague.get(leagueId)?.push(user);
  }
  return byLeague;
}

/**
 * Each league's commissioners whose accounts are active, by league, reading no other member
 * (#1336): for the emails only commissioners get.
 */
export async function activeCommissionersByLeague(deps: LeagueMemberDeps, leagueIds: readonly string[]): Promise<Map<string, User[]>> {
  return activeLeagueMembersByLeague(deps, leagueIds, [LeagueRole.COMMISSIONER]);
}
