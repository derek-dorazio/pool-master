import { LeagueMembershipStatus, LeagueRole } from '@poolmaster/shared/domain';
import { isActiveCommissioner, managesLeague } from '../../../packages/core-api/src/modules/leagues/league-manager';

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
