/**
 * A soccer league as the fake vendor serves it (test code): teams and a season's matches in the
 * vendor's own shape (`<prefix>/matches`, `<prefix>/teams`, `<prefix>/rosters`, checked against the league's
 * vendored document on every reply). A suite step schedules a match on a round and plays it; the
 * routes read the world as it stands at each request. `prefix` is the league's path, such as
 * `/epl/v2` or `/mls/v1`.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';
import { shiftStarts } from './starts';

export interface SoccerTeamRow {
  id: number;
  name: string;
  short_name: string;
  abbreviation: string;
  location: string;
}

type MatchState = 'scheduled' | 'in_progress' | 'final';

export interface SoccerMatchRow {
  id: number;
  season: number;
  /** The match's round number; null for a match the vendor numbers in no round, such as a playoff match. */
  round: number | null;
  date: string;
  home: SoccerTeamRow;
  away: SoccerTeamRow;
  state: MatchState;
  homeScore: number | null;
  awayScore: number | null;
}

const STATUS_TEXT: Record<MatchState, string> = { scheduled: 'Scheduled', in_progress: 'In Progress', final: 'Full Time' };

function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The soccer world does not apply ${name} on ${request.path}`);
  }
}

export class SoccerWorld {
  readonly teams: SoccerTeamRow[];
  readonly matches: SoccerMatchRow[] = [];
  private nextMatchId = 950_001;

  /** `statsMatchParam` is how the league's player stats endpoint takes match ids: `match_ids` or `match_ids[]`. */
  constructor(private readonly prefix: string, private readonly statsMatchParam: string, teamCount: number) {
    this.teams = Array.from({ length: teamCount }, (_, index) => ({
      id: 8001 + index,
      name: `Season Town ${String(index + 1)} FC`,
      short_name: `Season Town ${String(index + 1)}`,
      abbreviation: `ST${String(index + 1)}`,
      location: `Season Town ${String(index + 1)}`,
    }));
  }

  /** Adds a scheduled match of the round (null: of no round), kicking off at `at`. */
  schedule(season: number, round: number | null, home: SoccerTeamRow, away: SoccerTeamRow, at: Date): SoccerMatchRow {
    const match: SoccerMatchRow = { id: this.nextMatchId++, season, round, date: at.toISOString(), home, away, state: 'scheduled', homeScore: null, awayScore: null };
    this.matches.push(match);
    return match;
  }

  /** The vendor brings the matches forward, the earliest to kick off at `to`, keeping their gaps; answers the last kickoff. */
  bringForward(matches: readonly SoccerMatchRow[], to: Date): Date {
    return shiftStarts(matches, to, (match) => new Date(match.date), (match, at) => { match.date = at.toISOString(); });
  }

  /** Plays a match to full time with the score. */
  finish(match: SoccerMatchRow, homeScore: number, awayScore: number): void {
    match.state = 'final';
    match.homeScore = homeScore;
    match.awayScore = awayScore;
  }

  routes(): Record<string, FakeRoute> {
    return {
      [`${this.prefix}/teams`]: (request) => {
        onlyFilters(request, ['season']);
        return { body: { data: this.teams } };
      },
      [`${this.prefix}/matches`]: (request) => {
        onlyFilters(request, ['season', 'per_page', 'cursor']);
        return pagedRoute(this.matches.map((match) => this.vendorMatch(match)), (row, query) => {
          const season = query.get('season');
          return season === null || row.season === Number(season);
        })(request);
      },
      // A team's roster for the roster sync, which runs for a league whose feed position codes are
      // mapped (#3878): nobody is rostered in a row that picks no players.
      [`${this.prefix}/rosters`]: (request) => {
        onlyFilters(request, ['team_id', 'season']);
        return { body: { data: [] } };
      },
      // Player stats for the box-score sync: nobody plays in a row that picks no players.
      [`${this.prefix}/player_match_stats`]: (request) => {
        onlyFilters(request, [this.statsMatchParam, 'per_page', 'cursor']);
        return { body: { data: [], meta: { per_page: Number(request.query.get('per_page') ?? '25') } } };
      },
    };
  }

  private vendorMatch(match: SoccerMatchRow) {
    return {
      id: match.id,
      season: match.season,
      home_team_id: match.home.id,
      away_team_id: match.away.id,
      date: match.date,
      name: `${match.home.name} vs ${match.away.name}`,
      short_name: `${match.home.abbreviation} v ${match.away.abbreviation}`,
      status: STATUS_TEXT[match.state],
      status_state: match.state,
      status_detail: null,
      home_score: match.homeScore,
      away_score: match.awayScore,
      venue_name: 'Season Ground',
      venue_city: match.home.location,
      round_number: match.round,
    };
  }
}
