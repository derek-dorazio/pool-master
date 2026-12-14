import { describe, expect, it } from '@jest/globals';
import { BalldontlieContractError } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-client';
import { CompetitionStatusState, listedTeamsOf, statusHasStarted } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';

// The one rule every league's schedule reads a game's teams by (#3252): both, or, before play, neither.

const where = { path: '/nfl/v1/games', game: 'game 7', homeField: 'home_team', awayField: 'visitor_team' };

describe('a scheduled game\'s listed teams', () => {
  it('gives both teams when the feed names both', () => {
    expect(listedTeamsOf(12, 34, where, false)).toEqual({ home: 12, away: 34 });
  });

  it('gives no teams for a game listed before either team is known and not yet started, such as a final scheduled ahead of its semifinals', () => {
    expect(listedTeamsOf(undefined, null, where, false)).toBeNull();
  });

  it('refuses a game naming one team only, naming the missing field', () => {
    expect(() => listedTeamsOf(12, undefined, where, false)).toThrow(new BalldontlieContractError('/nfl/v1/games', ['game 7 has no visitor_team']));
    expect(() => listedTeamsOf(null, 34, where, false)).toThrow(new BalldontlieContractError('/nfl/v1/games', ['game 7 has no home_team']));
  });

  it('refuses a game naming no team once it is under way or over: a game in play has its teams', () => {
    expect(() => listedTeamsOf(undefined, undefined, where, true)).toThrow(new BalldontlieContractError('/nfl/v1/games', ['game 7 has no home_team', 'game 7 has no visitor_team']));
  });

  it('counts a game in play or final as started, and a scheduled, postponed or unclassified one as not', () => {
    expect([CompetitionStatusState.IN_PROGRESS, CompetitionStatusState.DELAYED, CompetitionStatusState.FINAL].map(statusHasStarted)).toEqual([true, true, true]);
    expect([CompetitionStatusState.SCHEDULED, CompetitionStatusState.POSTPONED, CompetitionStatusState.UNKNOWN, undefined].map(statusHasStarted)).toEqual([false, false, false, false]);
  });
});
