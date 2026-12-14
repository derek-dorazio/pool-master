/**
 * A best-of-series league as the fake vendor serves it (test code): teams, a season's games and,
 * where the vendor sends them, its standings, in the vendor's own shape for the league (each reply
 * checked against the league's document in `tests/fixtures/balldontlie/openapi`). The vendor names
 * no round: a playoff series is the games between the same two teams, each game marked as the
 * season's postseason (or its play-in). A league's `SeriesDialect` says where its endpoints are,
 * which filters each takes and how it spells a team and a game; the world itself is the same for
 * every league. A suite step schedules a game and finishes it; the routes read the world as it
 * stands at each request.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';
import { shiftStarts } from './starts';

/** The first vendor id of the world's roster players: each team's ten follow the one before. */
const ROSTER_FIRST_ID = 85_001;

export interface SeriesTeam {
  id: number;
  /** The conference as the vendor spells it ("East", "Eastern", "Eastern Conference", "American"). */
  conference: string;
  city: string;
  name: string;
  full_name: string;
  abbreviation: string;
}

export type SeriesGameState = 'scheduled' | 'final';

/** A rostered player: their team, and the position code the vendor states for them. */
export interface SeriesPlayer {
  id: number;
  first_name: string;
  last_name: string;
  code: string;
  team: SeriesTeam;
}

/**
 * Where a league's vendor lists its active players and how it states one, for a league the app
 * reads a roster for (its roster sync asks whether a row picks players or not), and, for a league
 * whose rows pick players, their box score lines: `lines` is each position code a team's roster
 * holds here, with that player's stat line per point of their team's strength.
 */
export interface SeriesRosterDialect {
  path: string;
  /** The query filters its players list takes: a season list (the NHL's) is asked for its seasons. */
  filters: readonly string[];
  /** A player as the list states them, asked for `seasons` (none for an active players list). */
  vendorPlayer(player: SeriesPlayer, seasons: readonly number[]): { id: number };
  boxScore?: {
    lines: Readonly<Record<string, Readonly<Record<string, number>>>>;
    statRow(player: SeriesPlayer, game: SeriesGameRow, stats: Readonly<Record<string, number>>): { id: number };
  };
}

/** Which part of the season a game is: the vendor's own season-type words differ by league. */
export type SeriesGameKind = 'regular' | 'playIn' | 'postseason';

export interface SeriesGameRow {
  id: number;
  season: number;
  kind: SeriesGameKind;
  /** Its start. A league whose vendor sends only a day sends this start's UTC day. */
  at: Date;
  home: SeriesTeam;
  visitor: SeriesTeam;
  state: SeriesGameState;
  homeScore: number;
  visitorScore: number;
}

/** A league's endpoints and words, as its vendor document has them. */
export interface SeriesDialect {
  /** The league code the run's provider league is turned on by, and its row of `BALLDONTLIE_PATHS`. */
  code: string;
  /** Where its endpoints are ("/nba/v1"). */
  prefix: string;
  /** The vendor's two conference names. */
  conferences: readonly [string, string];
  /** True where the teams endpoint pages its list; false where it answers one page. */
  teamsPaged: boolean;
  /** The games endpoint's filters this world applies, and whether a game passes them. */
  gameFilters: readonly string[];
  passes(game: SeriesGameRow, query: URLSearchParams): boolean;
  /** A team and a game as the vendor sends them. */
  vendorTeam(team: SeriesTeam): object;
  vendorGame(game: SeriesGameRow): object;
  /** The box score endpoint (empty while this world rosters no player) and its filters. */
  stats: { path: string; gameIdsFilter: string; filters: readonly string[] };
  /** Its active players and box score lines, where a row picks players. */
  roster?: SeriesRosterDialect;
  /** True where the vendor sends each team's playoff seed in its standings (`playoff_seed`). */
  sendsSeeds: boolean;
}

