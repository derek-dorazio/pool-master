import { LeagueMembershipStatus, LeagueRole, LeagueStatus } from '@poolmaster/shared/domain';
import { leagueListSets, leagueRoleChanges, takesRoleChange } from '../../../packages/core-api/src/modules/leagues/league-manager';

describe('leagueRoleChanges', () => {
  it('offers making an active member a commissioner and an active commissioner a member, and nothing else', () => {
    expect(leagueRoleChanges({ status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER })).toEqual({ canPromote: true, canDemote: false });
    expect(leagueRoleChanges({ status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER })).toEqual({ canPromote: false, canDemote: true });
  });

  it('offers no role change for a seat that has left the league or does not exist, as the role write refuses both', () => {
    expect(leagueRoleChanges({ status: LeagueMembershipStatus.INACTIVE, role: LeagueRole.MEMBER })).toEqual({ canPromote: false, canDemote: false });
    expect(leagueRoleChanges({ status: LeagueMembershipStatus.INACTIVE, role: LeagueRole.COMMISSIONER })).toEqual({ canPromote: false, canDemote: false });
    expect(leagueRoleChanges(null)).toEqual({ canPromote: false, canDemote: false });
  });
});

describe('takesRoleChange', () => {
  it('takes a promotion only where the seat can be promoted and a demotion only where it can be demoted', () => {
    const member = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER };
    const commissioner = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER };

    expect([takesRoleChange(member, LeagueRole.COMMISSIONER), takesRoleChange(member, LeagueRole.MEMBER)]).toEqual([true, false]);
    expect([takesRoleChange(commissioner, LeagueRole.MEMBER), takesRoleChange(commissioner, LeagueRole.COMMISSIONER)]).toEqual([true, false]);
    expect(takesRoleChange({ status: LeagueMembershipStatus.INACTIVE, role: LeagueRole.MEMBER }, LeagueRole.COMMISSIONER)).toBe(false);
  });
});

describe('leagueListSets (#3169)', () => {
  const commissioner = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER };
  const member = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER };
  const row = (id: string, status: LeagueStatus, membership: { status: LeagueMembershipStatus; role: LeagueRole } | null) => ({ league: { id, status }, membership });

  it('offers every active league, and an inactive one to its commissioner only, in the leagues\' order; the viewer runs the leagues they commission, the active ones listed apart', () => {
    const sets = leagueListSets([
      row('runs-active', LeagueStatus.ACTIVE, commissioner),
      row('member-inactive', LeagueStatus.INACTIVE, member),
      row('runs-inactive', LeagueStatus.INACTIVE, commissioner),
      row('member-active', LeagueStatus.ACTIVE, member),
    ]);

    expect(sets).toEqual({
      commissionerLeagueIds: ['runs-active', 'runs-inactive'],
      offeredLeagueIds: ['runs-active', 'runs-inactive', 'member-active'],
      runningLeagueIds: ['runs-active'],
      runsOnlyInactiveLeagues: false,
    });
  });

  it('says a viewer runs only inactive leagues when every league they commission is inactive, and not when they commission none', () => {
    expect(leagueListSets([row('old', LeagueStatus.INACTIVE, commissioner), row('club', LeagueStatus.ACTIVE, member)]).runsOnlyInactiveLeagues).toBe(true);
    expect(leagueListSets([row('club', LeagueStatus.ACTIVE, member)]).runsOnlyInactiveLeagues).toBe(false);
    expect(leagueListSets([])).toEqual({ commissionerLeagueIds: [], offeredLeagueIds: [], runningLeagueIds: [], runsOnlyInactiveLeagues: false });
  });
});
