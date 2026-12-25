/**
 * An NCAA basketball tournament as the fake vendor serves it (test code), the men's under `ncaab`
 * or the women's under `ncaaw`, whose documents have the same paths and shapes: every Division I
 * team, the tournament's bracket (`/ncaab/v1/bracket`: each game's vendor round, region, date and
 * its two teams with their seeds, a side still to be decided naming no team) and the games list
 * (`/ncaab/v1/games`: the same games by the same ids, scored by the half), each reply checked
 * against `openapi/ncaab.yml` (or `ncaaw.yml`). Each vendor numbers its rounds its own way (the
 * men's 1 for the First Four to 7 for the championship, the women's 0 to 6: the Season's slot
 * mappings say which), and the men's names regions only for the rounds played inside one. A suite step schedules a
 * bracket game and finishes it; the routes read the world as it stands at each request.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';
import { shiftStarts } from './starts';

export interface NcaaTeam {
  id: number;
  conference_id: number;
  name: string;
  full_name: string;
  abbreviation: string;
}

/** A region of the bracket, as the vendor names it. */
export interface NcaaRegion {
  id: number;
  label: string;
}

/** One side of a bracket game: its team once decided, and the seed the bracket gives it. */
export interface NcaaSide {
  team: NcaaTeam | null;
  seed: number;
}

export type NcaaGameState = 'scheduled' | 'final';

/** A rostered player: their team, and the position code the vendor states for them in `position`. */
export interface NcaaPlayer {
  id: number;
  first_name: string;
  last_name: string;
  code: string;
  team: NcaaTeam;
  /** Their stat line in each game, per point of their team's strength. */
  line: Readonly<Record<'pts' | 'reb' | 'ast', number>>;
}

/** The first vendor id of the world's roster players: each team's five follow the one before. */
const ROSTER_FIRST_ID = 65_001;

/**
 * A team's starting five, by the code the vendor states in `position` (G, F or C, the codes the
 * league's positions map), with each one's stat line per point of their team's strength: a guard
 * scores most, a center rebounds most.
 */
const STARTING_FIVE: ReadonlyArray<readonly [code: string, line: NcaaPlayer['line']]> = [
  ['G', { pts: 3, reb: 1, ast: 2 }],
  ['G', { pts: 3, reb: 1, ast: 1 }],
  ['F', { pts: 2, reb: 2, ast: 1 }],
  ['F', { pts: 2, reb: 2, ast: 0 }],
  ['C', { pts: 2, reb: 3, ast: 0 }],
];

export interface NcaaGameRow {
  id: number;
  season: number;
  /** The vendor's round, as its league's dialect numbers it (`NcaaVendorDialect`); null for a regular-season game, which the bracket never holds. */
  round: number | null;
  region: NcaaRegion | null;
  at: Date;
  home: NcaaSide;
  away: NcaaSide;
  state: NcaaGameState;
  homeScore: number;
  awayScore: number;
}

/**
 * How a league's vendor document serves its tournament: under which prefix, whether its bracket
 * names regions (the men's does; the women's document has none), whether its games list marks a
 * postseason game (the men's does; the women's has no such field), and whether its games are
 * scored by the half (the men's) or by the quarter (the women's).
 */
export interface NcaaVendorDialect {
  prefix: 'ncaab' | 'ncaaw';
  bracketRegions: boolean;
  postseasonField: boolean;
  periods: 'HALVES' | 'QUARTERS';
}

export const NCAAB_VENDOR: NcaaVendorDialect = { prefix: 'ncaab', bracketRegions: true, postseasonField: true, periods: 'HALVES' };
export const NCAAW_VENDOR: NcaaVendorDialect = { prefix: 'ncaaw', bracketRegions: false, postseasonField: false, periods: 'QUARTERS' };

