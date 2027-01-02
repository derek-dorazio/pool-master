import { vendorListOf } from '../../../support/balldontlie-vendor-spec';
import type { z } from 'zod';
import { CompetitionStatusState } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/competition-status';
import { NFL_GAMES_ENDPOINT, type NflGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-contract';
import { nbaGameListSchema, type NbaGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nba-contract';
import { wnbaGameListSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/wnba-contract';
import { nhlGameListSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nhl-contract';
import { mlbGameListSchema, type MlbGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/mlb-contract';
import { ncaafGameSchema } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaaf-contract';
import { NCAA_MEN, NCAA_WOMEN } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/ncaa-tournament-contract';
import { toGameScoreUpdates } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nfl-mapping';
import { toNbaPlayoffGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/nba-mapping';
import { toMlbPlayoffGame } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/mlb-mapping';
import { BALLDONTLIE_PATHS } from '../../../../packages/core-api/src/modules/ingestion/adapters/balldontlie/balldontlie-endpoints';

/**
 * Every BALLDONTLIE league sends a game not yet played with its score fields null, whatever its
 * document says (the NFL's `NFLGame` lists the scores as plain integers, yet its own example of a
 * scheduled game has them null, and the live feed sends them so). One such game in a page must
 * not reject the page: the events sync reads the same games list and only wants the dates.
 */

const scheduled = CompetitionStatusState.SCHEDULED;

const leagues: Array<[league: string, schema: z.ZodType, unplayedGame: Record<string, unknown>]> = [
  ['NFL', vendorListOf(NFL_GAMES_ENDPOINT.schema), { id: 1, status_state: scheduled, home_team_score: null, visitor_team_score: null }],
  ['NBA', nbaGameListSchema, { id: 1, status_state: scheduled, home_team_score: null, visitor_team_score: null }],
  ['WNBA', wnbaGameListSchema, { id: 1, status_state: scheduled, home_score: null, away_score: null }],
  ['NHL', nhlGameListSchema, { id: 1, status_state: scheduled, home_score: null, away_score: null }],
  ['MLB', mlbGameListSchema, { id: 1, status_state: scheduled, home_team_data: null, away_team_data: { runs: null } }],
  ['NCAAF', vendorListOf(ncaafGameSchema), { id: 1, status_state: scheduled, home_score: null, away_score: null, period: null }],
  ['NCAAB', vendorListOf(NCAA_MEN.gameSchema), { id: 1, status_state: scheduled, home_score: null, away_score: null, period: null }],
  ['NCAAW', vendorListOf(NCAA_WOMEN.gameSchema), { id: 1, status_state: scheduled, home_score: null, away_score: null, period: null }],
];

describe('A BALLDONTLIE games page holding a game not yet played', () => {
  it.each(leagues)('%s: parses, so the sync reading the page is not rejected for the null scores', (_league, schema, unplayedGame) => {
    const parsed = schema.safeParse({ data: [unplayedGame] });
    expect(parsed.error?.issues ?? []).toEqual([]);
  });
});

describe('A null score maps to no result, never to 0', () => {
  it('NFL: a scheduled game with null scores is still sent, with null scores, not 0', () => {
    const game: NflGame = { id: 1, status_state: scheduled, home_team_score: null, visitor_team_score: null, home_team: { id: 10 }, visitor_team: { id: 11 } };
    const updates = toGameScoreUpdates([game]);
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({ homeScore: null, awayScore: null });
  });

  it('NBA: a playoff game with null scores carries null scores, not 0', () => {
    const game: NbaGame = {
      id: 1, date: '2027-04-18', season: 2026, postseason: true, status_state: scheduled, home_team_score: null, visitor_team_score: null,
      home_team: { id: 10, full_name: 'Home Team' }, visitor_team: { id: 11, full_name: 'Visiting Team' },
    };
    expect(toNbaPlayoffGame(game, BALLDONTLIE_PATHS.nba.games)).toMatchObject({ homeScore: null, awayScore: null });
  });

  it('MLB: a playoff game whose team lines are null carries null scores, not 0', () => {
    const game: MlbGame = {
      id: 1, date: '2027-10-01T23:00:00Z', season: 2027, postseason: true, status_state: scheduled, home_team_data: null, away_team_data: { runs: null },
      home_team: { id: 10, display_name: 'Home Club' }, away_team: { id: 11, display_name: 'Visiting Club' },
    };
    expect(toMlbPlayoffGame(game, BALLDONTLIE_PATHS.mlb.games)).toMatchObject({ homeScore: null, awayScore: null });
  });
});
