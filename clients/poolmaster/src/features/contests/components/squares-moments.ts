import { PeriodUnit, assertNever } from '@poolmaster/contract';
import { displayString, type DisplayForm } from '@poolmaster/contract/display-strings';
import type { SquaresBoardResponse } from '@/lib/api';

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
export function periodShortName(periodNumber: number, unit: PeriodUnit) {
  return displayString(periodNumberKey(unit), { n: periodNumber }, undefined, { form: 'short' });
}

/**
 * A scoring moment's tag (#1758): the period it ends by its short name (Q1, Q2, Q3), and Final for
 * the one the API says is the final score, overtime included. `finalForm: 'short'` gives Final's
 * short form (F), for a box that wears several tags.
 */
export function squaresMomentTag(moment: { periodNumber: number; isFinal: boolean }, unit: PeriodUnit, finalForm: DisplayForm = 'name') {
  return moment.isFinal
    ? displayString('word.finalPeriod', undefined, undefined, { form: finalForm })
    : periodShortName(moment.periodNumber, unit);
}

/** The two teams as every squares piece names them: side 1 down the rows, side 2 across the columns, each by its place until it is known. */
export function squaresTeamNames(board: Pick<SquaresBoardResponse, 'rowTeamName' | 'columnTeamName'>) {
  return {
    rowTeam: board.rowTeamName ?? displayString('page.contests.gridAwayTeam'),
    columnTeam: board.columnTeamName ?? displayString('page.contests.gridHomeTeam'),
  };
}
