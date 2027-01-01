/**
 * Knockout round points (#699, the #599 knockout plan §3.2): a team's contest score is
 * the sum, over the matches it won, of that round's points plus the upset bonus. The family's rules,
 * all here:
 *
 * - Only the rounds the contest covers count (#2014): the rounds whose slot its template lists. A
 *   win in a covered round scores by that round's place among the covered rounds
 *   (`coveredRoundPoints`, #2018), so a contest covering the round of 64 on scores a round of 64
 *   win as its first round though the play-in is the event's round 1, and a play-in win scores
 *   nothing. A loss in any round still puts the team out.
 * - A win by the worse seed (the higher number) adds the seed difference times the contest's
 *   upset bonus per seed, 0 when it has none. No bonus for equal seeds or when the better seed wins.
 * - An unseeded team counts as the field's worst seed: the highest seed number on the field, which
 *   is locked from release (design Q3.1).
 * - A bye counts as a win (#2170): a team placed straight into a later covered round scores the
 *   value of each covered round it skipped, as if it had won a match there, and the bye counts among its wins. The
 *   credit lands when the skipped round is decided (every one of its games has its result or was
 *   cancelled), the same moment that round's winners are scored. A bye earns no upset bonus,
 *   since nobody was beaten. `byeEntries` is the one reading of who had a bye, shared with
 *   bracket pick'em.
 * - A team withdrawn after the draw (#704) and replaced in its place has no match: it scores
 *   nothing and is out, a first-round loss.
 * - Where the contest's scoring sets it (`nonKnockoutWinPoints`, #2971), a win in a covered slot
 *   that plays no knockout round (a week of a season, a group matchday) scores that value; the
 *   knockout rounds score as ever. A draw or a loss there
 *   scores nothing and puts nobody out. Without it such a slot scores nothing, as before.
 * - Until a covered match has a result, no team is scored: nobody has won or lost yet.
 */
import {
  matchParticipantIds,
  decidedResult,
  nonKnockoutWinPoints,
  SportEventParticipantStatus,
  type SportEventStatus,
  coveredRoundNumbers,
  coveredRoundPoints,
  coversMatchRound,
  compareMatchPlaces,
  MatchSideOutcome,
  MatchStatus,
  KnockoutStanding,
  ParticipantStandingStatus,
  opposingSideOf,
  playsBeforeKnockoutRounds,
  playsKnockoutRounds,
  type ContestRoundCoverage,
  type KnockoutRoundPointsSettings,
  type SportEventRoundMatchStructure,
  type SportEventParticipant,
  openingRoundNumber,
  isEventReleased,
} from '@poolmaster/shared/domain';
import type { ScoringFieldRow } from '@poolmaster/shared/db';
import { isMatchRoundDecided } from './finished-rounds';

/**
 * The field rows withdrawn after the draw and replaced (#704): inactive as WITHDRAWN, and named
 * by no match of `bracket`. A row inactivated while still in its place is not one of them.
 */
export function withdrawnRowIds(
  field: ReadonlyArray<Pick<SportEventParticipant, 'id' | 'status'>>,
  bracket: ReadonlyArray<Pick<SportEventRoundMatchStructure, 'id' | 'sides'>>,
): Set<string> {
  const named = new Set(bracket.flatMap(matchParticipantIds));
  return new Set(field
    .filter((row) => row.status === SportEventParticipantStatus.WITHDRAWN && !named.has(row.id))
    .map((row) => row.id));
}

/** A team placed straight into a later round of a bracket (a bye). */
export interface ByeEntry {
  /** The round of the team's first match. */
  entersAtRound: number;
  /** The bracket's rounds before it, which the team skipped, lowest first. */
  skippedRounds: number[];
}

/**
 * Every team on a bye, by field row id: a team whose first match in `bracket` comes after the
 * bracket's first round. The one reading of a bye, for team scoring here and for bracket pick'em,
 * where a bye team holds its side of its first game. It relies on `bracket` holding every game a
 * team was drawn into, cancelled ones included where the caller keeps them: a team whose first game
 * were missing from it would read as a bye.
 */
export function byeEntries(
  bracket: ReadonlyArray<Pick<SportEventRoundMatchStructure, 'id' | 'roundNumber' | 'sides'>>,
): Map<string, ByeEntry> {
  const rounds = [...new Set(bracket.map((match) => match.roundNumber))].sort((left, right) => left - right);
  const firstMatchRound = new Map<string, number>();
  for (const match of bracket) {
    for (const team of matchParticipantIds(match)) {
      const seen = firstMatchRound.get(team);
      if (seen === undefined || match.roundNumber < seen) {
        firstMatchRound.set(team, match.roundNumber);
      }
    }
  }
  return new Map([...firstMatchRound].flatMap(([team, entersAtRound]) => {
    const skippedRounds = rounds.filter((roundNumber) => roundNumber < entersAtRound);
    return skippedRounds.length > 0 ? [[team, { entersAtRound, skippedRounds }] as const] : [];
  }));
}

