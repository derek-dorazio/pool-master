import { PeriodUnit, assertNever } from '@poolmaster/contract';
import { displayString, type DisplayForm } from '@poolmaster/contract/display-strings';
import type {
  SlotPeriodsDto,
  SportEventRoundMatchGameDto,
  EventFieldTeamDto,
  SquaresBoardResponse,
  SquaresBoxDto,
  SquaresGameChoicesResponse,
  SquaresWinnerDto,
} from '@/lib/api';
import { billedPickSides } from '@/lib/match-sides';

/** The grid's positions, top to bottom and left to right, for a grid of the API's size. */
export function squaresPositions(gridSize: number): number[] {
  return Array.from({ length: gridSize }, (_, index) => index);
}

/** A grid position's key, so a box and a winning box can be looked up by place. */
export function squaresBoxKey(rowIndex: number, columnIndex: number) {
  return `${rowIndex}:${columnIndex}`;
}

/** The board's claimed boxes by place. */
export function boxesByPlace(boxes: readonly SquaresBoxDto[]): ReadonlyMap<string, SquaresBoxDto> {
  return new Map(boxes.map((box) => [squaresBoxKey(box.rowIndex, box.columnIndex), box]));
}

/** The scoring moments each winning box won, by place: one box can win several. */
export function winningPeriodsByPlace(winners: readonly SquaresWinnerDto[]): ReadonlyMap<string, number[]> {
  const byPlace = new Map<string, number[]>();
  for (const winner of winners) {
    const key = squaresBoxKey(winner.rowIndex, winner.columnIndex);
    byPlace.set(key, [...(byPlace.get(key) ?? []), winner.periodNumber]);
  }
  return byPlace;
}

/** The display string of a numbered period of the unit: Quarter 2, Half 1, Inning 7. */
function periodNumberKey(unit: PeriodUnit): 'word.quarterNumber' | 'word.halfNumber' | 'word.periodNumber' | 'word.inningNumber' | 'word.holeNumber' {
  switch (unit) {
    case PeriodUnit.QUARTER:
      return 'word.quarterNumber';
    case PeriodUnit.HALF:
      return 'word.halfNumber';
    case PeriodUnit.PERIOD:
      return 'word.periodNumber';
    case PeriodUnit.INNING:
      return 'word.inningNumber';
    case PeriodUnit.HOLE:
      return 'word.holeNumber';
    default:
      return assertNever(unit, 'period unit');
  }
}

/** A period's short name, from the display strings: Q2, H1, P3. */
function periodShortName(periodNumber: number, periods: SlotPeriodsDto) {
  return displayString(periodNumberKey(periods.unit), { n: periodNumber }, undefined, { form: 'short' });
}

/**
 * The tag a winning box wears on the board (#1758): the period it won by its short name (Q1, Q2,
 * Q3), and Final for the last, overtime included. `finalForm: 'short'` gives the last one's short
 * form (F), for a box that wears several tags.
 */
export function squaresMomentTag(periodNumber: number, periods: SlotPeriodsDto, finalForm: DisplayForm = 'name') {
  return periodNumber >= periods.count
    ? displayString('word.finalPeriod', undefined, undefined, { form: finalForm })
    : periodShortName(periodNumber, periods);
}

/** "4 of 10 boxes": how many of the boxes it may claim an entry holds. */
export function formatClaimedCount(claimed: number, limit: number) {
  return displayString('page.contests.squaresClaimed', { claimed, count: limit });
}

/** How many boxes of the grid are claimed: "37 of 100 boxes taken". */
export function formatGridTaken(claimed: number, gridSize: number) {
  return displayString('page.contests.squaresTaken', { claimed, total: gridSize * gridSize });
}

/** One row of the winners list: a scoring moment with its score and winning box once it is in. */
export type SquaresMomentRow = {
  periodNumber: number;
  /** Its short tag, as on the board's winning box: Q1, Q2, Q3, Final. */
  tag: string;
  winner: SquaresWinnerDto | null;
};

/** Every scoring moment of the game in order, each with its winner once scored. */
export function squaresMomentRows(board: Pick<SquaresBoardResponse, 'winners' | 'periods'>): SquaresMomentRow[] {
  return Array.from({ length: board.periods.count }, (_, index) => {
    const periodNumber = index + 1;
    return {
      periodNumber,
      tag: squaresMomentTag(periodNumber, board.periods),
      winner: board.winners.find((winner) => winner.periodNumber === periodNumber) ?? null,
    };
  });
}

/** A team's name for a game side, or the words for a side still to be decided. */
function sideName(participantId: string | null, namesById: ReadonlyMap<string, string>) {
  const undecided = displayString('word.sideToBeDecided');
  return participantId === null ? undecided : namesById.get(participantId) ?? undecided;
}

/** "Chiefs @ Eagles", or "vs" at a neutral site: how a game is named in the picker. */
export function formatSquaresGameTeams(game: Pick<SquaresGameChoicesResponse['games'][number], 'sides'>, namesById: ReadonlyMap<string, string>) {
  const { first, second, isNeutralSite } = billedPickSides(game);
  return `${sideName(first?.sportEventParticipantId ?? null, namesById)} ${isNeutralSite ? displayString('word.matchupVs') : displayString('word.matchupAtShort')} ${sideName(second?.sportEventParticipantId ?? null, namesById)}`;
}

/** The field's team names by field row. */
export function teamNamesById(field: readonly EventFieldTeamDto[]): ReadonlyMap<string, string> {
  return new Map(field.map((row) => [row.id, row.participant.name]));
}

/** The Game the board is played on: its match's Game the board names by id (#2019). */
export function squaresBoardGame(board: Pick<SquaresBoardResponse, 'game' | 'sportEventRoundMatchGameId'>): SportEventRoundMatchGameDto | undefined {
  return board.game.games.find((game) => game.id === board.sportEventRoundMatchGameId);
}

/** Each period's short name, first to last, for the score-by-period table's heads: Q1 to Q4, H1 and H2, or P1 to P3. */
export function squaresPeriodNames(periods: SlotPeriodsDto): string[] {
  return Array.from({ length: periods.count }, (_, index) => periodShortName(index + 1, periods));
}
