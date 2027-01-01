import { describe, expect, it } from '@jest/globals';
import {
  hasActiveCommissioner,
  isActiveCommissioner,
  isActiveMembership,
  isActiveSquadMembership,
  LeagueMembershipStatus,
  LeagueRole,
  SquadMembershipStatus,
} from '../../../packages/shared/domain';

describe('which league memberships count as a current seat', () => {
  it('counts only an ACTIVE membership as a current seat in the league', () => {
    expect(Object.values(LeagueMembershipStatus).filter((status) => isActiveMembership({ status })))
      .toEqual([LeagueMembershipStatus.ACTIVE]);
  });

  it('answers false for no membership at all, null or undefined, so a read that finds none is refused', () => {
    expect(isActiveMembership(null)).toBe(false);
    expect(isActiveMembership(undefined)).toBe(false);
  });
});

describe('which squad memberships count as a current seat on the team', () => {
  it('counts only an ACTIVE squad seat as a current owner of the team', () => {
    expect(Object.values(SquadMembershipStatus).filter((status) => isActiveSquadMembership({ status })))
      .toEqual([SquadMembershipStatus.ACTIVE]);
  });

  it('answers false for no seat at all, null or undefined, so a read that finds none is refused', () => {
    expect(isActiveSquadMembership(null)).toBe(false);
    expect(isActiveSquadMembership(undefined)).toBe(false);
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

describe('hasActiveCommissioner', () => {
  const commissioner = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.COMMISSIONER };
  const member = { status: LeagueMembershipStatus.ACTIVE, role: LeagueRole.MEMBER };

  it('says a team has a commissioner when any one of its owners is an active commissioner', () => {
    expect(hasActiveCommissioner([member, commissioner])).toBe(true);
  });

  it('says a team has none when its owners are members, have left the league or hold no seat there, or it has no owners', () => {
    expect(hasActiveCommissioner([member, { ...commissioner, status: LeagueMembershipStatus.INACTIVE }, null, undefined])).toBe(false);
    expect(hasActiveCommissioner([])).toBe(false);
  });
});