/**
 * The field rows left out of a drawn knockout, the one reading of it, for scoring and the board
 * alike (#2241, #2971): once the knockout's first round has every side drawn, a team holding none
 * of the event's Season seats is out (`holdsSeat`, the seats' own answer from their one read). A
 * knockout event that keeps every group-stage team in its field puts out the teams that did not
 * go through this way. An event with no seats puts nobody out here: nothing says a team its
 * bracket does not name yet is out, and such a team goes out by losing a Game.
 */
function leftOutOfKnockout(
  field: readonly ScoringFieldRow[],
  knockout: ReadonlyArray<Pick<SportEventRoundMatchStructure, 'roundNumber' | 'sides'>>,
): Set<string> {
  if (!openingRoundIsDrawn(knockout)) return new Set();
  return new Set(field.filter((row) => row.holdsSeat === false).map((row) => row.entry.id));
}

/** Whether the knockout has an opening round with every side drawn: from then on its seats say who is in it. */
function openingRoundIsDrawn(knockout: ReadonlyArray<Pick<SportEventRoundMatchStructure, 'roundNumber' | 'sides'>>): boolean {
  if (knockout.length === 0) return false;
  const firstRound = openingRoundNumber(knockout);
  return knockout.filter((match) => match.roundNumber === firstRound).every((match) => match.sides.every((side) => side.sportEventParticipantId !== null));
}

/**
 * Where a team with no row in the event's field stands in the event (#2971): out or still in, by the same
 * reading as `leftOutOfKnockout`, for a whole-Season contest's team the event's field does not hold. No
 * row means out only once the field is known to be whole: on an event with Season seats, once its
 * opening round has every side drawn; on an event with none, once it is released. Before that
 * nothing says the team is out, and it is still in. `seated` is whether the event has Season
 * seats (its field rows' `holdsSeat` is then set). `matches` are the event's head-to-head matches.
 */
export function knockoutStandingWithNoFieldRow(
  seated: boolean,
  matches: ReadonlyArray<Pick<SportEventRoundMatchStructure, 'roundNumber' | 'sides' | 'slot'>>,
  event: { status: SportEventStatus },
): KnockoutStanding {
  const isFieldWhole = seated
    ? openingRoundIsDrawn(matches.filter((match) => playsKnockoutRounds(match.slot.slotKind)))
    : isEventReleased(event);
  return isFieldWhole ? KnockoutStanding.OUT : KnockoutStanding.IN;
}

/** How a completed match went for one team: a group matchday can end level. */
export type KnockoutTeamGameOutcome = typeof MatchSideOutcome.WON | typeof MatchSideOutcome.LOST | typeof MatchSideOutcome.TIED;

/** One completed match of a team's, from its own side (#3140): who it played and how it went, never the score (#4052). */
export interface KnockoutTeamGame {
  roundNumber: number;
  /** The field row it played; null where the other side was never filled (a walkover). */
  opponentId: string | null;
  /** Read from `decidedResult`, the one reading of a knockout result: a match it has no winner for ended level. */
  outcome: KnockoutTeamGameOutcome;
}

/** A team's next match while it is still in (#3140): still to be played, or under way. */
export interface KnockoutTeamNextGame {
  roundNumber: number;
  /** Null until the other side is decided. */
  opponentId: string | null;
  scheduledDate: Date | null;
  inProgress: boolean;
}

/** How a team's knockout score came about: what a leaderboard pick shows beside its points. */
export interface KnockoutTeamRecord {
  /**
   * Matches won in covered rounds, with each bye whose skipped round is decided counted as a win,
   * and the wins before the knockout rounds where the contest scores them (`nonKnockoutWinPoints`).
   */
  wins: number;
  /** The part of the score that is upset bonus; 0 with the bonus off. */
  upsetBonusPoints: number;
  /** Where the team stands in the event: still in, out, its champion, or withdrawn. */
  standing: KnockoutStanding;
  /** The round of the knockout match the team lost; null while it is in, or out without losing one (withdrawn, left out). */
  outInRoundNumber: number | null;
  /** Every match the team has a result in, group matchdays included, in round then match order. */
  games: KnockoutTeamGame[];
  /** While the team is in, its earliest match still to be played or under way; null otherwise. */
  nextGame: KnockoutTeamNextGame | null;
}