const day = (at: Date) => at.toISOString().slice(0, 10);
const daysOf = (query: URLSearchParams, param: string) => query.getAll(param);
const inDays = (game: SeriesGameRow, days: readonly string[]) => days.length === 0 || days.includes(day(game.at));
const inSpan = (game: SeriesGameRow, query: URLSearchParams) => {
  const from = query.get('start_date');
  const to = query.get('end_date');
  return (from === null || day(game.at) >= from) && (to === null || day(game.at) <= to);
};
const inSeasons = (game: SeriesGameRow, seasons: readonly string[]) => seasons.length === 0 || seasons.map(Number).includes(game.season);
/** The `postseason` flag filter: absent reads every game, `true` the postseason, `false` the rest. */
const byPostseasonFlag = (game: SeriesGameRow, query: URLSearchParams) => {
  const flag = query.get('postseason');
  return flag === null || (flag === 'true') === (game.kind === 'postseason');
};
/** A box score row's id, unique per (game, player): the fake vendor pages by row id. */
const statRowId = (player: SeriesPlayer, game: SeriesGameRow) => game.id * 10_000 + (player.id - ROSTER_FIRST_ID);
const STATUS_TEXT: Record<SeriesGameState, string> = { scheduled: 'Scheduled', final: 'Final' };
const basketballTeam = (team: SeriesTeam) => team;

/** The WNBA: seeds in its standings, a start time on every game. */
export const WNBA_DIALECT: SeriesDialect = {
  code: 'wnba',
  prefix: '/wnba/v1',
  conferences: ['Eastern Conference', 'Western Conference'],
  teamsPaged: false,
  gameFilters: ['seasons[]', 'start_date', 'end_date', 'per_page', 'cursor'],
  passes: (game, query) => inSeasons(game, query.getAll('seasons[]')) && inSpan(game, query),
  vendorTeam: basketballTeam,
  vendorGame: (game) => ({
    id: game.id,
    date: game.at.toISOString(),
    season: game.season,
    postseason: game.kind !== 'regular',
    status: STATUS_TEXT[game.state],
    status_state: game.state,
    period: game.state === 'final' ? 4 : 0,
    home_team: game.home,
    visitor_team: game.visitor,
    ...(game.state === 'final' && { home_score: game.homeScore, away_score: game.visitorScore }),
  }),
  stats: { path: '/wnba/v1/player_stats', gameIdsFilter: 'game_ids[]', filters: ['game_ids[]', 'per_page', 'cursor'] },
  // Its active players, the code in `position_abbreviation`: a starting five, G-F and F-C mapping to G and F.
  roster: {
    path: '/wnba/v1/players/active',
    filters: ['per_page', 'cursor'],
    vendorPlayer: (player) => ({ id: player.id, first_name: player.first_name, last_name: player.last_name, position_abbreviation: player.code, team: WNBA_DIALECT.vendorTeam(player.team) }),
    boxScore: {
      lines: {
        G: { pts: 3, reb: 1, ast: 2 },
        'G-F': { pts: 3, reb: 1, ast: 1 },
        F: { pts: 2, reb: 2, ast: 1 },
        'F-C': { pts: 2, reb: 2, ast: 0 },
        C: { pts: 2, reb: 3, ast: 0 },
      },
      statRow: (player, game, stats) => ({
        id: statRowId(player, game),
        min: '36',
        ...stats,
        player: WNBA_DIALECT.roster?.vendorPlayer(player, []),
        team: WNBA_DIALECT.vendorTeam(player.team),
        game: { id: game.id },
      }),
    },
  },
  sendsSeeds: true,
};

/** The NBA's season-type words, as `season_type` takes them. */
const NBA_SEASON_TYPES: Record<SeriesGameKind, string> = { regular: 'regular', playIn: 'playin', postseason: 'playoffs' };

