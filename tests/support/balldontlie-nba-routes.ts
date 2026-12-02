import { z } from 'zod';
import { pagedRoute, type FakeRoute } from './balldontlie-fake-api';
import { readBalldontlieFixture } from './balldontlie-vendor-spec';

/**
 * The fake BALLDONTLIE's NBA replies, served from the fixtures in tests/fixtures/balldontlie/nba
 * and filtered as the vendor filters them: the 2025 Finals (the 2024 season's), the 2025
 * season's first round under way, and a whole made-up 2023 bracket whose Finals (Boston v
 * Dallas) are two games in, the third live. Basketball's lists also read the NCAA tournaments and the WNBA, served empty.
 */

const gameRow = z.looseObject({ id: z.number(), season: z.number(), postseason: z.boolean() });
const gamesIn = (file: string) => z.object({ data: z.array(gameRow) }).parse(readBalldontlieFixture('nba', file)).data;
/** Every fixture game, the 2024 Finals' first. */
export const nbaGames = [...gamesIn('games-2024-finals.json'), ...gamesIn('games-2025-first-round-partial.json'), ...gamesIn('games-2023-playoffs.json')];
/** The made-up 2024 play-in games, which the vendor serves for `season_type=playin` (#2369). */
export const nbaPlayInGames = gamesIn('games-2024-play-in.json');

const emptyBracket: FakeRoute = () => ({ body: { data: [], meta: { per_page: 100 } } });
const emptyTeams: FakeRoute = () => ({ body: { data: [] } });

export const nbaRoutes: Record<string, FakeRoute> = {
  '/nba/v1/games': (request) => {
    const seasonType = request.query.get('season_type');
    return pagedRoute(seasonType === 'playin' ? nbaPlayInGames : nbaGames, (row, query) => {
      const seasons = query.getAll('seasons[]').map(Number);
      return (seasons.length === 0 || seasons.includes(row.season)) && (seasonType === 'playoffs' || seasonType === 'playin');
    })(request);
  },
  '/nba/v1/teams': () => ({ body: readBalldontlieFixture('nba', 'teams.json') }),
  '/ncaab/v1/bracket': emptyBracket,
  '/ncaab/v1/teams': emptyTeams,
  '/ncaaw/v1/bracket': emptyBracket,
  '/ncaaw/v1/teams': emptyTeams,
  '/wnba/v1/games': emptyBracket,
  '/wnba/v1/teams': emptyTeams,
  '/wnba/v1/standings': emptyTeams,
};
