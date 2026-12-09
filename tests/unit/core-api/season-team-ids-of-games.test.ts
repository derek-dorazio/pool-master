import { seasonTeamIdsOfGames } from '../../../packages/core-api/src/modules/ingestion/persistence/season-teams';

describe('the teams a Season\'s games name', () => {
  it('gives each team once, from both sides of every game, so a team listed but in no game is not among them', () => {
    expect([...seasonTeamIdsOfGames([{ teams: ['1', '2'] }, { teams: ['2', '3'] }, { teams: [] }])].sort()).toEqual(['1', '2', '3']);
  });

  it('gives no team for no games', () => {
    expect(seasonTeamIdsOfGames([]).size).toBe(0);
  });
});