/** The NBA: a play-in read by its own season type, a start time on every game, no seeds sent. */
export const NBA_DIALECT: SeriesDialect = {
  code: 'nba',
  prefix: '/nba/v1',
  conferences: ['East', 'West'],
  teamsPaged: false,
  gameFilters: ['seasons[]', 'season_type', 'start_date', 'end_date', 'per_page', 'cursor'],
  passes: (game, query) => {
    const seasonType = query.get('season_type');
    return inSeasons(game, query.getAll('seasons[]')) && inSpan(game, query) && (seasonType === null || seasonType === NBA_SEASON_TYPES[game.kind]);
  },
  vendorTeam: basketballTeam,
  vendorGame: (game) => ({
    id: game.id,
    date: day(game.at),
    datetime: game.at.toISOString(),
    season: game.season,
    postseason: game.kind === 'postseason',
    status: STATUS_TEXT[game.state],
    status_state: game.state,
    period: game.state === 'final' ? 4 : 0,
    home_team: game.home,
    visitor_team: game.visitor,
    home_team_score: game.homeScore,
    visitor_team_score: game.visitorScore,
  }),
  stats: { path: '/nba/v1/stats', gameIdsFilter: 'game_ids[]', filters: ['game_ids[]', 'per_page', 'cursor'] },
  // A starting five, each by the code the vendor states in `position`: G-F and F-C map to G and F.
  roster: {
    path: '/nba/v1/players/active',
    filters: ['per_page', 'cursor'],
    vendorPlayer: (player) => ({ id: player.id, first_name: player.first_name, last_name: player.last_name, position: player.code, team: player.team }),
    boxScore: {
      lines: {
        G: { pts: 3, reb: 1, ast: 2 },
        'G-F': { pts: 3, reb: 1, ast: 1 },
        F: { pts: 2, reb: 2, ast: 1 },
        'F-C': { pts: 2, reb: 2, ast: 0 },
        C: { pts: 2, reb: 3, ast: 0 },
      },
      statRow: (player, game, stats) => ({
        id: statRowId(player, game),
        min: '36',
        ...stats,
        player: NBA_DIALECT.roster?.vendorPlayer(player, []),
        team: player.team,
        game: NBA_DIALECT.vendorGame(game),
      }),
    },
  },
  sendsSeeds: false,
};

/** The NHL: games by the `postseason` flag, each on its day (`game_date`) and at its start (`start_time_utc`), no seeds sent. */
export const NHL_DIALECT: SeriesDialect = {
  code: 'nhl',
  prefix: '/nhl/v1',
  conferences: ['Eastern', 'Western'],
  teamsPaged: true,
  gameFilters: ['seasons', 'postseason', 'dates', 'per_page', 'cursor'],
  passes: (game, query) => inSeasons(game, query.getAll('seasons')) && byPostseasonFlag(game, query) && inDays(game, daysOf(query, 'dates')),
  vendorTeam: (team) => ({ id: team.id, full_name: team.full_name, tricode: team.abbreviation, conference_name: team.conference }),
  vendorGame: (game) => ({
    id: game.id,
    season: game.season,
    game_date: day(game.at),
    start_time_utc: game.at.toISOString(),
    home_team: NHL_DIALECT.vendorTeam(game.home),
    away_team: NHL_DIALECT.vendorTeam(game.visitor),
    status_state: game.state,
    postseason: game.kind === 'postseason',
    ...(game.state === 'final' && { home_score: game.homeScore, away_score: game.visitorScore, period: 3 }),
  }),
  stats: { path: '/nhl/v1/box_scores', gameIdsFilter: 'game_ids', filters: ['game_ids', 'per_page', 'cursor'] },
  // Its season players list: each player with the team they played for in each season asked, the
  // code in `position_code` (L and R are the wings): four skaters a team, no goalie (not pickable).
  roster: {
    path: '/nhl/v1/players',
    filters: ['seasons', 'per_page', 'cursor'],
    vendorPlayer: (player, seasons) => ({
      id: player.id,
      first_name: player.first_name,
      last_name: player.last_name,
      position_code: player.code,
      teams: seasons.map((season) => ({ ...NHL_DIALECT.vendorTeam(player.team), season })),
    }),
    boxScore: {
      lines: {
        C: { goals: 1, assists: 1, shots_on_goal: 3 },
        L: { goals: 1, assists: 0, shots_on_goal: 2 },
        R: { goals: 0, assists: 1, shots_on_goal: 2 },
        D: { goals: 0, assists: 1, shots_on_goal: 1 },
      },
      statRow: (player, game, stats) => ({
        id: statRowId(player, game),
        ...stats,
        player: NHL_DIALECT.roster?.vendorPlayer(player, []),
        team: NHL_DIALECT.vendorTeam(player.team),
        game: NHL_DIALECT.vendorGame(game),
        position: player.code,
      }),
    },
  },
  sendsSeeds: false,
};