/** Throws on a filter this world does not apply, so a request it would answer wrongly is loud. */
function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The NCAA tournament world does not apply ${name} on ${request.path}`);
  }
}

/** A final score sent by the half: the first half a little under half of it. */
function halvesOf(total: number): [number, number] {
  const first = Math.floor(total / 2) - 1;
  return [first, total - first];
}

/** A final score sent by the quarter: even quarters, the rest in the fourth. */
function quartersOf(total: number): [number, number, number, number] {
  const quarter = Math.floor(total / 4);
  return [quarter, quarter, quarter, total - 3 * quarter];
}

export class NcaaTournamentWorld {
  readonly teams: NcaaTeam[];
  readonly games: NcaaGameRow[] = [];
  private nextGameId = 910_001;
  /** The league's roster: empty until `rosterPlayers` fills it. */
  readonly players: NcaaPlayer[] = [];
  /** How strong each team plays, by team id: each of its players' stat lines scale with it. */
  private readonly strengths = new Map<number, number>();

  /**
   * `count` teams, served as its vendor `dialect` serves its league, each in the vendor conference
   * `conferenceOf` gives by its place in the list: by default, conferences of eight.
   */
  constructor(count: number, private readonly dialect: NcaaVendorDialect = NCAAB_VENDOR, conferenceOf: (index: number) => number = (index) => 1 + Math.floor(index / 8)) {
    this.teams = Array.from({ length: count }, (_, index) => ({
      id: 4001 + index,
      conference_id: conferenceOf(index),
      name: `Hoopers ${String(index + 1)}`,
      full_name: `College ${String(index + 1)} Hoopers`,
      abbreviation: `CH${String(index + 1)}`,
    }));
    // The row finds a team by its full name (the API's seats name teams only so), so no two may share one.
    if (new Set(this.teams.map((team) => team.full_name)).size !== this.teams.length) throw new Error('Two of the world\'s teams share a full name');
  }

  /** Gives every team a starting five, each at a position code the league maps. */
  rosterPlayers(): void {
    for (const [teamIndex, team] of this.teams.entries()) {
      for (const [index, [code, line]] of STARTING_FIVE.entries()) {
        this.players.push({ id: ROSTER_FIRST_ID + teamIndex * 10 + index, first_name: team.name, last_name: `${code}${String(index + 1)}`, code, team, line });
      }
    }
  }

  /** Sets how strong a team plays: its players' stat lines in every game it plays scale with it. */
  strength(team: NcaaTeam, strength: number): void {
    this.strengths.set(team.id, strength);
  }

  teamNamed(fullName: string): NcaaTeam {
    const team = this.teams.find((each) => each.full_name === fullName);
    if (!team) throw new Error(`The world has no team ${fullName}`);
    return team;
  }

  /** Adds a bracket game of the round, its sides as the bracket stands (a side still to be decided names no team); a game of no round (a conference tournament's) the games list alone holds. */
  schedule(season: number, round: number | null, region: NcaaRegion | null, home: NcaaSide, away: NcaaSide, at: Date): NcaaGameRow {
    const game: NcaaGameRow = { id: this.nextGameId++, season, round, region, at, home, away, state: 'scheduled', homeScore: 0, awayScore: 0 };
    this.games.push(game);
    return game;
  }

  /** A regular-season game, listed by the games list only (the bracket holds the tournament's). */
  regularSeason(season: number, home: NcaaTeam, away: NcaaTeam, at: Date, homeScore: number, awayScore: number): void {
    this.games.push({ id: this.nextGameId++, season, round: null, region: null, at, home: { team: home, seed: 0 }, away: { team: away, seed: 0 }, state: 'final', homeScore, awayScore });
  }

  /** The vendor brings the games forward, the earliest to tip off at `to`, keeping their gaps; answers the last tip-off. */
  bringForward(games: readonly NcaaGameRow[], to: Date): Date {
    return shiftStarts(games, to, (game) => game.at, (game, at) => { game.at = at; });
  }

  /** Finishes (or corrects) a game with its final score. */
  finish(game: NcaaGameRow, homeScore: number, awayScore: number): void {
    game.state = 'final';
    game.homeScore = homeScore;
    game.awayScore = awayScore;
  }

  /** The bracket game between two teams, either at home, if the vendor lists one. */
  gameBetween(first: NcaaTeam, second: NcaaTeam): NcaaGameRow | undefined {
    return this.games.find((game) => game.round !== null && ((game.home.team === first && game.away.team === second) || (game.home.team === second && game.away.team === first)));
  }

  /** A side the bracket had left to be decided takes the team that won its way in. */
  decide(game: NcaaGameRow, side: 'home' | 'away', team: NcaaTeam): void {
    game[side] = { ...game[side], team };
  }

  routes(): Record<string, FakeRoute> {
    const tournament = () => this.games.filter((game) => game.round !== null);
    return {
      [`/${this.dialect.prefix}/v1/teams`]: (request) => {
        onlyFilters(request, []);
        return { body: { data: this.teams } };
      },
      // The bracket pages by its own cursor, its game ids: a bracket row has no `id` of its own.
      [`/${this.dialect.prefix}/v1/bracket`]: (request) => {
        onlyFilters(request, ['season', 'per_page', 'cursor']);
        const season = Number(request.query.get('season'));
        const perPage = Number(request.query.get('per_page') ?? '25');
        const cursor = request.query.has('cursor') ? Number(request.query.get('cursor')) : null;
        const rows = tournament().filter((game) => game.season === season && (cursor === null || game.id > cursor)).sort((a, b) => a.id - b.id);
        const page = rows.slice(0, perPage);
        const more = rows.length > perPage;
        return { body: { data: page.map((game) => this.bracketRow(game)), meta: { per_page: perPage, ...(more ? { next_cursor: page[page.length - 1].id } : {}) } } };
      },
      // The games list holds a game once both its teams are known.
      [`/${this.dialect.prefix}/v1/games`]: (request) => {
        onlyFilters(request, ['dates[]', 'start_date', 'end_date', 'per_page', 'cursor']);
        const listed = this.games.filter((game) => game.home.team !== null && game.away.team !== null);
        return pagedRoute(listed.map((game) => this.listedRow(game)), (row, query) => {
          const day = row.date.slice(0, 10);
          const dates = query.getAll('dates[]');
          const start = query.get('start_date');
          const end = query.get('end_date');
          return (dates.length === 0 || dates.includes(day)) && (start === null || day >= start) && (end === null || day <= end);
        })(request);
      },
      // The league's active players: nobody, until a row that picks players adds them.
      [`/${this.dialect.prefix}/v1/players/active`]: (request) => {
        onlyFilters(request, ['per_page', 'cursor']);
        return pagedRoute(this.players.map((player) => this.vendorPlayer(player)))(request);
      },
      // Player stats for the box-score sync: each rostered player's line in each asked-for game
      // that is over, scaled by their team's strength (none while the world rosters nobody).
      [`/${this.dialect.prefix}/v1/player_stats`]: (request) => {
        onlyFilters(request, ['game_ids[]', 'per_page', 'cursor']);
        const ids = request.query.getAll('game_ids[]').map(Number);
        const rows = this.games
          .filter((game) => ids.includes(game.id) && game.state === 'final')
          .flatMap((game) => this.players.filter((player) => player.team === game.home.team || player.team === game.away.team).map((player) => this.statRow(player, game)));
        return pagedRoute(rows)(request);
      },
    };
  }

  private vendorPlayer(player: NcaaPlayer) {
    return { id: player.id, first_name: player.first_name, last_name: player.last_name, position: player.code, team: player.team };
  }

  /** A box score row, its id unique per (game, player): the fake vendor pages by row id. */
  private statRow(player: NcaaPlayer, game: NcaaGameRow) {
    const strength = this.strengths.get(player.team.id) ?? 1;
    return {
      id: game.id * 1000 + (player.id - ROSTER_FIRST_ID),
      player: this.vendorPlayer(player),
      team: player.team,
      game: { id: game.id, date: game.at.toISOString(), season: game.season },
      min: '36',
      pts: player.line.pts * strength,
      reb: player.line.reb * strength,
      ast: player.line.ast * strength,
    };
  }

  private bracketRow(game: NcaaGameRow) {
    const final = game.state === 'final';
    const side = ({ team, seed }: NcaaSide, score: number, won: boolean) => (team === null
      ? { id: null, name: 'TBD', full_name: null, seed: String(seed), score: null, winner: null }
      : { id: team.id, conference_id: team.conference_id, name: team.name, full_name: team.full_name, abbreviation: team.abbreviation, seed: String(seed), score: final ? score : null, winner: final ? won : null });
    return {
      game_id: game.id,
      season: game.season,
      round: game.round,
      ...(this.dialect.bracketRegions && { region_id: game.region?.id ?? null, region_label: game.region?.label ?? null }),
      date: game.at.toISOString(),
      status: final ? 'post' : 'pre',
      status_state: game.state,
      home_team: side(game.home, game.homeScore, game.homeScore > game.awayScore),
      away_team: side(game.away, game.awayScore, game.awayScore > game.homeScore),
    };
  }

  private listedRow(game: NcaaGameRow) {
    const final = game.state === 'final';
    const halves = this.dialect.periods === 'HALVES';
    const periods = (side: 'home' | 'away', total: number) => (halves
      ? Object.fromEntries(halvesOf(total).map((points, index) => [`${side}_score_h${String(index + 1)}`, points]))
      : { ...Object.fromEntries(quartersOf(total).map((points, index) => [`${side}_score_q${String(index + 1)}`, points])), [`${side}_score_ot`]: 0 });
    return {
      id: game.id,
      date: game.at.toISOString(),
      season: game.season,
      ...(this.dialect.postseasonField && { postseason: game.round !== null }),
      status: final ? 'post' : 'pre',
      status_state: game.state,
      home_team: game.home.team,
      visitor_team: game.away.team,
      // The document types a score and the period as integers, so a game not started sends none.
      ...(final && {
        period: halves ? 2 : 4,
        home_score: game.homeScore,
        away_score: game.awayScore,
        ...periods('home', game.homeScore),
        ...periods('away', game.awayScore),
        home_ot_scores: [], away_ot_scores: [],
      }),
    };
  }
}
