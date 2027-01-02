/**
 * Reading a match's sides and its Games' side results (#2046): the one place each fact about a
 * side is worked out, which every reader (pick'em, brackets, squares, the API's mappers) calls.
 *
 * Each helper takes the depth of match it reads (#3964): one that reads sides, status or slot
 * takes the shape; one that reads where a side plays takes the schedule; one that reads a score
 * takes the results, so a caller holding a shape or a schedule cannot ask for a score.
 */
import { HomeAway, MatchSideOutcome, MatchStatus, PeriodKind, PeriodKindOrder, SeriesFormat } from '@poolmaster/contract';
import { isMatchDecided } from './match-status';
import type { SportEventRoundMatchResults, SportEventRoundMatchGame, SportEventRoundMatchGameSideResult, SportEventRoundMatchSchedule, SportEventRoundMatchScheduledGame, SportEventRoundMatchSide, SportEventRoundMatchStructure } from './sport-catalog-types';

/** What reading a match's sides needs of it. */
export type MatchWithSides = Pick<SportEventRoundMatchStructure, 'id' | 'sides'>;

/** A match's side by its number; a match has both its sides from the moment it is created. */
export function sideOf(match: MatchWithSides, sideNumber: number): SportEventRoundMatchSide {
  const side = match.sides.find((each) => each.sideNumber === sideNumber);
  if (side === undefined) throw new Error(`Match ${match.id} has no side ${String(sideNumber)}`);
  return side;
}

/** The side a match's other side plays against. */
export function opposingSideOf(match: MatchWithSides, sideNumber: number): SportEventRoundMatchSide {
  const side = match.sides.find((each) => each.sideNumber !== sideNumber);
  if (side === undefined) throw new Error(`Match ${match.id} has no side opposing side ${String(sideNumber)}`);
  return side;
}

/** The team on a side, or null while the side is undecided. */
export function sideParticipantId(match: MatchWithSides, sideNumber: number): string | null {
  return sideOf(match, sideNumber).sportEventParticipantId;
}

/** The side a team plays in a match, or null when it plays neither. */
export function sideOfParticipant(match: MatchWithSides, sportEventParticipantId: string): SportEventRoundMatchSide | null {
  return match.sides.find((side) => side.sportEventParticipantId === sportEventParticipantId) ?? null;
}

/** Both sides' teams, side 1 first, leaving out an undecided side. */
export function matchParticipantIds(match: MatchWithSides): string[] {
  return match.sides.flatMap((side) => (side.sportEventParticipantId === null ? [] : [side.sportEventParticipantId]));
}

/** The side that won the match, or null while it is undecided or when it ended level. */
export function winningSide(match: MatchWithSides): SportEventRoundMatchSide | null {
  return match.sides.find((side) => side.outcome === MatchSideOutcome.WON) ?? null;
}

/**
 * A completed match's winning and losing teams (field row ids), or null while it is undecided or
 * when it ended level. The one reading of a knockout result: knockout scoring reads who won, and a
 * later slot's tier set who is out (`knockedOutBefore`).
 */
export function decidedResult(match: MatchWithSides & Pick<SportEventRoundMatchStructure, 'status'>): { winner: string | null; loser: string | null } | null {
  const winner = winningSide(match);
  if (match.status !== MatchStatus.COMPLETED || winner === null) return null;
  return { winner: winner.sportEventParticipantId, loser: opposingSideOf(match, winner.sideNumber).sportEventParticipantId };
}

/**
 * The teams (field row ids) knocked out before a slot (#2044): each that lost a decided match
 * (`decidedResult`) played in one of `earlierSeasonSlotIds`, the event's slots before it in play
 * order. A team on a bye lost nothing, so it is still in.
 */
export function knockedOutBefore(
  matches: ReadonlyArray<MatchWithSides & Pick<SportEventRoundMatchStructure, 'status' | 'slot'>>,
  earlierSeasonSlotIds: ReadonlySet<string>,
): Set<string> {
  return new Set(matches.flatMap((match) => {
    const loser = earlierSeasonSlotIds.has(match.slot.seasonSlotId) ? decidedResult(match)?.loser ?? null : null;
    return loser === null ? [] : [loser];
  }));
}

/** The team that won the match, or null while none has. */
export function winnerParticipantId(match: MatchWithSides): string | null {
  return winningSide(match)?.sportEventParticipantId ?? null;
}

