import { LeagueRole } from '@poolmaster/shared/domain';
import { activeCommissionersByLeague, activeLeagueMembersWithRoles } from '../../../packages/core-api/src/modules/notifications/league-members';
import { buildMembership, buildUser } from '../../factories';

// Who a league email goes to (#1255): each active account once per league
// it holds an active membership in, with its role there.

describe('activeLeagueMembersWithRoles', () => {
  it('lists each active account with its role in the league, leaving out a closed account and an account with no membership', async () => {
    const [boss, member, closed, stray] = [buildUser(), buildUser(), buildUser({ status: 'INACTIVE' }), buildUser()];
    const deps = {
      memberships: { findByLeagues: async () => [
        buildMembership({ leagueId: 'league-1', userId: boss.id, role: LeagueRole.COMMISSIONER }),
        buildMembership({ leagueId: 'league-1', userId: member.id, role: LeagueRole.MEMBER }),
        buildMembership({ leagueId: 'league-1', userId: closed.id }),
      ] },
      users: { findActiveByLeagues: async () => [boss, member, closed, stray] },
    };

    const members = await activeLeagueMembersWithRoles(deps, 'league-1');

    expect(members.map(({ user, role }) => [user.id, role])).toEqual([[boss.id, LeagueRole.COMMISSIONER], [member.id, LeagueRole.MEMBER]]);
  });
});

describe('activeCommissionersByLeague', () => {
  it('lists a commissioner under every league they run, reads commissioners only, and gives a league with nobody an empty list', async () => {
    const both = buildUser();
    const memberships = [
      buildMembership({ leagueId: 'league-1', userId: both.id, role: LeagueRole.COMMISSIONER }),
      buildMembership({ leagueId: 'league-2', userId: both.id, role: LeagueRole.COMMISSIONER }),
    ];
    const deps = { memberships: { findByLeagues: jest.fn(async () => memberships) }, users: { findActiveByLeagues: jest.fn(async () => [both]) } };
    const leagueIds = ['league-1', 'league-2', 'league-3'];

    const byLeague = await activeCommissionersByLeague(deps, leagueIds);

    expect([...byLeague].map(([leagueId, users]) => [leagueId, users.map(({ id }) => id)])).toEqual([['league-1', [both.id]], ['league-2', [both.id]], ['league-3', []]]);
    expect(deps.memberships.findByLeagues).toHaveBeenCalledWith(leagueIds, [LeagueRole.COMMISSIONER]);
    expect(deps.users.findActiveByLeagues).toHaveBeenCalledWith(leagueIds, [LeagueRole.COMMISSIONER]);
  });

  it('reads nothing for no leagues', async () => {
    const deps = { memberships: { findByLeagues: jest.fn() }, users: { findActiveByLeagues: jest.fn() } };

    await expect(activeCommissionersByLeague(deps, [])).resolves.toEqual(new Map());
    expect(deps.memberships.findByLeagues).not.toHaveBeenCalled();
    expect(deps.users.findActiveByLeagues).not.toHaveBeenCalled();
  });
});
