import { LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { isActiveCommissioner, leagueRoleChanges, managesLeague, takesRoleChange } from '../../../packages/core-api/src/modules/leagues/league-manager';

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