/** The spread on side 1 (the only side that holds one), or null. */
export function matchSpread(match: MatchWithSides): number | null {
  return match.sides.find((side) => side.spread !== null)?.spread ?? null;
}

/**
 * The spread one side plays the match at (#4613): the stored one for the side that holds it, its
 * opposite for the other, 0 for both on an even line; null while the match has none. Every screen
 * and email that shows a side's line reads this, and none turns the stored number round itself.
 */
export function sideSpread(match: MatchWithSides, sideNumber: number): number | null {
  const holder = match.sides.find((side) => side.spread !== null);
  if (holder === undefined || holder.spread === null) return null;
  return holder.sideNumber === sideNumber ? holder.spread : 0 - holder.spread;
}

/** A Game's result for one side, or null while none is written. */
function sideResultOf(game: Pick<SportEventRoundMatchGame, 'sideResults'>, sideNumber: number): SportEventRoundMatchGameSideResult | null {
  return game.sideResults.find((result) => result.sideNumber === sideNumber) ?? null;
}

/** One side's score in a Game, or null while it has none. */
export function gameScoreOf(game: Pick<SportEventRoundMatchGame, 'sideResults'>, sideNumber: number): number | null {
  return sideResultOf(game, sideNumber)?.score ?? null;
}

/** One side's kicks scored in a Game's shoot-out, or null when there was none. */
export function shootoutScoreOf(game: Pick<SportEventRoundMatchGame, 'sideResults'>, sideNumber: number): number | null {
  return sideResultOf(game, sideNumber)?.periodScores.find((period) => period.kind === PeriodKind.SHOOTOUT)?.score ?? null;
}

/** Where a side plays a Game; NONE while the Game has neither side written. */
export function homeAwayOf(game: Pick<SportEventRoundMatchScheduledGame, 'sides'>, sideNumber: number): HomeAway {
  return game.sides.find((side) => side.sideNumber === sideNumber)?.homeAway ?? HomeAway.NONE;
}

/**
 * Where a side is billed for its match: where it played Game 1, which a single game and a
 * series' opener share. NONE while the match has no Game 1 or its sides are not written, as at a neutral site.
 */
export function matchHomeAwayOf(match: Pick<SportEventRoundMatchSchedule, 'games'>, sideNumber: number): HomeAway {
  const gameOne = match.games.find((game) => game.gameNumber === 1);
  return gameOne === undefined ? HomeAway.NONE : homeAwayOf(gameOne, sideNumber);
}

/** The side its scores name the winner: the higher score, or a level score's higher shoot-out; null when level and undecided, or a score is missing. */
export function winnerOfSides(sides: readonly { sideNumber: number; score: number | null; shootoutScore: number | null }[]): number | null {
  const [first, second] = sides;
  if (first === undefined || second === undefined || first.score === null || second.score === null) return null;
  if (first.score !== second.score) return first.score > second.score ? first.sideNumber : second.sideNumber;
  if (first.shootoutScore === null || second.shootoutScore === null || first.shootoutScore === second.shootoutScore) return null;
  return first.shootoutScore > second.shootoutScore ? first.sideNumber : second.sideNumber;
}

/**
 * The side number that won a COMPLETED Game: the higher score, or on a level score the higher
 * shoot-out. Null for a Game not completed, and for one that ended level.
 */
function gameWinnerSideNumber(game: Pick<SportEventRoundMatchGame, 'status' | 'sideResults'>): number | null {
  if (game.status !== MatchStatus.COMPLETED) return null;
  return winnerOfSides(game.sideResults.map(({ sideNumber, score }) => ({ sideNumber, score, shootoutScore: shootoutScoreOf(game, sideNumber) })));
}

/** A match's Game by its number, as deep as the match was read (its schedule or its result), or null while it has none. */
export function gameNumbered<Game extends Pick<SportEventRoundMatchScheduledGame, 'gameNumber'>>(match: { games: readonly Game[] }, gameNumber: number): Game | null {
  return match.games.find((game) => game.gameNumber === gameNumber) ?? null;
}

/**
 * A side's score in the match: its Game 1 score in a single-game match, and in a match of more
 * Games its series score (`seriesScoresOf`): the Games it won in a best-of series, its goals over
 * the legs of a tie. Null while a single game has no score, or a series has no Game decided.
 */
