/**
 * The WNBA as the fake vendor serves it (test code): teams, a season's games and its standings in
 * the vendor's own shape (`/wnba/v1/games`, `/wnba/v1/teams`, `/wnba/v1/standings`, checked against
 * `openapi/wnba.yml` on every reply). The vendor names no round: a playoff series is the games
 * between the same two teams, each game marked `postseason`. A suite step schedules a game and
 * finishes it; the routes read the world as it stands at each request.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';

export interface WnbaTeam {
  id: number;
  conference: string;
  city: string;
  name: string;
  full_name: string;
  abbreviation: string;
}

export type WnbaGameState = 'scheduled' | 'final';

export interface WnbaGameRow {
  id: number;
  season: number;
  postseason: boolean;
  date: string;
  home: WnbaTeam;
  visitor: WnbaTeam;
  state: WnbaGameState;
  homeScore: number;
  visitorScore: number;
}

const STATUS_TEXT: Record<WnbaGameState, string> = { scheduled: 'Scheduled', final: 'Final' };

/** Throws on a filter this world does not apply, so a request it would answer wrongly is loud. */
function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The WNBA world does not apply ${name} on ${request.path}`);
  }
}

export class WnbaWorld {
  readonly teams: WnbaTeam[];
  readonly games: WnbaGameRow[] = [];
  /** Each season's playoff seeds, by team id: what the standings send as `playoff_seed`. */
  private readonly seeds = new Map<number, Map<number, number>>();
  private nextGameId = 950_001;

  constructor(teamCount: number) {
    this.teams = Array.from({ length: teamCount }, (_, index) => ({
      id: 7501 + index,
      conference: index % 2 === 0 ? 'Eastern' : 'Western',
      city: `Season City ${String(index + 1)}`,
      name: `Hoopers ${String(index + 1)}`,
      full_name: `Season City ${String(index + 1)} Hoopers ${String(index + 1)}`,
      abbreviation: `W${String(index + 1)}`,
    }));
  }

  /** Seeds a team for the season's playoffs, as the standings will send it. */
  seed(season: number, team: WnbaTeam, seed: number): void {
    const seeds = this.seeds.get(season) ?? new Map<number, number>();
    seeds.set(team.id, seed);
    this.seeds.set(season, seeds);
  }

  /** Adds a scheduled game, starting at `at`. */
  schedule(season: number, postseason: boolean, home: WnbaTeam, visitor: WnbaTeam, at: Date): WnbaGameRow {
    const game: WnbaGameRow = { id: this.nextGameId++, season, postseason, date: at.toISOString(), home, visitor, state: 'scheduled', homeScore: 0, visitorScore: 0 };
    this.games.push(game);
    return game;
  }

  /** Finishes a game with its final score. */
  finish(game: WnbaGameRow, homeScore: number, visitorScore: number): void {
    game.state = 'final';
    game.homeScore = homeScore;
    game.visitorScore = visitorScore;
  }

  routes(): Record<string, FakeRoute> {
    return {
      '/wnba/v1/teams': (request) => {
        onlyFilters(request, []);
        return { body: { data: this.teams } };
      },
      // The season's standings: every team, with its playoff seed once it has one.
      '/wnba/v1/standings': (request) => {
        onlyFilters(request, ['season']);
        const season = Number(request.query.get('season'));
        const seeds = this.seeds.get(season);
        return { body: { data: this.teams.map((team) => ({ team, season, conference: team.conference, wins: 0, losses: 0, ...(seeds?.has(team.id) && { playoff_seed: seeds.get(team.id) }) })) } };
      },
      // Player stats for the box-score sync: this world rosters no player, so every game has none.
      '/wnba/v1/player_stats': (request) => {
        onlyFilters(request, ['game_ids[]', 'per_page', 'cursor']);
        return pagedRoute([])(request);
      },
      '/wnba/v1/games': (request) => {
        onlyFilters(request, ['seasons[]', 'start_date', 'end_date', 'per_page', 'cursor']);
        return pagedRoute(this.games.map((game) => this.vendorGame(game)), (row, query) => {
          const seasons = query.getAll('seasons[]').map(Number);
          const day = row.date.slice(0, 10);
          const from = query.get('start_date');
          const to = query.get('end_date');
          return (seasons.length === 0 || seasons.includes(row.season)) && (from === null || day >= from) && (to === null || day <= to);
        })(request);
      },
    };
  }

  private vendorGame(game: WnbaGameRow) {
    return {
      id: game.id,
      date: game.date,
      season: game.season,
      postseason: game.postseason,
      status: STATUS_TEXT[game.state],
      status_state: game.state,
      period: game.state === 'final' ? 4 : 0,
      home_team: game.home,
      visitor_team: game.visitor,
      ...(game.state === 'final' && { home_score: game.homeScore, away_score: game.visitorScore }),
    };
  }
}
