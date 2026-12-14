/**
 * The NFL as the fake vendor serves it (test code): teams and a Season's games in the vendor's
 * own shape (`/nfl/v1/games`, `/nfl/v1/teams`, checked against `openapi/nfl.yml` on every reply).
 * A suite step moves a game through scheduled, in progress and final, or corrects its score;
 * the routes read the world as it stands at each request.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';
import { shiftStarts } from './starts';

export interface NflTeam {
  id: number;
  conference: string;
  division: string;
  location: string;
  name: string;
  full_name: string;
  abbreviation: string;
}

export type GameState = 'scheduled' | 'in_progress' | 'final';

/** A rostered player, as `/nfl/v1/players/active` sends one. */
export interface NflPlayer {
  id: number;
  first_name: string;
  last_name: string;
  position: string;
  position_abbreviation: string;
  team: NflTeam;
}

/** The positions a team's roster holds here, with each one's stat line per point of its team's strength. */
const ROSTER_POSITIONS = [
  { code: 'QB', position: 'Quarterback', line: { passing_yards: 30, passing_touchdowns: 1 } },
  { code: 'RB', position: 'Running Back', line: { rushing_yards: 12, rushing_touchdowns: 1 } },
  { code: 'WR', position: 'Wide Receiver', line: { receptions: 1, receiving_yards: 14 } },
  { code: 'TE', position: 'Tight End', line: { receptions: 1, receiving_yards: 9 } },
] as const;

export interface NflGameRow {
  id: number;
  season: number;
  week: number;
  postseason: boolean;
  date: string;
  home: NflTeam;
  visitor: NflTeam;
  state: GameState;
  homeScore: number;
  visitorScore: number;
  updatedAt: string;
}

const STATUS_TEXT: Record<GameState, string> = { scheduled: 'Scheduled', in_progress: 'In Progress', final: 'Final' };
/** `season_types[]`'s values in the vendor's document. */
const SEASON_TYPE_VALUE = { regular: '2', postseason: '3' } as const;

/** A final score sent by the quarter, as the vendor sends a final game's: even quarters, the rest in the fourth. */
function quartersOf(total: number): [number, number, number, number] {
  const quarter = Math.floor(total / 4);
  return [quarter, quarter, quarter, total - 3 * quarter];
}

