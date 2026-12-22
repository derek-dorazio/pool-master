/**
 * Golf as the fake vendor serves it (test code): golfers with their world rankings, a season's
 * stroke-play tournaments, each tournament's field and its results, in the vendor's own shape
 * (`/pga/v1/players`, `/pga/v2/...`, checked against `openapi/pga.yml` on every reply). The vendor
 * dates a tournament by day only, so a suite step moves a tournament's day the way the vendor
 * would when one is brought forward, and finishes it with a finishing order. It posts no tee times.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';

export interface Golfer {
  id: number;
  first_name: string;
  last_name: string;
  display_name: string;
  country: string;
  country_code: string;
  owgr: number;
  active: boolean;
}

type TournamentState = 'scheduled' | 'in_progress' | 'final';

/** How a golfer left a tournament before its end, as the vendor's `position` says it. */
export type GolfOut = 'CUT' | 'WD' | 'DQ';

/** The rounds a golfer who is out played: a missed cut plays the first two, a withdrawal one, a disqualification two. */
const ROUNDS_PLAYED_BY_OUT: Readonly<Record<GolfOut, number>> = { CUT: 2, WD: 1, DQ: 2 };

/** How a tournament ends beyond its finishing order. */
export interface FinishOptions {
  /** Golfers who left early, and how. */
  out?: ReadonlyMap<Golfer, GolfOut>;
  /** Golfers level with the golfer before them in the order: the same score, a shared place. */
  levelWithPrevious?: ReadonlySet<Golfer>;
}

export interface TournamentRow {
  id: number;
  name: string;
  season: number;
  /** The vendor's day, `YYYY-MM-DD`. */
  day: string;
  state: TournamentState;
  /** The finishing order, best first, once the tournament is final. */
  order: Golfer[];
  out: Map<Golfer, GolfOut>;
  levelWithPrevious: Set<Golfer>;
  /** Strokes a scorecard correction added to a golfer's last round. */
  corrections: Map<Golfer, number>;
}

/** The rounds of a stroke-play tournament, and the par of its one course. */
const ROUNDS = [1, 2, 3, 4] as const;
const PAR = 72;
/** Competitor ids are the vendor's own, apart from player ids. */
const COMPETITOR_ID_OFFSET = 100_000;

/** The vendor's day for a moment: its UTC date. */
export function vendorDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/** One page holding every row, for an endpoint whose rows carry no id to page by. */
function onePage(rows: readonly unknown[], request: FakeRequest) {
  return { body: { data: rows, meta: { per_page: Number(request.query.get('per_page') ?? '25') } } };
}

