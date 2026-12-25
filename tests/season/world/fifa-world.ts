/**
 * A FIFA tournament as the fake vendor serves it (test code, #3878): an edition's nations, its
 * matches each placed by the vendor's stage (`stage.order`, the place the knockout slots' provider
 * mappings name), its squads and each player's line in a finished match, in the vendor's own shape
 * (`/fifa/worldcup/v1`, checked against the vendored `fifa.yml` on every reply). A suite step
 * schedules a knockout match on a stage and finishes it; the routes read the world as it stands at
 * each request. A team's players play to its strength: each of their stat lines scales with it, and
 * with the player's share of the team's play.
 */
import { pagedRoute, type FakeRequest, type FakeRoute } from '../../support/balldontlie-fake-api';
import { shiftStarts } from './starts';

const PREFIX = '/fifa/worldcup/v1';
/** The first vendor id of the world's squad players: each nation's follow the one before. */
const PLAYER_FIRST_ID = 91_001;

export interface FifaNation {
  id: number;
  name: string;
  abbreviation: string;
  country_code: string;
  confederation: string;
}

export interface FifaSquadPlayer {
  id: number;
  name: string;
  /** The position code the squad entry states, as the World Cup's position mappings name it. */
  code: string;
  /** How big a part of their line they play: the squad's first at a position more than its second. */
  share: number;
  nation: FifaNation;
}

type MatchState = 'scheduled' | 'final';

export interface FifaMatchRow {
  id: number;
  matchNumber: number;
  season: number;
  /** The stage's place in the vendor's order of the edition's stages (round of 32 = 2 to final = 7). */
  stage: { order: number; name: string };
  at: Date;
  home: FifaNation;
  away: FifaNation;
  state: MatchState;
  homeScore: number | null;
  awayScore: number | null;
}

/**
 * Each squad position code with its player's stat line per point of their nation's strength and
 * of their share: every player has a line, so every player has a rating.
 */
const LINES: Readonly<Record<string, Readonly<Record<'goals' | 'assists' | 'shots_on_target', number>>>> = {
  F: { goals: 1, assists: 0, shots_on_target: 2 },
  M: { goals: 1, assists: 1, shots_on_target: 1 },
  D: { goals: 0, assists: 1, shots_on_target: 1 },
  G: { goals: 0, assists: 1, shots_on_target: 0 },
};

/**
 * A nation's squad: each player's position code and share, so no two of a squad rate alike, and
 * a player's line grows with both. Seven players a nation, so a final's tier set has room to put a
 * stronger and a weaker player in each tier.
 */
const SQUAD: ReadonlyArray<{ code: string; share: number }> = [
  { code: 'F', share: 3 }, { code: 'F', share: 2 }, { code: 'M', share: 3 }, { code: 'M', share: 2 }, { code: 'D', share: 2 }, { code: 'D', share: 1 }, { code: 'G', share: 1 },
];

const STATUS: Record<MatchState, { status: string; status_state: string }> = {
  scheduled: { status: 'scheduled', status_state: 'scheduled' },
  final: { status: 'completed', status_state: 'final' },
};

/** Throws on a filter this world does not apply, so a request it would answer wrongly is loud. */
function onlyFilters(request: FakeRequest, known: readonly string[]): void {
  for (const name of request.query.keys()) {
    if (!known.includes(name)) throw new Error(`The FIFA world does not apply ${name} on ${request.path}`);
  }
}

/** Whether a row of an edition passes the request's `seasons[]` filter (every edition when none is named). */
const inSeasons = (season: number, request: FakeRequest) => {
  const seasons = request.query.getAll('seasons[]').map(Number);
  return seasons.length === 0 || seasons.includes(season);
};

export class FifaWorld {
  readonly nations: FifaNation[];
  readonly players: FifaSquadPlayer[] = [];
  readonly matches: FifaMatchRow[] = [];
  private readonly strengths = new Map<number, number>();
  private nextMatchId = 960_001;

  /** `nationCount` nations of the `season` edition, each with a squad of seven. */
  constructor(readonly season: number, nationCount: number) {
    this.nations = Array.from({ length: nationCount }, (_, index) => ({
      id: 9101 + index,
      name: `Season Nation ${String(index + 1)}`,
      abbreviation: `SN${String(index + 1)}`,
      country_code: `N${String(index + 1)}`,
      confederation: 'UEFA',
    }));
    for (const [nationIndex, nation] of this.nations.entries()) {
      for (const [index, { code, share }] of SQUAD.entries()) {
        this.players.push({ id: PLAYER_FIRST_ID + nationIndex * 10 + index, name: `${nation.name} ${code}${String(index + 1)}`, code, share, nation });
      }
    }
  }

