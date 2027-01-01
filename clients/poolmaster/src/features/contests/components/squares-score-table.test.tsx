import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { PeriodUnit } from '@poolmaster/contract';
import { displayString } from '@poolmaster/contract/display-strings';
import { squaresBoardFixture } from '../test/squares-fixtures';
import { SquaresScoreTable } from './index';

function renderPlayedIn(unit: PeriodUnit, count: number) {
  render(<SquaresScoreTable board={squaresBoardFixture({
    periods: { unit, count },
    scoringMoments: Array.from({ length: count }, (_, index) => ({ periodNumber: index + 1, isFinal: index + 1 === count })),
  })} />);
}
const heads = (count: number) => Array.from({ length: count }, (_, index) => screen.getByTestId(`squares-score-head-${index + 1}`).textContent);

describe('SquaresScoreTable', () => {
  it.each<[PeriodUnit, string[]]>([
    ['QUARTER', ['Q1', 'Q2', 'Q3', 'Q4']],
    ['HALF', ['H1', 'H2']],
    ['PERIOD', ['P1', 'P2', 'P3']],
  ])('heads a game played in a %s with each period\'s short name, first to last', (unit, names) => {
    renderPlayedIn(unit, names.length);

    expect(heads(names.length)).toEqual(names);
  });

  it.each([['INNING', 'word.inningNumber'], ['HOLE', 'word.holeNumber']] as const)('heads a game scored by %s with the display strings\' short form', (unit, key) => {
    renderPlayedIn(unit, 2);

    expect(heads(2)).toEqual([1, 2].map((n) => displayString(key, { n }, undefined, { form: 'short' })));
  });

  it('tints the period being played, in its head and both teams\' rows, and dashes one not started', () => {
    render(<SquaresScoreTable board={squaresBoardFixture({
      scoreLines: { row: { periods: [7, 3, null, null], total: 10 }, column: { periods: [0, 7, null, null], total: 7 }, livePeriodNumber: 2 },
    })} />);

    expect(screen.getByTestId('squares-score-away')).toHaveTextContent(/^Chiefs73––10$/);
    expect(screen.getByTestId('squares-score-home')).toHaveTextContent(/^Eagles07––7$/);
    for (const testId of ['squares-score-head-2', 'squares-score-away-period-2', 'squares-score-home-period-2']) {
      expect(screen.getByTestId(testId)).toHaveAttribute('data-live', 'true');
    }
    expect(screen.getByTestId('squares-score-head-1')).not.toHaveAttribute('data-live');
  });
});