export function matchScoreOf(match: Pick<SportEventRoundMatchResults, 'slot' | 'games'> & Pick<SeriesMatch, 'sides'>, sideNumber: number): number | null {
  if (match.slot.seriesGames === 1) {
    const gameOne = gameNumbered(match, 1);
    return gameOne === null ? null : gameScoreOf(gameOne, sideNumber);
  }
  const games = match.games.map(seriesGameStateOf);
  if (!games.some((game) => countsToSeries(match, game))) return null;
  return seriesScoresOf(match, games).get(sideNumber) ?? null;
}

/**
 * The team a match's scores put ahead as they stand: who would win it if it ended now, by the rule
 * that decides a finished one (`winnerOfSides`). Null while it is level or a side has no score.
 * Don't use for: a finished match, whose winner is saved (`winnerParticipantId`).
 */
export function leadingParticipantId(match: Pick<SportEventRoundMatchResults, 'slot' | 'sides' | 'games'>): string | null {
  const onlyGame = match.slot.seriesGames === 1 ? gameNumbered(match, 1) : null;
  const leading = winnerOfSides(match.sides.map(({ sideNumber }) => ({
    sideNumber,
    score: matchScoreOf(match, sideNumber),
    shootoutScore: onlyGame === null ? null : shootoutScoreOf(onlyGame, sideNumber),
  })));
  return match.sides.find((side) => side.sideNumber === leading)?.sportEventParticipantId ?? null;
}

/** One side of a Game as a series count reads it: its score and its shoot-out, each null while unscored. */
interface SeriesGameSide {
  sideNumber: number;
  score: number | null;
  shootoutScore: number | null;
}

/** A Game of a series or a leg of a tie as the count reads it: its number, status, the side that won it, if any, and its sides' scores. */
export interface SeriesGameState {
  id: string;
  gameNumber: number;
  status: MatchStatus;
  /** The side that won the Game (`gameWinnerSideNumber`), or null. */
  winnerSideNumber: number | null;
  sides: readonly SeriesGameSide[];
}

/** What a series count reads of its match: its slot's length and format, and its sides. */
export interface SeriesMatch {
  slot: Pick<SportEventRoundMatchStructure['slot'], 'seriesGames' | 'seriesFormat'>;
  sides: readonly Pick<SportEventRoundMatchStructure['sides'][number], 'sideNumber'>[];
}

/** A stored Game as a series count reads it. */
export function seriesGameStateOf(game: Pick<SportEventRoundMatchGame, 'id' | 'gameNumber' | 'status' | 'sideResults'>): SeriesGameState {
  return {
    id: game.id,
    gameNumber: game.gameNumber,
    status: game.status,
    winnerSideNumber: gameWinnerSideNumber(game),
    sides: game.sideResults.map(({ sideNumber }) => ({ sideNumber, score: gameScoreOf(game, sideNumber), shootoutScore: shootoutScoreOf(game, sideNumber) })),
  };
}

/** A COMPLETED leg with both sides scored: one whose goals count toward its tie. */
function isScoredLeg(game: SeriesGameState): boolean {
  return game.status === MatchStatus.COMPLETED && game.sides.length > 0 && game.sides.every((side) => side.score !== null);
}

/** Whether a Game counts toward its series' score: a Game won in a best-of series, a scored leg of a tie. */
export function countsToSeries(match: SeriesMatch, game: SeriesGameState): boolean {
  const format: SeriesFormat = match.slot.seriesFormat;
  switch (format) {
    case SeriesFormat.SINGLE_GAME:
    case SeriesFormat.BEST_OF:
      return game.status === MatchStatus.COMPLETED && game.winnerSideNumber !== null;
    case SeriesFormat.AGGREGATE:
      return isScoredLeg(game);
  }
}

/**
 * Each side's series score, by side number (#1545, #3839): the one count of a match of more than
 * one Game, by its slot's format. A best-of series counts the Games each side won; a tie over legs
 * sums each side's goals over its completed legs (a leg's score is after extra time, and a
 * shoot-out is never added to it).
 */
