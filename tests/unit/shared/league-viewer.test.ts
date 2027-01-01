import { LeagueMembershipStatus, LeagueRole, LeagueStatus, leagueViewerActions, managesLeague } from '../../../packages/shared/domain';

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
