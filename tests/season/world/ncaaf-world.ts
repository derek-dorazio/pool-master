/**
 * College football as the fake vendor serves it (test code): teams with their conferences and a
 * season's games in the vendor's own shape (`/ncaaf/v1/games`, `/ncaaf/v1/teams`, checked against
 * `openapi/ncaaf.yml` on every reply). The document gives a game no postseason flag or bowl name,
 * only a week counted on across the season, so a title game or a bowl reaches its slot only by a
 * root admin's confirmation. A suite step moves a game through scheduled and final, and publishes a
 * week's poll (`/ncaaf/v1/rankings`, #2165); the routes read the world as it stands at each request.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';
import { shiftStarts } from './starts';

export interface NcaafTeam {
  id: number;
  conference: string;
  city: string;
  name: string;
  full_name: string;
  abbreviation: string;
}

export type NcaafGameState = 'scheduled' | 'final';

/** A rostered player, as `/ncaaf/v1/players/active` sends one. */
export interface NcaafPlayer {
  id: number;
  first_name: string;
  last_name: string;
  position: string;
  position_abbreviation: string;
  team: NcaafTeam;
}

/** The positions a team's roster holds here, each a code the league's positions map, with each one's stat line per point of its team's strength. */
const ROSTER_POSITIONS = [
  { code: 'QB', position: 'Quarterback', line: { passing_yards: 30, passing_touchdowns: 1 } },
  { code: 'RB', position: 'Running Back', line: { rushing_yards: 12, rushing_touchdowns: 1 } },
  { code: 'WR', position: 'Wide Receiver', line: { receptions: 1, receiving_yards: 14 } },
  { code: 'TE', position: 'Tight End', line: { receptions: 1, receiving_yards: 9 } },
] as const;

/** The first vendor id of the world's roster players: each team's four follow the one before. */
const ROSTER_FIRST_ID = 66_001;

export interface NcaafGameRow {
  id: number;
  season: number;
  week: number;
  date: string;
  home: NcaafTeam;
  visitor: NcaafTeam;
  state: NcaafGameState;
  homeScore: number;
  awayScore: number;
}

/**
 * The conferences the world's teams play in, as the vendor's teams list sends them: each
 * conference's id from /ncaaf/v1/conferences (SEC, Big Ten, ACC, Big 12), never its name.
 */
const CONFERENCES = ['10', '4', '1', '3'] as const;

/** A final score sent by the quarter: even quarters, the rest in the fourth. */
function quartersOf(total: number): [number, number, number, number] {
  const quarter = Math.floor(total / 4);
  return [quarter, quarter, quarter, total - 3 * quarter];
}

/** Calendar date (UTC) of an instant, as the vendor's `dates[]` filter takes it. */
function calendarDate(at: string): string {
  return at.slice(0, 10);
}

