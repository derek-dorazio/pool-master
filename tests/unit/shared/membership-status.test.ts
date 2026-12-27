import { describe, expect, it } from '@jest/globals';
import {
  isActiveMembership,
  isActiveSquadMembership,
  LeagueMembershipStatus,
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