function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The golf world does not apply ${name} on ${request.path}`);
  }
}

function summary(golfer: Golfer) {
  return { id: golfer.id, first_name: golfer.first_name, last_name: golfer.last_name, display_name: golfer.display_name, country: golfer.country, country_code: golfer.country_code };
}

export class GolfWorld {
  /** Best ranked first. */
  readonly golfers: Golfer[];
  readonly tournaments: TournamentRow[] = [];
  private nextId = 800_001;

  constructor(golferCount: number) {
    this.golfers = Array.from({ length: golferCount }, (_, index) => ({
      id: 7001 + index,
      first_name: 'Golfer',
      last_name: `Number ${String(index + 1)}`,
      display_name: `Golfer Number ${String(index + 1)}`,
      country: 'Testland',
      country_code: 'TST',
      owgr: index + 1,
      active: true,
    }));
  }

  /** Adds a tournament named `name`, on the vendor's day `day`, with every golfer in its field. */
  schedule(season: number, name: string, day: string): TournamentRow {
    const tournament: TournamentRow = { id: this.nextId++, name, season, day, state: 'scheduled', order: [], out: new Map(), levelWithPrevious: new Set(), corrections: new Map() };
    this.tournaments.push(tournament);
    return tournament;
  }

  /** The vendor moves the tournament to `day` and starts it. */
  start(tournament: TournamentRow, day: string): void {
    tournament.day = day;
    tournament.state = 'in_progress';
  }

  /**
   * The tournament finishes in `order`, best first: each golfer one stroke a round behind the one
   * before, unless level with them; a golfer who is out is listed after every finisher, with the
   * rounds they played.
   */
  finish(tournament: TournamentRow, order: readonly Golfer[], options: FinishOptions = {}): void {
    tournament.state = 'final';
    tournament.out = new Map(options.out ?? []);
    tournament.levelWithPrevious = new Set(options.levelWithPrevious ?? []);
    tournament.order = [...order.filter((golfer) => !tournament.out.has(golfer)), ...order.filter((golfer) => tournament.out.has(golfer))];
  }

  /** A scorecard correction after the tournament is final: `strokes` more on the golfer's last round. */
  correct(tournament: TournamentRow, golfer: Golfer, strokes: number): void {
    tournament.corrections.set(golfer, (tournament.corrections.get(golfer) ?? 0) + strokes);
  }

  /** A golfer's score in each round they played, by the finishing order and any correction. */
  roundScores(tournament: TournamentRow, golfer: Golfer): number[] {
    let rank = 0;
    for (const [index, each] of tournament.order.entries()) {
      if (index > 0 && !tournament.levelWithPrevious.has(each)) rank = index;
      if (each === golfer) break;
    }
    const out = tournament.out.get(golfer);
    const played = out === undefined ? ROUNDS.length : ROUNDS_PLAYED_BY_OUT[out];
    const scores = Array.from({ length: played }, () => PAR - 4 + rank);
    if (out === undefined) scores[scores.length - 1] += tournament.corrections.get(golfer) ?? 0;
    return scores;
  }

  routes(): Record<string, FakeRoute> {
    return {
      '/pga/v1/players': (request) => {
        onlyFilters(request, ['active', 'player_ids[]', 'per_page', 'cursor']);
        return pagedRoute(this.golfers, (row, query) => {
          const ids = query.getAll('player_ids[]').map(Number);
          return ids.length === 0 || ids.includes(row.id);
        })(request);
      },
      '/pga/v2/tournaments': (request) => {
        onlyFilters(request, ['season', 'tournament_ids[]', 'include_format', 'per_page', 'cursor']);
        return pagedRoute(this.tournaments.map((tournament) => this.vendorTournament(tournament)), (row, query) => {
          const season = query.get('season');
          const ids = query.getAll('tournament_ids[]').map(Number);
          return (season === null || row.season === Number(season)) && (ids.length === 0 || ids.includes(row.id));
        })(request);
      },
      '/pga/v2/tournament_competitors': (request) => {
        onlyFilters(request, ['tournament_id', 'competitor_types[]', 'per_page', 'cursor']);
        const tournamentId = Number(request.query.get('tournament_id'));
        const field = this.tournaments.some((tournament) => tournament.id === tournamentId) ? this.golfers : [];
        return pagedRoute(field.map((golfer) => ({
          id: golfer.id + COMPETITOR_ID_OFFSET,
          tournament_id: tournamentId,
          type: 'PLAYER',
          display_name: golfer.display_name,
          short_name: null,
          country: golfer.country,
          country_code: golfer.country_code,
          team_name: null,
          team_color: null,
          parent_competitor_id: null,
          player: summary(golfer),
          members: [],
          roster: [],
        })), () => true)(request);
      },
      // The vendor posts no tee times in this world, so a tournament keeps its day-only start.
      '/pga/v2/tee_times': (request) => {
        onlyFilters(request, ['tournament_id', 'round_number', 'per_page', 'cursor']);
        return onePage([], request);
      },
      '/pga/v2/tournament_results': (request) => {
        onlyFilters(request, ['tournament_id', 'per_page', 'cursor']);
        const tournament = this.tournaments.find((each) => each.id === Number(request.query.get('tournament_id')));
        const rows = tournament?.state === 'final' ? tournament.order.map((golfer, index) => this.vendorResult(tournament, golfer, index)) : [];
        return onePage(rows, request);
      },
    };
  }

  private vendorResult(tournament: TournamentRow, golfer: Golfer, index: number) {
    const scores = this.roundScores(tournament, golfer);
    const total = scores.reduce((sum, score) => sum + score, 0);
    const out = tournament.out.get(golfer);
    // A finisher's place is one more than the finishers who scored better; level finishers share it, as "T2".
    const finishers = tournament.order.filter((each) => !tournament.out.has(each)).map((each) => this.roundScores(tournament, each).reduce((sum, score) => sum + score, 0));
    const place = 1 + finishers.filter((each) => each < total).length;
    const level = finishers.filter((each) => each === total).length > 1;
    return {
      id: tournament.id * 1000 + index,
      tournament: { id: tournament.id, name: tournament.name, format_type: 'STROKE_PLAY' },
      competitor: { id: golfer.id + COMPETITOR_ID_OFFSET, type: 'PLAYER', display_name: golfer.display_name, parent_competitor_id: null, player: summary(golfer) },
      position: out ?? `${level ? 'T' : ''}${String(place)}`,
      position_numeric: out === undefined ? place : null,
      status: null,
      scoring: { strokes: total, to_par: total - PAR * scores.length, points: null, score_display: null },
      earnings: null,
      made_cut: out !== 'CUT',
      thru: 'F',
      current_round: scores.length,
      group_number: null,
      tee_time: null,
      course: null,
      result: null,
      rounds: scores.map((score, roundIndex) => ({
        id: (tournament.id * 1000 + index) * 10 + roundIndex + 1,
        round_number: roundIndex + 1,
        round_format: null,
        score,
        par_relative_score: score - PAR,
        points: null,
        score_display: null,
        status: null,
        tee_time: null,
        starting_hole: null,
      })),
    };
  }

  private vendorTournament(tournament: TournamentRow) {
    // A final tournament's rounds are all final; one in progress is playing its first round.
    const roundState = (round: number) => (tournament.state === 'final' ? 'final' : tournament.state === 'in_progress' && round === 1 ? 'in_progress' : 'scheduled');
    return {
      id: tournament.id,
      season: tournament.season,
      name: tournament.name,
      start_date: tournament.day,
      end_date: tournament.day,
      date_range: null,
      city: 'Season City',
      state: null,
      country: 'Testland',
      course_name: 'Season Links',
      purse: null,
      status: null,
      status_state: tournament.state,
      champion: null,
      courses: [{
        course: { id: 1, name: 'Season Links', city: 'Season City', state: null, country: 'Testland', par: PAR, yardage: null, established: null, architect: null, fairway_grass: null, rough_grass: null, green_grass: null },
        rounds: [...ROUNDS],
      }],
      rounds: ROUNDS.map((round) => ({ round_number: round, status: null, status_state: roundState(round) })),
      format_type: 'STROKE_PLAY',
    };
  }
}