/** MLB: games by the `postseason` flag, a start time on every game, its two leagues as conferences, no seeds sent. */
export const MLB_DIALECT: SeriesDialect = {
  code: 'mlb',
  prefix: '/mlb/v1',
  conferences: ['American', 'National'],
  teamsPaged: false,
  gameFilters: ['seasons[]', 'postseason', 'dates[]', 'per_page', 'cursor'],
  passes: (game, query) => inSeasons(game, query.getAll('seasons[]')) && byPostseasonFlag(game, query) && inDays(game, daysOf(query, 'dates[]')),
  vendorTeam: (team) => ({ id: team.id, display_name: team.full_name, name: team.name, location: team.city, abbreviation: team.abbreviation, league: team.conference }),
  vendorGame: (game) => ({
    id: game.id,
    season: game.season,
    postseason: game.kind === 'postseason',
    date: game.at.toISOString(),
    home_team: MLB_DIALECT.vendorTeam(game.home),
    away_team: MLB_DIALECT.vendorTeam(game.visitor),
    status: STATUS_TEXT[game.state],
    status_state: game.state,
    ...(game.state === 'final' && { home_team_data: { runs: game.homeScore }, away_team_data: { runs: game.visitorScore } }),
  }),
  stats: { path: '/mlb/v1/stats', gameIdsFilter: 'game_ids[]', filters: ['game_ids[]', 'per_page', 'cursor'] },
  // Its active players, the code in `position`: five batters a team (CF maps to OF), no pitcher (not pickable).
  roster: {
    path: '/mlb/v1/players/active',
    filters: ['per_page', 'cursor'],
    vendorPlayer: (player) => ({ id: player.id, first_name: player.first_name, last_name: player.last_name, position: player.code, team: MLB_DIALECT.vendorTeam(player.team) }),
    boxScore: {
      lines: {
        CF: { total_bases: 2, runs: 1, rbi: 1, bb: 0, stolen_bases: 1 },
        SS: { total_bases: 1, runs: 1, rbi: 0, bb: 1, stolen_bases: 1 },
        '1B': { total_bases: 2, runs: 0, rbi: 1, bb: 1, stolen_bases: 0 },
        DH: { total_bases: 2, runs: 1, rbi: 1, bb: 0, stolen_bases: 0 },
        C: { total_bases: 1, runs: 0, rbi: 1, bb: 0, stolen_bases: 0 },
      },
      // MLB names the game by `game_id`, not a nested game.
      statRow: (player, game, stats) => ({
        id: statRowId(player, game),
        ...stats,
        player: MLB_DIALECT.roster?.vendorPlayer(player, []),
        team: MLB_DIALECT.vendorTeam(player.team),
        game_id: game.id,
      }),
    },
  },
  sendsSeeds: false,
};

