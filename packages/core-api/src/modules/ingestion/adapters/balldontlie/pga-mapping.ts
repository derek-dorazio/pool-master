/**
 * Pure mappings from BALLDONTLIE's golf endpoints (`/pga/v2/...`) to the provider port's shapes. No
 * I/O: the adapter fetches, these reshape. Anything the documented data cannot answer is a
 * `BalldontlieContractError`, never a guess. Nothing here places a tournament on a slot or names a
 * tour: a tournament's code is the vendor's id, and its slot comes from the league's NAME_PATTERN
 * mappings (#2011, `placeSlotsByName`).
 */

import { assertNever, CompetitionFormat, GameSideStatus, ProviderCode, ProviderEventIdKind, vendorPlace, type Sport, JobErrorType, SportEventParticipantStatus, soleItem, StartPrecision, type ProviderTimedStart } from '@poolmaster/shared/domain';
import type { GolfRoundUpdate } from '@poolmaster/shared/dto';
import type { ProviderParticipant, SportEvent } from '../../core/provider-interface';
import { BalldontlieContractError } from './balldontlie-client';
import {
  PgaCompetitorType,
  PgaFormatType,
  PgaStatusState,
  type PgaPlayer,
  type PgaPlayerSummary,
  type PgaResultRound,
  type PgaTeeGroup,
  type PgaTournament,
  type PgaTournamentCompetitor,
  type PgaTournamentResult,
} from './pga-contract';


/** Whether the feed calls the tournament final: every round is in, and its slot completes (#2013). */
export function isTournamentFinal(tournament: PgaTournament): boolean {
  return tournament.status_state === PgaStatusState.FINAL;
}

/** Whether the feed called the tournament off, cancelled or abandoned: its unfinished rounds are cancelled (18.A). */
export function isTournamentCancelled(tournament: PgaTournament): boolean {
  return tournament.status_state === PgaStatusState.CANCELED || tournament.status_state === PgaStatusState.ABANDONED;
}

export function isClassifiedTournament(tournament: PgaTournament): boolean {
  return tournament.status_state !== PgaStatusState.UNKNOWN;
}

/** A vendor date (`YYYY-MM-DD`) as midnight UTC, the way every other provider date is stored. */
function toUtcDate(date: string): Date {
  return new Date(`${date}T00:00:00.000Z`);
}

/**
 * A tournament as a provider event, of the sport its Provider league row names (#2442): no mapping
 * names a sport. One whose `status_state` is `unknown`, which the vendor says "cannot be safely
 * classified", is refused, as a browse leaves it out.
 */
export function toSportEvent(tournament: PgaTournament, sport: Sport, path: string): SportEvent {
  if (tournament.status_state === PgaStatusState.UNKNOWN) {
    throw new BalldontlieContractError(
      `${path} ${String(tournament.id)}`,
      ['status_state is "unknown", which the vendor documents as not safely classifiable'],
    );
  }
  const location = [tournament.city, tournament.state, tournament.country].filter(Boolean).join(', ');
  return {
    externalId: String(tournament.id),
    idKind: ProviderEventIdKind.EVENT,
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: tournament.name,
    venue: tournament.course_name ?? undefined,
    location: location || undefined,
    startDate: toUtcDate(tournament.start_date),
    // The vendor states a tournament's last day, never its time: a day only (#3570).
    ...(tournament.end_date && { end: { at: toUtcDate(tournament.end_date), precision: StartPrecision.DATE } }),
    rounds: tournament.rounds.length > 0 ? tournament.rounds.length : undefined,
    format: competitionFormatOf(tournament.format_type),
    // A tournament's place is the vendor's id for it.
    providerSlots: [{ place: vendorPlace(String(tournament.id)), startsAt: toUtcDate(tournament.start_date), startsAtPrecision: StartPrecision.DATE, endsAt: toUtcDate(tournament.end_date ?? tournament.start_date), endsAtPrecision: StartPrecision.DATE }],
  };
}

/**
 * The vendor's `format_type` as a competition format (#2430). A tournament the vendor gives no
 * format, or one it calls special, is OTHER: never scored until it is placed. A code the vendor
 * adds is refused by the contract's enum before it gets here.
 */
function competitionFormatOf(formatType: PgaFormatType | null): CompetitionFormat {
  switch (formatType) {
    case PgaFormatType.STROKE_PLAY:
      return CompetitionFormat.INDIVIDUAL_SCORE;
    case PgaFormatType.MATCH_PLAY:
      return CompetitionFormat.INDIVIDUAL_MATCH;
    case PgaFormatType.TEAM_STROKE:
      return CompetitionFormat.TEAM_SCORE;
    case PgaFormatType.TEAM_CUP:
      return CompetitionFormat.TEAM_MATCH;
    case PgaFormatType.UNKNOWN_SPECIAL_FORMAT:
    case null:
      return CompetitionFormat.OTHER;
    default:
      return assertNever(formatType);
  }
}

