import { LeagueMembershipStatus, LeagueRole, LeagueStatus } from '@poolmaster/shared/domain';
import { isActiveCommissioner, leagueListSets, leagueRoleChanges, leagueViewerActions, managesLeague, takesRoleChange } from '../../../packages/core-api/src/modules/leagues/league-manager';

describe('managesLeague', () => {
  const member = { isRootAdmin: false };

  it('says a root admin manages every league, with or without a membership in it', () => {
    expect(managesLeague({ isRootAdmin: true }, null)).toBe(true);
    expect(managesLeague({ isRootAdmin: true }, { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER })).toBe(true);
  });

  it('says an active commissioner manages their league', () => {
    expect(managesLeague(member, { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER })).toBe(true);
  });

  it('says a commissioner who has left, a member, and someone with no membership do not', () => {
    expect(managesLeague(member, { status: LeagueMembershipStatus.INACTIVE, role: LeagueRole.COMMISSIONER })).toBe(false);
    expect(managesLeague(member, { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER })).toBe(false);
    expect(managesLeague(member, null)).toBe(false);
  });
});

describe('isActiveCommissioner', () => {
  it('holds only for an active commissioner membership, with no root-admin bypass to give', () => {
    expect(isActiveCommissioner({ status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER })).toBe(true);
    expect(isActiveCommissioner({ status: LeagueMembershipStatus.INACTIVE, role: LeagueRole.COMMISSIONER })).toBe(false);
    expect(isActiveCommissioner({ status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER })).toBe(false);
    expect(isActiveCommissioner(null)).toBe(false);
  });
});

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

describe('leagueViewerActions (#4382)', () => {
  const commissioner = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER };
  const member = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER };
  const former = { status: LeagueMembershipStatus.INACTIVE, role: LeagueRole.COMMISSIONER };
  const none = { canLeave: false, canActivate: false, canDelete: false };

  it.each([
    ['a member of an active league may only leave it', false, member, LeagueStatus.ACTIVE, { ...none, canLeave: true }],
    ['a commissioner of an active league may only leave it, since it is inactivated before it is deleted', false, commissioner, LeagueStatus.ACTIVE, { ...none, canLeave: true }],
    ['a member of an inactive league may do nothing, leaving included', false, member, LeagueStatus.INACTIVE, none],
    ['a commissioner of an inactive league may activate or delete it, and not leave', false, commissioner, LeagueStatus.INACTIVE, { canLeave: false, canActivate: true, canDelete: true }],
    ['a root admin with no seat may activate or delete an inactive league, and has none to leave', true, null, LeagueStatus.INACTIVE, { canLeave: false, canActivate: true, canDelete: true }],
    ['a root admin with no seat may do nothing to an active league', true, null, LeagueStatus.ACTIVE, none],
    ['a commissioner who has left may do nothing', false, former, LeagueStatus.INACTIVE, none],
  ])('%s', (_label, isRootAdmin, membership, status, expected) => {
    expect(leagueViewerActions({ isRootAdmin }, { status }, membership)).toEqual(expected);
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