  /** The nation the API names (a Season team's name is the vendor's). */
  nationNamed(name: string): FifaNation {
    const nation = this.nations.find((each) => each.name === name);
    if (!nation) throw new Error(`The world has no nation named ${name}`);
    return nation;
  }

  /** Sets how strong a nation plays: its players' stat lines in every match it plays scale with it. */
  strength(nation: FifaNation, strength: number): void {
    this.strengths.set(nation.id, strength);
  }

  strengthOf(nation: FifaNation): number {
    return this.strengths.get(nation.id) ?? 1;
  }

  /** Adds a scheduled match of the stage, kicking off at `at`. */
  schedule(stage: { order: number; name: string }, home: FifaNation, away: FifaNation, at: Date): FifaMatchRow {
    const match: FifaMatchRow = { id: this.nextMatchId, matchNumber: this.nextMatchId - 960_000, season: this.season, stage, at, home, away, state: 'scheduled', homeScore: null, awayScore: null };
    this.nextMatchId += 1;
    this.matches.push(match);
    return match;
  }

  /** The vendor brings the matches forward, the earliest to kick off at `to`, keeping their gaps; answers the last kickoff. */
  bringForward(matches: readonly FifaMatchRow[], to: Date): Date {
    return shiftStarts(matches, to, (match) => match.at, (match, at) => { match.at = at; });
  }

  /** Plays a match to full time with the score. */
  finish(match: FifaMatchRow, homeScore: number, awayScore: number): void {
    match.state = 'final';
    match.homeScore = homeScore;
    match.awayScore = awayScore;
  }

  routes(): Record<string, FakeRoute> {
    return {
      [`${PREFIX}/teams`]: (request) => {
        onlyFilters(request, ['seasons[]']);
        return { body: { data: inSeasons(this.season, request) ? this.nations : [] } };
      },
      [`${PREFIX}/matches`]: (request) => {
        onlyFilters(request, ['seasons[]', 'per_page', 'cursor']);
        return pagedRoute(this.matches.filter((match) => inSeasons(match.season, request)).map((match) => this.vendorMatch(match)))(request);
      },
      // The edition's squads: every nation's players, each entry naming its nation by id.
      [`${PREFIX}/rosters`]: (request) => {
        onlyFilters(request, ['seasons[]', 'per_page', 'cursor']);
        const players = inSeasons(this.season, request) ? this.players : [];
        return pagedRoute(players.map((player) => ({
          id: player.id,
          season: { id: 1, year: this.season },
          team_id: player.nation.id,
          player: { id: player.id, name: player.name, position: player.code },
          position: player.code,
        })))(request);
      },
      // Each squad player's line in each asked-for match that is over, scaled by their nation's strength.
      [`${PREFIX}/player_match_stats`]: (request) => {
        onlyFilters(request, ['match_ids[]', 'per_page', 'cursor']);
        const ids = request.query.getAll('match_ids[]').map(Number);
        const rows = this.matches
          .filter((match) => ids.includes(match.id) && match.state === 'final')
          .flatMap((match) => this.players.filter((player) => player.nation === match.home || player.nation === match.away).map((player) => this.statRow(player, match)));
        return pagedRoute(rows)(request);
      },
    };
  }

  /** The squad player's stat line in any match their nation plays, as the vendor states it. */
  lineOf(player: FifaSquadPlayer): Readonly<Record<'goals' | 'assists' | 'shots_on_target', number>> {
    const strength = this.strengthOf(player.nation) * player.share;
    const line = LINES[player.code] ?? { goals: 0, assists: 0, shots_on_target: 0 };
    return { goals: line.goals * strength, assists: line.assists * strength, shots_on_target: line.shots_on_target * strength };
  }

  private statRow(player: FifaSquadPlayer, match: FifaMatchRow) {
    return {
      // Unique per (match, player): the fake vendor pages by row id.
      id: match.id * 1_000 + (player.id - PLAYER_FIRST_ID),
      match_id: match.id,
      player_id: player.id,
      team_id: player.nation.id,
      is_home: player.nation === match.home,
      minutes_played: 90,
      ...this.lineOf(player),
    };
  }

  private vendorMatch(match: FifaMatchRow) {
    const over = match.state === 'final';
    return {
      id: match.id,
      match_number: match.matchNumber,
      datetime: match.at.toISOString(),
      ...STATUS[match.state],
      season: { id: 1, year: match.season },
      stage: { id: match.stage.order, name: match.stage.name, order: match.stage.order },
      group: null,
      home_team: match.home,
      away_team: match.away,
      home_team_source: null,
      away_team_source: null,
      home_score: over ? match.homeScore : null,
      away_score: over ? match.awayScore : null,
      home_score_penalties: null,
      away_score_penalties: null,
      has_extra_time: false,
      has_penalty_shootout: false,
      round_number: null,
      round_name: null,
    };
  }
}