/** PoolMaster's golf scoring is individual stroke play; any other format is refused, not approximated. */
export function requireStrokePlay(tournament: PgaTournament): void {
  if (tournament.format_type !== PgaFormatType.STROKE_PLAY) {
    throw new UnsupportedPgaFormatError(tournament.id, tournament.format_type);
  }
}

export class UnsupportedPgaFormatError extends Error {
  /** Activity's Error column (#1861). */
  readonly jobErrorType = JobErrorType.BAD_DATA;

  constructor(readonly tournamentId: number, readonly formatType: string | null) {
    super(`BALLDONTLIE tournament ${String(tournamentId)} is ${formatType ?? 'of no stated format'}; only STROKE_PLAY tournaments can be scored.`);
    this.name = 'UnsupportedPgaFormatError';
  }
}

function requirePlayer(path: string, player: PgaPlayerSummary | null, competitorId: number): PgaPlayerSummary {
  if (!player) {
    throw new BalldontlieContractError(path, [`competitor ${String(competitorId)} is a PLAYER with no player`]);
  }
  return player;
}

/** The name fields a golfer is built from, from either player shape; only the id and name are sure. */
type GolferNames = Pick<PgaPlayerSummary, 'id' | 'display_name'>
  & Partial<Pick<PgaPlayerSummary, 'first_name' | 'last_name' | 'country_code'>>;

function toGolfer(
  player: GolferNames,
  sport: Sport,
  details: { status?: SportEventParticipantStatus; ranking: number | undefined },
): ProviderParticipant {
  return {
    externalId: String(player.id),
    providerCode: ProviderCode.BALLDONTLIE,
    sport,
    name: player.display_name,
    firstName: player.first_name ?? undefined,
    lastName: player.last_name ?? undefined,
    nationality: player.country_code ?? undefined,
    ...details,
  };
}

/**
 * The field: one participant per PLAYER competitor, keyed by the vendor's player id (stable
 * across tournaments, so one participant mapping serves every event). `owgrByPlayerId` carries
 * each player's world ranking, which the field's tiers are built from.
 */
export function toFieldParticipants(
  competitors: readonly PgaTournamentCompetitor[],
  owgrByPlayerId: ReadonlyMap<number, number | null>,
  sport: Sport,
  path: string,
): ProviderParticipant[] {
  return competitors
    .filter((competitor) => competitor.type === PgaCompetitorType.PLAYER)
    .map((competitor) => {
      const player = requirePlayer(path, competitor.player, competitor.id);
      // The competitor list states no status, so the row keeps the one it has (#2356).
      return toGolfer(player, sport, {
        ranking: owgrByPlayerId.get(player.id) ?? undefined,
      });
    });
}

/** The PLAYER competitors' player ids, for the ranking lookup. */
export function fieldPlayerIds(competitors: readonly PgaTournamentCompetitor[], path: string): number[] {
  return competitors
    .filter((competitor) => competitor.type === PgaCompetitorType.PLAYER)
    .map((competitor) => requirePlayer(path, competitor.player, competitor.id).id);
}

/**
 * A golfer from the tour's player list. The list is read with `active=true`, so a player whose
 * `active` flag is missing is active by that request.
 */
export function toTourParticipant(player: PgaPlayer, sport: Sport): ProviderParticipant {
  return toGolfer(player, sport, { status: player.active ?? true ? SportEventParticipantStatus.ACTIVE : SportEventParticipantStatus.WITHDRAWN, ranking: player.owgr ?? undefined });
}

/** How a golfer's last played round ended: its side status, and whether it ended their event at the cut. */
type OutRound = Pick<GolfRoundUpdate, 'status' | 'missedCut'>;

/**
 * Positions that mean a golfer is out, and how their last played round ended. A cut golfer
 * finished that round: the cut is their standing's, so the round says so beside its status.
 */
const OUT_ROUND_BY_POSITION: ReadonlyMap<string, OutRound> = new Map<string, OutRound>([
  ['CUT', { status: GameSideStatus.FINISHED, missedCut: true }],
  ['WD', { status: GameSideStatus.DID_NOT_FINISH }],
  ['DQ', { status: GameSideStatus.DISQUALIFIED }],
]);

/** A place on the leaderboard, tied or not: `1`, `T4`. */
const PLACE_PATTERN = /^(T?)(\d{1,3})$/;

/** The place a position states (`1`, `T4`), or undefined for none (no position yet, CUT, WD, DQ). */
function readPlace(position: string | null): GolfRoundUpdate['place'] {
  const place = position === null ? null : PLACE_PATTERN.exec(position);
  if (!place || Number(place[2]) < 1) {
    return undefined;
  }
  return { position: Number(place[2]), tied: place[1] === 'T' };
}

/**
 * Why a golfer is out, or undefined while they are still in it (a place, or no position yet).
 * Any other position is refused rather than read as still playing.
 */