export function seriesScoresOf(match: SeriesMatch, games: readonly SeriesGameState[]): Map<number, number> {
  const format: SeriesFormat = match.slot.seriesFormat;
  switch (format) {
    case SeriesFormat.SINGLE_GAME:
    case SeriesFormat.BEST_OF:
      return new Map(match.sides.map(({ sideNumber }) => [sideNumber, games.filter((game) => countsToSeries(match, game) && game.winnerSideNumber === sideNumber).length]));
    case SeriesFormat.AGGREGATE: {
      const legs = games.filter((game) => countsToSeries(match, game));
      return new Map(match.sides.map(({ sideNumber }) => [sideNumber, legs.reduce((sum, leg) => sum + (leg.sides.find((side) => side.sideNumber === sideNumber)?.score ?? 0), 0)]));
    }
  }
}

/**
 * The Games a match's tiebreaker total is read from, by its slot's series format (#4622): a single
 * game's own, the last one played of a best-of series, and every played leg of a tie over legs.
 * The last one played is the COMPLETED Game with the highest number, never the slot's stored
 * tiebreaker Game: that one is the latest scheduled, which closes the guess and may never be played.
 */
function tiebreakerGamesOf(match: SeriesMatch, games: readonly SeriesGameState[]): readonly SeriesGameState[] {
  const played = games.filter((game) => game.status === MatchStatus.COMPLETED);
  const format: SeriesFormat = match.slot.seriesFormat;
  switch (format) {
    case SeriesFormat.SINGLE_GAME:
      return games.filter((game) => game.gameNumber === 1);
    case SeriesFormat.BEST_OF: {
      const last = Math.max(...played.map((game) => game.gameNumber));
      return played.filter((game) => game.gameNumber === last);
    }
    case SeriesFormat.AGGREGATE:
      return played;
  }
}

/** Both sides' scores over the Games a tiebreaker total is read from (`tiebreakerGamesOf`), added together; null while there are none, or one lacks a side's score. */
function tiebreakerTotalOfGames(match: SeriesMatch, games: readonly SeriesGameState[]): number | null {
  const scores = tiebreakerGamesOf(match, games).flatMap((game) =>
    match.sides.map(({ sideNumber }) => game.sides.find((side) => side.sideNumber === sideNumber)?.score ?? null));
  const known = scores.filter((score): score is number => score !== null);
  return scores.length === 0 || known.length < scores.length ? null : known.reduce((total, score) => total + score, 0);
}

/**
 * What a contest's tiebreaker guesses are measured against (#4622): the combined score, both teams
 * together, of the tiebreaker match's Game; of the last Game played when the match is a best-of
 * series; and over every leg when it is a tie over legs. Null until the match completes, or while a
 * score it needs is missing. The one computation of it: settlement saves it
 * (`ContestSeasonSlot.tiebreakerActual`) and a live board reads it here.
 *
 * Don't use for: a settled contest (read what its settle saved), or a match's own score
 * (`matchScoreOf`, which counts the Games won of a best-of series).
 */
export function tiebreakerTotalOf(match: Pick<SportEventRoundMatchResults, 'slot' | 'status' | 'sides' | 'games'>): number | null {
  return match.status === MatchStatus.COMPLETED ? tiebreakerTotalOfGames(match, match.games.map(seriesGameStateOf)) : null;
}

/** What says whether a match is a decided series its slot's contests measured their tiebreakers against. */
type TiebreakerSeriesMatch = SeriesMatch & Pick<SportEventRoundMatchStructure, 'id' | 'status'> & { slot: Pick<SportEventRoundMatchStructure['slot'], 'tiebreakerMatchId'> };

/** Whether a match is a decided series of more than one Game that its slot's contests measure their tiebreakers against (#4622): one of its Games' scores can move that total and leave its result as it is. */
export function isDecidedTiebreakerSeries(match: TiebreakerSeriesMatch): boolean {
  return match.slot.seriesGames > 1 && match.status === MatchStatus.COMPLETED && match.slot.tiebreakerMatchId === match.id;
}

/** Whether a write that leaves a decided series' Games as `after` moves the total its slot's tiebreakers were measured against (#4622), whoever won it. */
export function movesTiebreakerTotal(match: TiebreakerSeriesMatch, before: readonly SeriesGameState[], after: readonly SeriesGameState[]): boolean {
  return isDecidedTiebreakerSeries(match) && tiebreakerTotalOfGames(match, before) !== tiebreakerTotalOfGames(match, after);
}

/** Whether a Game's score is one of those the tiebreaker total of its decided series is read from (#4622): what correcting it by hand says before the write. */
export function isGameInTiebreakerTotal(match: TiebreakerSeriesMatch, games: readonly SeriesGameState[], gameId: string): boolean {
  return isDecidedTiebreakerSeries(match) && tiebreakerGamesOf(match, games).some((game) => game.id === gameId);
}