/** Throws on a filter this world does not apply, so a request it would answer wrongly is loud. */
function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The NCAAF world does not apply ${name} on ${request.path}`);
  }
}

export class NcaafWorld {
  readonly teams: NcaafTeam[];
  readonly games: NcaafGameRow[] = [];
  private nextGameId = 700_001;
  /** The league's roster: empty until `rosterPlayers` fills it. */
  readonly players: NcaafPlayer[] = [];
  /** Each published week's poll, by season and week: its teams, best first. A week not here has none published. */
  private readonly polls = new Map<string, readonly NcaafTeam[]>();
  /** How strong each team plays, by team id: each of its players' stat lines scale with it. */
  private readonly strengths = new Map<number, number>();

  /** `perConference` teams in each of four conferences. */
  constructor(perConference: number) {
    this.teams = CONFERENCES.flatMap((conference, conferenceIndex) => Array.from({ length: perConference }, (_, index) => {
      const number = conferenceIndex * perConference + index + 1;
      return { id: 6001 + number, conference, city: `College Town ${String(number)}`, name: `Scholars ${String(number)}`, full_name: `College Town ${String(number)} Scholars ${String(number)}`, abbreviation: `C${String(number)}` };
    }));
  }

  /** Gives every team a player at each roster position. */
  rosterPlayers(): void {
    for (const [teamIndex, team] of this.teams.entries()) {
      for (const [index, { code, position }] of ROSTER_POSITIONS.entries()) {
        this.players.push({ id: ROSTER_FIRST_ID + teamIndex * 10 + index, first_name: team.name, last_name: code, position, position_abbreviation: code, team });
      }
    }
  }

  /** Sets how strong a team plays: its players' stat lines in every game it plays scale with it. */
  strength(team: NcaafTeam, strength: number): void {
    this.strengths.set(team.id, strength);
  }

  /** The teams of one conference, in the order the world made them. */
  conference(index: number): NcaafTeam[] {
    return this.teams.filter((team) => team.conference === CONFERENCES[index]);
  }

  /** Adds a scheduled game of the season's week, starting at `at`. */
  schedule(season: number, week: number, home: NcaafTeam, visitor: NcaafTeam, at: Date): NcaafGameRow {
    const game: NcaafGameRow = { id: this.nextGameId++, season, week, date: at.toISOString(), home, visitor, state: 'scheduled', homeScore: 0, awayScore: 0 };
    this.games.push(game);
    return game;
  }

  /** The vendor brings the games forward, the earliest to start at `to`, keeping their gaps; answers the last start. */
  bringForward(games: readonly NcaafGameRow[], to: Date): Date {
    return shiftStarts(games, to, (game) => new Date(game.date), (game, at) => { game.date = at.toISOString(); });
  }

  /** Publishes the week's poll: the teams ranked, best first, ranked 1 onward. */
  publishPoll(season: number, week: number, ranked: readonly NcaafTeam[]): void {
    this.polls.set(`${String(season)}/${String(week)}`, ranked);
  }

  /** Finishes a game with its final score. */
  finish(game: NcaafGameRow, homeScore: number, awayScore: number): void {
    game.state = 'final';
    game.homeScore = homeScore;
    game.awayScore = awayScore;
  }

  routes(): Record<string, FakeRoute> {
    return {
      '/ncaaf/v1/teams': (request) => {
        onlyFilters(request, []);
        return { body: { data: this.teams } };
      },
      '/ncaaf/v1/games': (request) => {
        onlyFilters(request, ['seasons[]', 'dates[]', 'per_page', 'cursor']);
        return pagedRoute(this.games.map((game) => this.vendorGame(game)), (row, query) => {
          const seasons = query.getAll('seasons[]').map(Number);
          const dates = query.getAll('dates[]');
          return (seasons.length === 0 || seasons.includes(row.season)) && (dates.length === 0 || dates.includes(calendarDate(row.date)));
        })(request);
      },
      // A week's poll, as the vendor lists rankings: by season and week, none for a week not yet published.
      '/ncaaf/v1/rankings': (request) => {
        onlyFilters(request, ['season', 'week']);
        const season = Number(request.query.get('season'));
        const week = Number(request.query.get('week'));
        const ranked = this.polls.get(`${String(season)}/${String(week)}`) ?? [];
        return { body: { data: ranked.map((team, index) => ({ team, season, week, rank: index + 1, first_place_votes: null, points: null, trend: null, record: null })) } };
      },
      // The box score read: no player is rostered here, so every final game's box score is empty.
      // A league whose players are rated reads them once its games are final.
      // The league's active players: nobody, until a row that picks players adds them.
      '/ncaaf/v1/players/active': (request) => {
        onlyFilters(request, ['per_page', 'cursor']);
        return pagedRoute(this.players)(request);
      },
      // Player stats for the box-score sync: each rostered player's line in each asked-for game
      // that is over, scaled by their team's strength (none while the world rosters nobody).
      '/ncaaf/v1/player_stats': (request) => {
        onlyFilters(request, ['game_ids[]', 'per_page', 'cursor']);
        const ids = request.query.getAll('game_ids[]').map(Number);
        const rows = this.games
          .filter((game) => ids.includes(game.id) && game.state === 'final')
          .flatMap((game) => this.players.filter((player) => player.team === game.home || player.team === game.visitor).map((player) => this.statRow(player, game)));
        return pagedRoute(rows)(request);
      },
    };
  }

  /** A box score row, its id unique per (game, player): the fake vendor pages by row id. */
  private statRow(player: NcaafPlayer, game: NcaafGameRow) {
    const strength = this.strengths.get(player.team.id) ?? 1;
    const line: Readonly<Record<string, number>> = ROSTER_POSITIONS.find((each) => each.code === player.position_abbreviation)?.line ?? {};
    return {
      id: game.id * 1000 + (player.id - ROSTER_FIRST_ID),
      player, team: player.team, game: this.vendorGame(game),
      ...Object.fromEntries(Object.entries(line).map(([column, perStrength]) => [column, perStrength * strength])),
    };
  }

  private vendorGame(game: NcaafGameRow) {
    const final = game.state === 'final';
    const [home1, home2, home3, home4] = quartersOf(game.homeScore);
    const [away1, away2, away3, away4] = quartersOf(game.awayScore);
    return {
      id: game.id,
      date: game.date,
      season: game.season,
      week: game.week,
      status: final ? 'Final' : 'Scheduled',
      status_state: game.state,
      home_team: game.home,
      visitor_team: game.visitor,
      // The document types a score and the period as integers, so a game not started sends none.
      ...(final && {
        period: 4,
        home_score: game.homeScore,
        away_score: game.awayScore,
        home_score_q1: home1, home_score_q2: home2, home_score_q3: home3, home_score_q4: home4, home_score_ot: 0,
        away_score_q1: away1, away_score_q2: away2, away_score_q3: away3, away_score_q4: away4, away_score_ot: 0,
      }),
    };
  }
}
