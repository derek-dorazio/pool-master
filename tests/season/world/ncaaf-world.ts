/**
 * College football as the fake vendor serves it (test code): teams with their conferences and a
 * season's games in the vendor's own shape (`/ncaaf/v1/games`, `/ncaaf/v1/teams`, checked against
 * `openapi/ncaaf.yml` on every reply). The document gives a game no postseason flag or bowl name,
 * only a week counted on across the season, so a title game or a bowl reaches its slot only by a
 * root admin's confirmation. A suite step moves a game through scheduled and final; the routes
 * read the world as it stands at each request.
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

  /** `perConference` teams in each of four conferences. */
  constructor(perConference: number) {
    this.teams = CONFERENCES.flatMap((conference, conferenceIndex) => Array.from({ length: perConference }, (_, index) => {
      const number = conferenceIndex * perConference + index + 1;
      return { id: 6001 + number, conference, city: `College Town ${String(number)}`, name: `Scholars ${String(number)}`, full_name: `College Town ${String(number)} Scholars ${String(number)}`, abbreviation: `C${String(number)}` };
    }));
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
      // The box score read: no player is rostered here, so every final game's box score is empty.
      // A league whose players are rated reads them once its games are final.
      '/ncaaf/v1/player_stats': (request) => {
        onlyFilters(request, ['game_ids[]', 'per_page', 'cursor']);
        return pagedRoute([])(request);
      },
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
