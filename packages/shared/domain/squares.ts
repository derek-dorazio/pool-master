import { MatchStatus, PeriodKind, SlotKind } from '@poolmaster/contract';
import { gameScoreOf, runningPeriodScores } from './match-sides';
import { SQUARES_GRID_SIZE } from './contest-rules';
import type { SportEventRoundMatchGame, SportEventRoundMatchScheduledGame, SportEventRoundMatchStructure } from './sport-catalog-types';

/**
 * Squares pools (#711): a 10x10 grid on one Game, the one the commissioner chose (#2050), read by
 * its id. A box is a grid position; the digits along each side come from the draw. Rows are side
 * 1's digits and columns side 2's (#2019), so a neutral-site Game needs no home team. A box wins a
 * scoring moment when its row's digit is the last digit of side 1's running score then and its
 * column's digit side 2's. The moments are the end of each period but the last, then the final
 * score, overtime included. A settled contest freezes each moment's box and entry, never its score.
 */

/** The side whose digits run down the grid's rows. */
const SQUARES_ROW_SIDE = 1;
/** The side whose digits run across the grid's columns. */
const SQUARES_COLUMN_SIDE = 2;

/** A claimed box of a squares grid. Only claimed boxes exist; every other box is empty. */
export interface ContestEntrySquare {
  contestId: string;
  contestEntryId: string;
  rowIndex: number;
  columnIndex: number;
  /** Who claimed it: the entry's member, or the commissioner for them. Null once that user is gone. */
  claimedByUserId: string | null;
  claimedAt: Date;
}

/**
 * Whether an entry holding `boxCount` boxes may claim one more under the contest's limit per entry:
 * what the claim's write checks under its lock, and what the board says of each entry.
 */
export function hasRoomForSquare(boxCount: number, maxSquaresPerEntry: number): boolean {
  return boxCount < maxSquaresPerEntry;
}

/** How many boxes a squares grid has. */
export const SQUARES_BOX_COUNT = SQUARES_GRID_SIZE * SQUARES_GRID_SIZE;

/** Whether a squares contest is full: every box of its grid is claimed. */
export function isSquaresGridFull(claimedCount: number): boolean {
  return claimedCount === SQUARES_BOX_COUNT;
}

/** A squares contest's digits: 0 to 9 shuffled once for the rows and once for the columns. */
export interface ContestSquaresDraw {
  contestId: string;
  seed: string;
  /** Side 1's last digit at each row position. */
  rowDigits: readonly number[];
  /** Side 2's last digit at each column position. */
  columnDigits: readonly number[];
  drawnByUserId: string | null;
  drawnAt: Date;
}

/** One scoring moment of the Game: the end of a period before the last, or the final score. */
export interface SquaresMoment {
  /** The period it ends: 1 to the count less one, and for the final the count itself. */
  periodNumber: number;
  /** The final score, overtime included, as against a period's end (#2019). */
  isFinal: boolean;
}

/** Every scoring moment a Game of so many periods has, in order: one at each period's end, the last being the final score. */
export function squaresMomentsOf(periodCount: number): SquaresMoment[] {
  return Array.from({ length: periodCount }, (_, index) => ({ periodNumber: index + 1, isFinal: index + 1 === periodCount }));
}

/** A scoring moment with each side's running score then: side 1's down the rows, side 2's across. */
export interface SquaresScoringMoment extends SquaresMoment {
  row: number;
  column: number;
}

/** A scoring moment's winning box, and the entry holding it, or none when nobody claimed it. */
export interface SquaresWinner extends SquaresMoment {
  rowIndex: number;
  columnIndex: number;
  contestEntryId: string | null;
}

/** A settled squares contest's frozen winner (design Q3.7): the box and entry, not the score. */
export interface ContestSquaresWinner extends SquaresWinner {
  contestId: string;
  settledAt: Date;
}

/** The Game a squares contest is played on: its status and its sides' results with their period scores. */
export type SquaresGame = Pick<SportEventRoundMatchGame, 'status' | 'sideResults'>;

/**
 * The Game's scoring moments entered so far: the running score at each period's end but the last
 * (`runningPeriodScores`, the one sum), then the final score once the Game is completed.
 */
export function squaresScoringMoments(game: SquaresGame, periodCount: number): SquaresScoringMoment[] {
  const periodEnds = runningPeriodScores(game).filter((period) => period.kind === PeriodKind.REGULAR);
  const row = gameScoreOf(game, SQUARES_ROW_SIDE);
  const column = gameScoreOf(game, SQUARES_COLUMN_SIDE);
  return squaresMomentsOf(periodCount).flatMap((moment) => {
    if (moment.isFinal) return game.status === MatchStatus.COMPLETED && row !== null && column !== null ? [{ ...moment, row, column }] : [];
    const end = periodEnds.find((period) => period.periodNumber === moment.periodNumber);
    return end === undefined ? [] : [{ ...moment, row: end.totals.get(SQUARES_ROW_SIDE) ?? 0, column: end.totals.get(SQUARES_COLUMN_SIDE) ?? 0 }];
  });
}

/**
 * Whether every scoring moment of a decided Game is in: each period's end before the last, and the
 * final. A squares contest waits for all of them before it settles (#711).
 */
export function hasEverySquaresScoringMoment(moments: readonly SquaresMoment[], periodCount: number): boolean {
  return squaresMomentsOf(periodCount).every((due) => moments.some((moment) => moment.periodNumber === due.periodNumber && moment.isFinal === due.isFinal));
}

