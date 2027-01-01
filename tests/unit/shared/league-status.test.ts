import { leagueDeleteRefusal, LeagueDeleteRefusal, LeagueStatus } from '../../../packages/shared/domain';

describe('leagueDeleteRefusal', () => {
  it('refuses an active league, which has to be inactivated first', () => {
    expect(leagueDeleteRefusal({ status: LeagueStatus.ACTIVE })).toBe(LeagueDeleteRefusal.LEAGUE_ACTIVE);
  });

  it('refuses nothing about an inactive league', () => {
    expect(leagueDeleteRefusal({ status: LeagueStatus.INACTIVE })).toBeNull();
  });
});
