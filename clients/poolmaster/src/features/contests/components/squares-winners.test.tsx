import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { SquaresBoardResponse } from '@/lib/api';
import { ContestPageScene } from '../test/contest-page-scene';
import { DRAWN_DIGITS, squaresBoardFixture, squaresContestFixture } from '../test/squares-fixtures';
import { SquaresWinners } from './index';

function renderWinners(overrides: Partial<SquaresBoardResponse> = {}) {
  render(
    <MemoryRouter><ContestPageScene contest={squaresContestFixture()}>
      <SquaresWinners board={squaresBoardFixture({ digits: DRAWN_DIGITS, ...overrides })} leagueCode="BIGDAWGS" leagueId="league-1" myEntryIds={['entry-1']} />
    </ContestPageScene></MemoryRouter>,
  );
}

const tags = () => screen.getAllByRole('rowheader').map((cell) => cell.textContent);
const momentsOf = (count: number) => Array.from({ length: count }, (_, index) => ({ periodNumber: index + 1, isFinal: index + 1 === count }));

describe('SquaresWinners', () => {
  it.each([
    ['QUARTER', 4, ['Q1', 'Q2', 'Q3', 'Final']],
    ['HALF', 2, ['H1', 'Final']],
    ['PERIOD', 3, ['P1', 'P2', 'Final']],
  ] as const)('lists every scoring moment of a game played in a %s in order, by its short name', (unit, count, expected) => {
    renderWinners({ periods: { unit, count }, scoringMoments: momentsOf(count) });

    expect(tags()).toEqual(expected);
  });

  it('calls a moment Final because the API says it is, not because it is the last period', () => {
    renderWinners({ scoringMoments: [{ periodNumber: 1, isFinal: false }, { periodNumber: 2, isFinal: true }, { periodNumber: 4, isFinal: false }] });

    expect(tags()).toEqual(['Q1', 'Final', 'Q4']);
  });

  it('gives each moment its own winner once scored, with the team\'s (i), and says the rest are not scored', () => {
    renderWinners({
      winners: [{ periodNumber: 2, isFinal: false, columnScore: 10, rowScore: 3, rowIndex: 3, columnIndex: 1, contestEntryId: 'entry-1', entryName: 'Morgan’s Madness' }],
    });

    expect(screen.getByTestId('squares-winner-2')).toHaveTextContent('Q2Chiefs 3, Eagles 10Chiefs 3 · Eagles 0Morgan’s MadnessYoursWon');
    expect(screen.getByRole('button', { name: 'About Morgan’s Madness' })).toBeInTheDocument();
    expect(screen.getByTestId('squares-winner-1')).toHaveTextContent(/^Q1Not scored yet/);
  });

  it('gives no team to a box nobody held, and a dash for its numbers before they are drawn', () => {
    renderWinners({
      digits: null,
      winners: [{ periodNumber: 1, isFinal: false, columnScore: 3, rowScore: 0, rowIndex: 0, columnIndex: 0, contestEntryId: null, entryName: null }],
    });

    expect(screen.getByTestId('squares-winner-1')).toHaveTextContent(/^Q1Chiefs 0, Eagles 3–No winner$/);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