/** The grid position holding a running score's box: the row of side 1's last digit and the column of side 2's. */
function boxOf(draw: Pick<ContestSquaresDraw, 'rowDigits' | 'columnDigits'>, score: Pick<SquaresScoringMoment, 'row' | 'column'>): { rowIndex: number; columnIndex: number } {
  return {
    rowIndex: draw.rowDigits.indexOf(score.row % SQUARES_GRID_SIZE),
    columnIndex: draw.columnDigits.indexOf(score.column % SQUARES_GRID_SIZE),
  };
}

/** Each scoring moment's winning box and the entry holding it, if any (design Q3.6). */
export function squaresWinners(
  draw: Pick<ContestSquaresDraw, 'rowDigits' | 'columnDigits'>,
  moments: readonly SquaresScoringMoment[],
  boxes: readonly Pick<ContestEntrySquare, 'rowIndex' | 'columnIndex' | 'contestEntryId'>[],
): SquaresWinner[] {
  return moments.map(({ periodNumber, isFinal, ...score }) => {
    const { rowIndex, columnIndex } = boxOf(draw, score);
    const box = boxes.find((each) => each.rowIndex === rowIndex && each.columnIndex === columnIndex);
    return { periodNumber, isFinal, rowIndex, columnIndex, contestEntryId: box?.contestEntryId ?? null };
  });
}

/** One side's points in each period of the Game and in all, for the board's score table. */
export interface SquaresScoreLine {
  /** Each period's points, first to last; null for a period not started. The last includes overtime. */
  periods: (number | null)[];
  /** The score so far; null before kickoff. */
  total: number | null;
}

/** The Game's score by period, side 1's down the rows and side 2's across, and the period being played. */
export interface SquaresScoreLines {
  row: SquaresScoreLine;
  column: SquaresScoreLine;
  /** The period being played while the Game is live; null before kickoff and once it is over. */
  livePeriodNumber: number | null;
}

/**
 * The Game's score by period (#1758, #2019), from each period's running score and the Game's score
 * now: a period's points are its end score less the one before, the period being played counts
 * from the score now, and the last period runs to the final score, overtime included. Before
 * kickoff every period and total is null.
 */
export function squaresScoreLines(game: SquaresGame, periodCount: number): SquaresScoreLines {
  const regular = runningPeriodScores(game).filter((period) => period.kind === PeriodKind.REGULAR);
  const live = game.status === MatchStatus.IN_PROGRESS ? Math.min(regular.length + 1, periodCount) : null;
  const line = (sideNumber: number): SquaresScoreLine => {
    const scoreNow = gameScoreOf(game, sideNumber);
    const endOf = (periodNumber: number): number | null => {
      // The last period of a completed Game runs to the final score, overtime included.
      if (periodNumber === periodCount && game.status === MatchStatus.COMPLETED) return scoreNow;
      const recorded = regular.find((period) => period.periodNumber === periodNumber)?.totals.get(sideNumber);
      if (recorded !== undefined) return recorded;
      return periodNumber === live ? scoreNow : null;
    };
    const periods = Array.from({ length: periodCount }, (_, index) => {
      const end = endOf(index + 1);
      const before = index === 0 ? 0 : endOf(index);
      return end === null || before === null ? null : end - before;
    });
    return { periods, total: scoreNow ?? regular.at(-1)?.totals.get(sideNumber) ?? null };
  };
  return { row: line(SQUARES_ROW_SIDE), column: line(SQUARES_COLUMN_SIDE), livePeriodNumber: live };
}

/** The box winning the period being played if it ended now (#1758). */
export interface SquaresLiveBox {
  periodNumber: number;
  rowIndex: number;
  columnIndex: number;
}

/** The live period's box by the score now: null unless the digits are drawn and the Game is live with a score. */
export function squaresLiveBox(draw: Pick<ContestSquaresDraw, 'rowDigits' | 'columnDigits'> | null, lines: SquaresScoreLines): SquaresLiveBox | null {
  const { row, column } = { row: lines.row.total, column: lines.column.total };
  if (lines.livePeriodNumber === null || draw === null || row === null || column === null) return null;
  return { periodNumber: lines.livePeriodNumber, ...boxOf(draw, { row, column }) };
}

/**
 * A Game a squares contest can be played on (#2050), as it is scheduled, with the match it is a
 * Game of as its shape. No score: a Game with one takes no new squares contest.
 */
export interface SquaresGameChoice {
  game: SportEventRoundMatchScheduledGame;
  match: SportEventRoundMatchStructure;
}

/**
 * The Games a squares contest can be played on in the order Create contest lists them (#711,
 * #2050): the final's Games first, then by lock, round, match and game number, so the first is the
 * default: Game 1 of the soonest match. Called by the event games reader, over the Games the
 * database finds can take one.
 *
 * Don't use for: deciding which Games can take a squares contest (`EventGamesReads.squaresGameChoices`).
 */
export function inSquaresChoiceOrder(choices: readonly SquaresGameChoice[]): SquaresGameChoice[] {
  const lock = ({ game }: SquaresGameChoice) => game.locksAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const isFinal = ({ match }: SquaresGameChoice) => Number(match.slot.slotKind === SlotKind.FINAL);
  return [...choices].sort((left, right) => isFinal(right) - isFinal(left)
    || lock(left) - lock(right)
    || left.match.roundNumber - right.match.roundNumber
    || left.match.matchNumber - right.match.matchNumber
    || left.game.gameNumber - right.game.gameNumber);
}