/**
 * Where a team in its event's field stands, the one place it is decided (#4287); one with no row there is
 * `knockoutStandingWithNoFieldRow`'s. A row no longer active in the
 * field is withdrawn, even with games won; the event's winner is the champion; any other team is in or
 * out as its games and seat say (`isStillIn`). The winner is the team whose standing is complete in
 * first place: a week of games that forms no bracket completes its teams too, but places none.
 */
function knockoutStandingOf({ entry, standing }: Pick<ScoringFieldRow, 'entry' | 'standing'>, isStillIn: boolean): KnockoutStanding {
  if (entry.status !== SportEventParticipantStatus.ACTIVE) return KnockoutStanding.WITHDRAWN;
  if (standing?.status === ParticipantStandingStatus.COMPLETE && standing.position === 1) return KnockoutStanding.CHAMPION;
  return isStillIn ? KnockoutStanding.IN : KnockoutStanding.OUT;
}

/**
 * How a completed match went for `teamId`: won or lost by `decidedResult`, level when it names no
 * winner. Only a game that can end level (`canEndTied`, a group matchday) is completed without a
 * winner: the result writer refuses a level score anywhere else, so a knockout match never reads TIED.
 */
function knockoutOutcomeOf(match: SportEventRoundMatchStructure, teamId: string): KnockoutTeamGameOutcome {
  const result = decidedResult(match);
  if (result === null) return MatchSideOutcome.TIED;
  return result.winner === teamId ? MatchSideOutcome.WON : MatchSideOutcome.LOST;
}

/**
 * A team's matches, from its own side, in round then match order (#3140): each completed one, and
 * the first still to be played or under way as its next. A cancelled match is neither.
 */
function teamGamesOf(
  matches: readonly SportEventRoundMatchStructure[],
  teamId: string,
): { games: KnockoutTeamGame[]; next: KnockoutTeamNextGame | null } {
  const games: KnockoutTeamGame[] = [];
  let next: KnockoutTeamNextGame | null = null;
  for (const match of [...matches].sort(compareMatchPlaces)) {
    for (const own of match.sides.filter((side) => side.sportEventParticipantId === teamId)) {
      const opposing = opposingSideOf(match, own.sideNumber);
      if (match.status === MatchStatus.COMPLETED) {
        games.push({
          roundNumber: match.roundNumber,
          opponentId: opposing.sportEventParticipantId,
          outcome: knockoutOutcomeOf(match, teamId),
        });
      } else if (next === null && match.status !== MatchStatus.CANCELLED) {
        next = { roundNumber: match.roundNumber, opponentId: opposing.sportEventParticipantId, scheduledDate: match.scheduledDate, inProgress: match.status === MatchStatus.IN_PROGRESS };
      }
    }
  }
  return { games, next };
}

export interface KnockoutTeamScore {
  score: number | null;
  record: KnockoutTeamRecord;
}

/** A decided match's winning and losing field rows. */
interface DecidedMatch {
  match: SportEventRoundMatchStructure;
  winner: string | null;
  loser: string | null;
}

/** What one win is worth as upset bonus: the seed difference times the bonus per seed when the worse seed wins. */
export function upsetBonusFor(upsetBonusPerSeed: number, winnerSeed: number | null, loserSeed: number | null): number {
  if (winnerSeed === null || loserSeed === null || winnerSeed <= loserSeed) {
    return 0;
  }
  return (winnerSeed - loserSeed) * upsetBonusPerSeed;
}

/**
 * Each field row's seed as the upset bonus reads it, by field row id: an unseeded team counts as
 * the field's worst seed, and with no seeds at all every team is null.
 */
export function knockoutSeeds(field: ReadonlyArray<{ id: string; seedNumber?: number }>): Map<string, number | null> {
  const seeds = field.flatMap((row) => (row.seedNumber === undefined ? [] : [row.seedNumber]));
  const worstSeed = seeds.length > 0 ? Math.max(...seeds) : null;
  return new Map(field.map((row) => [row.id, row.seedNumber ?? worstSeed]));
}

/** Each team's matches, by field row id. */
function matchesByTeam(matches: readonly SportEventRoundMatchStructure[]): ReadonlyMap<string, SportEventRoundMatchStructure[]> {
  const byTeam = new Map<string, SportEventRoundMatchStructure[]>();
  for (const match of matches) {
    for (const team of new Set(matchParticipantIds(match))) byTeam.set(team, [...(byTeam.get(team) ?? []), match]);
  }
  return byTeam;
}

/**
 * Every field row's knockout score and record under one contest's settings and coverage, in field
 * order. `matches` are the event's head-to-head matches, every one of them: who won is on the
 * match's own sides, so no score is read (#4052); a round with a match still to be drawn is not a decided or a drawn round.
 */