/** Throws on a filter this world does not apply, so a request it would answer wrongly is loud. */
function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The series world does not apply ${name} on ${request.path}`);
  }
}

export class SeriesWorld {
  readonly teams: SeriesTeam[];
  readonly games: SeriesGameRow[] = [];
  /** Each season's playoff seeds, by team id: what the standings send as `playoff_seed`. */
  private readonly seeds = new Map<number, Map<number, number>>();
  private nextGameId = 950_001;
  /** The league's roster: empty until `rosterPlayers` fills it. */
  readonly players: SeriesPlayer[] = [];
  /** How strong each team plays, by team id: each of its players' stat lines scale with it. */
  private readonly strengths = new Map<number, number>();

  /** `teamCount` teams, alternating between the league's two conferences. */
  constructor(readonly dialect: SeriesDialect, teamCount: number) {
    const tag = dialect.code.toUpperCase();
    this.teams = Array.from({ length: teamCount }, (_, index) => ({
      id: 7501 + index,
      conference: dialect.conferences[index % 2],
      city: `Season City ${String(index + 1)}`,
      name: `${tag} Club ${String(index + 1)}`,
      full_name: `Season City ${String(index + 1)} ${tag} Club ${String(index + 1)}`,
      abbreviation: `${tag.slice(0, 1)}${String(index + 1)}`,
    }));
  }

  /** The team the API names (a Season team's name is the vendor's full name). */
  teamNamed(name: string): SeriesTeam {
    const team = this.teams.find((each) => each.full_name === name);
    if (!team) throw new Error(`The world has no team named ${name}`);
    return team;
  }

  /** Seeds a team for the season's playoffs, as the standings will send it. */
  seed(season: number, team: SeriesTeam, seed: number): void {
    const seeds = this.seeds.get(season) ?? new Map<number, number>();
    seeds.set(team.id, seed);
    this.seeds.set(season, seeds);
  }

  /** Gives every team a player at each position code its dialect's roster lists. */
  rosterPlayers(): void {
    const lines = this.dialect.roster?.boxScore?.lines;
    if (!lines) throw new Error(`The ${this.dialect.code} world rosters no player`);
    for (const [teamIndex, team] of this.teams.entries()) {
      for (const [index, code] of Object.keys(lines).entries()) {
        this.players.push({ id: ROSTER_FIRST_ID + teamIndex * 10 + index, first_name: team.name, last_name: code, code, team });
      }
    }
  }

  /** Sets how strong a team plays: its players' stat lines in every game it plays scale with it. */
  strength(team: SeriesTeam, strength: number): void {
    this.strengths.set(team.id, strength);
  }

  /** Adds a scheduled game, starting at `at`. */
  schedule(season: number, kind: SeriesGameKind, home: SeriesTeam, visitor: SeriesTeam, at: Date): SeriesGameRow {
    const game: SeriesGameRow = { id: this.nextGameId++, season, kind, at, home, visitor, state: 'scheduled', homeScore: 0, visitorScore: 0 };
    this.games.push(game);
    return game;
  }

  /** The vendor brings the games forward, the earliest to start at `to`, keeping their gaps; answers the last start. */
  bringForward(games: readonly SeriesGameRow[], to: Date): Date {
    return shiftStarts(games, to, (game) => game.at, (game, at) => { game.at = at; });
  }

  /** Finishes a game with its final score. */
  finish(game: SeriesGameRow, homeScore: number, visitorScore: number): void {
    game.state = 'final';
    game.homeScore = homeScore;
    game.visitorScore = visitorScore;
  }

  routes(): Record<string, FakeRoute> {
    const { dialect } = this;
    const { prefix } = dialect;
    const routes: Record<string, FakeRoute> = {
      [`${prefix}/teams`]: (request) => {
        const teams = this.teams.map((team) => ({ ...dialect.vendorTeam(team), id: team.id }));
        if (dialect.teamsPaged) {
          onlyFilters(request, ['per_page', 'cursor']);
          return pagedRoute(teams)(request);
        }
        onlyFilters(request, []);
        return { body: { data: teams } };
      },
      // Player stats for the box-score sync: each rostered player's line in each asked-for game
      // that is over, scaled by their team's strength (none while the world rosters nobody).
      [dialect.stats.path]: (request) => {
        onlyFilters(request, dialect.stats.filters);
        const ids = request.query.getAll(dialect.stats.gameIdsFilter).map(Number);
        const rows = this.games
          .filter((game) => ids.includes(game.id) && game.state === 'final')
          .flatMap((game) => this.players.filter((player) => player.team === game.home || player.team === game.visitor).map((player) => this.statRow(player, game)));
        return pagedRoute(rows)(request);
      },
      [`${prefix}/games`]: (request) => {
        onlyFilters(request, dialect.gameFilters);
        const rows = this.games.filter((game) => dialect.passes(game, request.query)).map((game) => ({ ...dialect.vendorGame(game), id: game.id }));
        return pagedRoute(rows)(request);
      },
    };
    if (dialect.roster) {
      const roster = dialect.roster;
      // The league's active players: nobody, until a row that picks players adds them.
      routes[roster.path] = (request) => {
        onlyFilters(request, roster.filters);
        const seasons = request.query.getAll('seasons').map(Number);
        return pagedRoute(this.players.map((player) => roster.vendorPlayer(player, seasons)))(request);
      };
    }
    if (dialect.sendsSeeds) {
      // The season's standings: every team, with its playoff seed once it has one.
      routes[`${prefix}/standings`] = (request) => {
        onlyFilters(request, ['season']);
        const season = Number(request.query.get('season'));
        const seeds = this.seeds.get(season);
        return { body: { data: this.teams.map((team) => ({ team: dialect.vendorTeam(team), season, conference: team.conference, wins: 0, losses: 0, ...(seeds?.has(team.id) && { playoff_seed: seeds.get(team.id) }) })) } };
      };
    }
    return routes;
  }

  private statRow(player: SeriesPlayer, game: SeriesGameRow): { id: number } {
    const boxScore = this.dialect.roster?.boxScore;
    if (!boxScore) throw new Error(`The ${this.dialect.code} world rosters no player`);
    const strength = this.strengths.get(player.team.id) ?? 1;
    const line = boxScore.lines[player.code] ?? {};
    return boxScore.statRow(player, game, Object.fromEntries(Object.entries(line).map(([column, perStrength]) => [column, perStrength * strength])));
  }
}