/** Throws on a filter this world does not apply, so a request it would answer wrongly is loud. */
function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The NFL world does not apply ${name} on ${request.path}`);
  }
}

/** A game the vendor lists before its teams are known (#3252): a Super Bowl's kickoff is posted long before its teams. */
export type NflListedGame = Omit<NflGameRow, 'home' | 'visitor'>;

export class NflWorld {
  readonly teams: NflTeam[];
  readonly games: NflGameRow[] = [];
  /** Games listed with no teams yet, until `nameTeams` gives them theirs. */
  private readonly teamless: NflListedGame[] = [];
  /** Each season's playoff seeds, by team id: what the standings send as `playoff_seed`. */
  private readonly seeds = new Map<number, Map<number, number>>();
  private nextGameId = 900_001;
  /** The league's roster: empty until `rosterPlayers` fills it. */
  readonly players: NflPlayer[] = [];
  /** How strong each team plays, by team id: each of its players' stat lines scale with it. */
  private readonly strengths = new Map<number, number>();

  constructor(teamCount: number) {
    this.teams = Array.from({ length: teamCount }, (_, index) => ({
      id: 7001 + index,
      conference: index % 2 === 0 ? 'AFC' : 'NFC',
      division: 'NORTH',
      location: `Season City ${String(index + 1)}`,
      name: `Testers ${String(index + 1)}`,
      full_name: `Season City ${String(index + 1)} Testers ${String(index + 1)}`,
      abbreviation: `S${String(index + 1)}`,
    }));
  }

  /** Adds a scheduled game of the place, starting at `at`. */
  schedule(season: number, place: { postseason: boolean; week: number }, home: NflTeam, visitor: NflTeam, at: Date): NflGameRow {
    const game: NflGameRow = {
      id: this.nextGameId++, season, week: place.week, postseason: place.postseason, date: at.toISOString(),
      home, visitor, state: 'scheduled', homeScore: 0, visitorScore: 0, updatedAt: new Date().toISOString(),
    };
    this.games.push(game);
    return game;
  }

  /** Lists a game of the place before its teams are known (#3252), starting at `at`. */
  listBeforeTeams(season: number, place: { postseason: boolean; week: number }, at: Date): NflListedGame {
    const game: NflListedGame = { id: this.nextGameId++, season, week: place.week, postseason: place.postseason, date: at.toISOString(), state: 'scheduled', homeScore: 0, visitorScore: 0, updatedAt: new Date().toISOString() };
    this.teamless.push(game);
    return game;
  }

  /** The vendor names a listed game's teams, under the same id, starting at `at` now. */
  nameTeams(listed: NflListedGame, home: NflTeam, visitor: NflTeam, at: Date): NflGameRow {
    this.teamless.splice(this.teamless.indexOf(listed), 1);
    const game: NflGameRow = { ...listed, home, visitor, date: at.toISOString(), updatedAt: new Date().toISOString() };
    this.games.push(game);
    return game;
  }

  /** Seeds a team for the season's playoffs, as the standings will send it. */
  seed(season: number, team: NflTeam, seed: number): void {
    const seeds = this.seeds.get(season) ?? new Map<number, number>();
    seeds.set(team.id, seed);
    this.seeds.set(season, seeds);
  }

  /** Gives every team a player at each roster position. */
  rosterPlayers(): void {
    for (const [teamIndex, team] of this.teams.entries()) {
      for (const [index, { code, position }] of ROSTER_POSITIONS.entries()) {
        this.players.push({ id: 80_001 + teamIndex * 10 + index, first_name: team.name, last_name: code, position, position_abbreviation: code, team });
      }
    }
  }

  /** Sets how strong a team plays: its players' stat lines in every game it plays scale with it. */
  strength(team: NflTeam, strength: number): void {
    this.strengths.set(team.id, strength);
  }

  /** The vendor brings the games forward, the earliest to start at `to`, keeping their gaps; answers the last start. */
  bringForward(games: readonly NflGameRow[], to: Date): Date {
    return shiftStarts(games, to, (game) => new Date(game.date), (game, at) => {
      game.date = at.toISOString();
      game.updatedAt = new Date().toISOString();
    });
  }

  /** Plays a game: in progress with the score so far, or final. */
  play(game: NflGameRow, state: Exclude<GameState, 'scheduled'>, homeScore: number, visitorScore: number): void {
    game.state = state;
    game.homeScore = homeScore;
    game.visitorScore = visitorScore;
    game.updatedAt = new Date().toISOString();
  }

  routes(): Record<string, FakeRoute> {
    return {
      '/nfl/v1/teams': (request) => {
        onlyFilters(request, []);
        return { body: { data: this.teams } };
      },
      // The league's roster: nobody, until a row that picks players adds them.
      '/nfl/v1/players/active': (request) => {
        onlyFilters(request, ['per_page', 'cursor']);
        return pagedRoute(this.players)(request);
      },
      // Player stats for the box-score sync: each rostered player's line in each asked-for game
      // under way or over, scaled by their team's strength.
      '/nfl/v1/stats': (request) => {
        onlyFilters(request, ['game_ids[]', 'per_page', 'cursor']);
        const ids = request.query.getAll('game_ids[]').map(Number);
        const rows = this.games
          .filter((game) => ids.includes(game.id) && game.state !== 'scheduled')
          .flatMap((game) => this.players.filter((player) => player.team.id === game.home.id || player.team.id === game.visitor.id).map((player) => this.statRow(player, game)));
        const perPage = Number(request.query.get('per_page') ?? '25');
        const start = request.query.has('cursor') ? Number(request.query.get('cursor')) : 0;
        const next = start + perPage;
        return { body: { data: rows.slice(start, next), meta: { per_page: perPage, ...(next < rows.length ? { next_cursor: next } : {}) } } };
      },
      // The season's standings: every team, with its playoff seed once it has one.
      '/nfl/v1/standings': (request) => {
        onlyFilters(request, ['season']);
        const season = Number(request.query.get('season'));
        const seeds = this.seeds.get(season);
        return { body: { data: this.teams.map((team) => ({ team, season, wins: 0, losses: 0, ties: 0, ...(seeds?.has(team.id) && { playoff_seed: seeds.get(team.id) }) })) } };
      },
      '/nfl/v1/games': (request) => {
        onlyFilters(request, ['seasons[]', 'season_types[]', 'weeks[]', 'per_page', 'cursor']);
        return pagedRoute([...this.games.map((game) => this.vendorGame(game)), ...this.teamless.map((game) => this.vendorListedGame(game))], (row, query) => {
          const seasons = query.getAll('seasons[]').map(Number);
          const types = query.getAll('season_types[]');
          const weeks = query.getAll('weeks[]').map(Number);
          return (seasons.length === 0 || seasons.includes(row.season))
            && (types.length === 0 || types.includes(row.postseason ? SEASON_TYPE_VALUE.postseason : SEASON_TYPE_VALUE.regular))
            && (weeks.length === 0 || weeks.includes(row.week));
        })(request);
      },
    };
  }

  /** A game listed before its teams are known, as the vendor sends one: no team fields at all. */
  private vendorListedGame(game: NflListedGame) {
    return {
      id: game.id, updated_at: game.updatedAt, summary: 'TBD at TBD', venue: 'Season Stadium', week: game.week, date: game.date, season: game.season,
      postseason: game.postseason, status: STATUS_TEXT[game.state], status_state: game.state,
    };
  }

  private vendorGame(game: NflGameRow) {
    return {
      id: game.id,
      updated_at: game.updatedAt,
      visitor_team: game.visitor,
      home_team: game.home,
      summary: `${game.visitor.abbreviation} at ${game.home.abbreviation}`,
      venue: 'Season Stadium',
      week: game.week,
      date: game.date,
      season: game.season,
      postseason: game.postseason,
      status: STATUS_TEXT[game.state],
      status_state: game.state,
      home_team_score: game.homeScore,
      visitor_team_score: game.visitorScore,
      ...(game.state === 'final' && this.quarterScores(game)),
    };
  }

  private statRow(player: NflPlayer, game: NflGameRow) {
    const strength = this.strengths.get(player.team.id) ?? 1;
    const line: Readonly<Record<string, number>> = ROSTER_POSITIONS.find((each) => each.code === player.position_abbreviation)?.line ?? {};
    return {
      player, team: player.team, game: this.vendorGame(game),
      ...Object.fromEntries(Object.entries(line).map(([column, perStrength]) => [column, perStrength * strength])),
    };
  }

  private quarterScores(game: NflGameRow) {
    const [home1, home2, home3, home4] = quartersOf(game.homeScore);
    const [visitor1, visitor2, visitor3, visitor4] = quartersOf(game.visitorScore);
    return {
      home_team_q1: home1, home_team_q2: home2, home_team_q3: home3, home_team_q4: home4, home_team_ot: 0,
      visitor_team_q1: visitor1, visitor_team_q2: visitor2, visitor_team_q3: visitor3, visitor_team_q4: visitor4, visitor_team_ot: 0,
    };
  }
}