function readOutRound(path: string, position: string | null): OutRound | undefined {
  if (position === null || PLACE_PATTERN.test(position)) {
    return undefined;
  }
  const outRound = OUT_ROUND_BY_POSITION.get(position);
  if (!outRound) {
    throw new BalldontlieContractError(path, [`position "${position}" is neither a place nor one of ${[...OUT_ROUND_BY_POSITION.keys()].join(', ')}`]);
  }
  return outRound;
}

/** `thru` while a round is played: the holes completed, with a `*` when the golfer started on the back nine. */
const HOLES_THRU_PATTERN = /^(\d{1,2})\*?$/;
const FINISHED_THRU = 'F';

/** A round finished, or still being played (no side status yet) with the holes completed so far. */
type RoundProgress =
  | { status: typeof GameSideStatus.FINISHED }
  | { status: null; thru?: number };

function readThru(path: string, thru: string | null): RoundProgress {
  if (thru === null) {
    return { status: null };
  }
  if (thru === FINISHED_THRU) {
    return { status: GameSideStatus.FINISHED };
  }
  const holes = HOLES_THRU_PATTERN.exec(thru);
  if (!holes) {
    throw new BalldontlieContractError(path, [`thru "${thru}" is neither "F" nor a hole count`]);
  }
  // How many holes a round has is its slot's (#2047): the score service skips a thru past them.
  return { status: null, thru: Number(holes[1]) };
}

/** The par of the course a round is played on, when the tournament names exactly one with a par. */
function courseParForRound(tournament: PgaTournament, roundNumber: number): number | null {
  const pars = tournament.courses
    .filter((entry) => entry.rounds.includes(roundNumber))
    .map((entry) => entry.course.par ?? null);
  return soleItem(pars) ?? null;
}

function roundScoreToPar(path: string, tournament: PgaTournament, round: PgaResultRound): number {
  if (round.par_relative_score !== null) {
    return round.par_relative_score;
  }
  const par = courseParForRound(tournament, round.round_number);
  if (round.score === null || par === null) {
    throw new BalldontlieContractError(path, [
      `round ${String(round.round_number)} has no par_relative_score and no single course par to work it out from`,
    ]);
  }
  return round.score - par;
}

function isPlayed(round: PgaResultRound): boolean {
  return round.score !== null || round.par_relative_score !== null;
}

/**
 * One golf round update per round a golfer has started. A round before the current one, or
 * any round once the tournament is final, is FINISHED; the current round reads `thru`. A
 * golfer who is out (CUT, WD, DQ) has their last played round marked with how it ended. The
 * golfer's place, where `position` states one, rides on each of their rounds (#2352).
 */
export function toGolfRoundUpdates(
  tournament: PgaTournament,
  results: readonly PgaTournamentResult[],
  resultsPath: string,
): GolfRoundUpdate[] {
  const path = `${resultsPath} ${String(tournament.id)}`;
  const tournamentFinal = isTournamentFinal(tournament);
  return results.flatMap((result) => {
    if (result.competitor.type !== PgaCompetitorType.PLAYER) {
      throw new BalldontlieContractError(path, [
        `a STROKE_PLAY result has a ${result.competitor.type} competitor (${String(result.competitor.id)})`,
      ]);
    }
    const player = requirePlayer(path, result.competitor.player, result.competitor.id);
    const played = result.rounds
      .filter(isPlayed)
      .sort((a, b) => a.round_number - b.round_number);
    const outRound = readOutRound(path, result.position);
    const place = readPlace(result.position);
    const lastPlayed = played.at(-1)?.round_number;

    return played.map((round): GolfRoundUpdate => {
      const base = {
        participantExternalId: String(player.id),
        round: round.round_number,
        strokes: round.score,
        scoreToPar: roundScoreToPar(path, tournament, round),
        ...(place === undefined ? {} : { place }),
      };
      if (outRound && round.round_number === lastPlayed) {
        return { ...base, ...outRound };
      }
      const progress = roundProgress(path, tournamentFinal, result, round.round_number);
      return { ...base, ...progress };
    });
  });
}

function roundProgress(
  path: string,
  tournamentFinal: boolean,
  result: PgaTournamentResult,
  roundNumber: number,
): RoundProgress {
  if (tournamentFinal || result.current_round === null || roundNumber < result.current_round) {
    return { status: GameSideStatus.FINISHED };
  }
  if (roundNumber === result.current_round) {
    return readThru(path, result.thru);
  }
  throw new BalldontlieContractError(path, [
    `player ${String(result.competitor.id)} has a score for round ${String(roundNumber)}, after their current round ${String(result.current_round)}`,
  ]);
}

/**
 * A tournament's timed start (#2781): its earliest round-one tee time, keyed by the tournament's
 * code; null while the vendor has none. Groups of another tournament or round are not read.
 */
export function toFirstTeeTime(tournamentId: number, groups: readonly PgaTeeGroup[]): ProviderTimedStart | null {
  const times = groups.flatMap((group) => (group.tournament_id === tournamentId && group.round_number === 1 && group.tee_time !== null ? [Date.parse(group.tee_time)] : []));
  return times.length === 0 ? null : { code: String(tournamentId), startsAt: new Date(Math.min(...times)) };
}