export function scoreKnockoutField(
  field: readonly ScoringFieldRow[],
  matches: readonly SportEventRoundMatchStructure[],
  settings: KnockoutRoundPointsSettings,
  coverage: ContestRoundCoverage,
): KnockoutTeamScore[] {
  return scoreKnockoutTeams(field, knockoutSeeds(field.map((row) => row.entry)), matches, settings, coverage);
}

/**
 * `scoreKnockoutField` for some of the field's teams alone (#4096): one entry's picks. `seedById` is
 * the whole field's (`knockoutSeeds`), since an upset is told by the other team's seed.
 *
 * A team's `score` needs the whole field here: before any covered result it is null, and `field`
 * holds only the teams asked for, so a caller with some of the field reads only the `record`.
 */
export function scoreKnockoutTeams(
  field: readonly ScoringFieldRow[],
  seedById: ReadonlyMap<string, number | null>,
  matches: readonly SportEventRoundMatchStructure[],
  settings: KnockoutRoundPointsSettings,
  coverage: ContestRoundCoverage,
): KnockoutTeamScore[] {
  // Only knockout rounds score or put a team out (#2241): a group matchday or the third-place
  // play-off is no round of the bracket.
  const bracket = matches.filter((match) => playsKnockoutRounds(match.slot.slotKind));
  const teamMatches = matchesByTeam(matches);
  const matchesOf = (row: ScoringFieldRow) => teamMatches.get(row.entry.id) ?? [];
  const decided = new Map<string, DecidedMatch>();
  for (const match of bracket) {
    const result = decidedResult(match);
    if (result !== null) decided.set(match.id, { match, ...result });
  }
  const withdrawn = withdrawnRowIds(field.map((row) => row.entry), bracket);
  const leftOut = leftOutOfKnockout(field, bracket);
  // The contest's own bracket is its covered rounds: a bye is a skipped covered round, and only a
  // covered round's result is scored.
  const covered = bracket.filter((match) => coversMatchRound(coverage, match));
  const coveredRounds = coveredRoundNumbers(coverage, bracket);
  const byes = byeEntries(covered);
  // A win before the knockout rounds scores only where the contest says what (#2971): a covered
  // week of a season or group matchday. A draw there is a result too, so the field is scored.
  const winPointsBefore = nonKnockoutWinPoints(settings);
  const playedBefore = (row: ScoringFieldRow) => (winPointsBefore === null ? [] : matchesOf(row).filter((match) => (
    playsBeforeKnockoutRounds(match.slot.slotKind) && coversMatchRound(coverage, match) && match.status === MatchStatus.COMPLETED
  )));
  const anyCoveredResult = [...decided.values()].some((result) => coversMatchRound(coverage, result.match))
    || field.some((row) => playedBefore(row).length > 0);

  return field.map((row) => {
    const results = matchesOf(row).flatMap((match) => {
      const result = decided.get(match.id);
      return result ? [result] : [];
    });
    const won = results.filter((result) => result.winner === row.entry.id);
    const wonCovered = won.filter((result) => coversMatchRound(coverage, result.match));
    const upsetBonusPoints = wonCovered.reduce((total, result) => total + upsetBonusFor(
      settings.upsetBonusPerSeed,
      seedById.get(row.entry.id) ?? null,
      seedById.get(result.loser ?? '') ?? null,
    ), 0);
    const byeRounds = (byes.get(row.entry.id)?.skippedRounds ?? []).filter((roundNumber) => isMatchRoundDecided(covered, roundNumber));
    const roundPoints = [...byeRounds, ...wonCovered.map((result) => result.match.roundNumber)]
      .map((roundNumber) => coveredRoundPoints(settings, coveredRounds, roundNumber));
    const wonBefore = playedBefore(row).filter((match) => decidedResult(match)?.winner === row.entry.id).length;
    const isStillIn = !withdrawn.has(row.entry.id) && !leftOut.has(row.entry.id) && results.length === won.length;
    const { games, next } = teamGamesOf(matchesOf(row), row.entry.id);
    const record: KnockoutTeamRecord = {
      wins: wonCovered.length + byeRounds.length + wonBefore,
      upsetBonusPoints,
      standing: knockoutStandingOf(row, isStillIn),
      outInRoundNumber: results.find((result) => result.loser === row.entry.id)?.match.roundNumber ?? null,
      games,
      nextGame: isStillIn ? next : null,
    };
    if (!anyCoveredResult) {
      return { score: null, record };
    }
    return { score: roundPoints.reduce((total, points) => total + points, 0) + upsetBonusPoints + wonBefore * (winPointsBefore ?? 0), record };
  });
}