/** Whether any of a match's Games has a period of play scored (#772): a game under way, though its status may not say so yet. A shoot-out is not a period of play. */
export function hasPeriodScores(match: { games: readonly Pick<SportEventRoundMatchGame, 'sideResults'>[] }): boolean {
  return match.games.some((game) => game.sideResults.some((result) => result.periodScores.some((period) => period.kind !== PeriodKind.SHOOTOUT)));
}

/** The running score of both sides at the end of one period of a Game, as a scoreboard shows it. */
interface RunningPeriodScore {
  kind: PeriodKind;
  periodNumber: number;
  /** Each side's points to the end of this period, by side number. */
  totals: ReadonlyMap<number, number>;
}

/**
 * Each period's running score in a Game (#2046), summed from the side results' own period points
 * in play order (regulation, then overtime; never the shoot-out). The one sum the API and squares
 * (#2019) read. Empty for a Game with no period scores.
 */
export function runningPeriodScores(game: Pick<SportEventRoundMatchGame, 'sideResults'>): RunningPeriodScore[] {
  const periods: { kind: PeriodKind; periodNumber: number }[] = [];
  for (const result of game.sideResults) {
    for (const { kind, periodNumber } of result.periodScores) {
      if (kind !== PeriodKind.SHOOTOUT && !periods.some((each) => each.kind === kind && each.periodNumber === periodNumber)) periods.push({ kind, periodNumber });
    }
  }
  const ordered = periods.sort((a, b) => PeriodKindOrder.orderIndex[a.kind] - PeriodKindOrder.orderIndex[b.kind] || a.periodNumber - b.periodNumber);
  const running = new Map<number, number>();
  return ordered.map(({ kind, periodNumber }) => {
    for (const result of game.sideResults) {
      const points = result.periodScores.find((period) => period.kind === kind && period.periodNumber === periodNumber)?.score ?? 0;
      running.set(result.sideNumber, (running.get(result.sideNumber) ?? 0) + points);
    }
    return { kind, periodNumber, totals: new Map(running) };
  });
}

/**
 * When both of a match's teams were set (10h.2d): the later of its two sides' `teamSetAt`. Null
 * while a side holds no team, or when either side's time is not known (set before it was stored).
 * A game between the match's teams is its game only if it kicks off after this.
 */
export function sidesSetAt(match: Pick<SportEventRoundMatchStructure, 'sides'>): Date | null {
  const times = match.sides.map((side) => (side.sportEventParticipantId === null ? null : side.teamSetAt));
  if (times.length !== 2 || times.some((time) => time === null)) return null;
  return new Date(Math.max(...times.map((time) => time?.getTime() ?? 0)));
}

/** The side numbers every match has. */
export const MATCH_SIDE_NUMBERS = [1, 2] as const;
/** The side a seeded match's better seed starts on, as the seats are set (#2182). */
export const BETTER_SEED_SIDE_NUMBER = 1;
/** The side the host of a reseeded game takes (#2016): side 2 is the home side, as the sync places a home team. */
export const RESEED_HOST_SIDE_NUMBER = 2;
/** The side the visitor of a reseeded game takes (#2016). */
export const RESEED_VISITOR_SIDE_NUMBER = 1;
/** A reseeded match's sides by number, the host's first. */
export const RESEED_SIDE_NUMBERS = [RESEED_HOST_SIDE_NUMBER, RESEED_VISITOR_SIDE_NUMBER] as const;
/** The furthest a points spread goes either way. */
export const GAME_SPREAD_MAX = 99.5;
/** The step a points spread moves in. */
export const GAME_SPREAD_STEP = 0.5;

/**
 * Whether a Game is still before its first period's score: not over or cancelled, and no side has
 * that period's points. A draw on the Game's scores is fair only until then (#1773). Its database
 * twin is `GAME_BEFORE_FIRST_PERIOD_SCORE_WHERE`.
 */
export function isBeforeFirstPeriodScore(game: Pick<SportEventRoundMatchGame, 'status' | 'sideResults'>): boolean {
  return !isMatchDecided(game.status)
    && !game.sideResults.some(({ periodScores }) => periodScores.some(({ kind, periodNumber }) => kind === PeriodKind.REGULAR && periodNumber === 1));
}
