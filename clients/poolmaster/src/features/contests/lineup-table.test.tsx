import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LineupColumnHeads, LineupPickRow } from './lineup-table';
import type { LeaderboardPickRow } from './scoring-family-ui/types';

const COLUMNS = [{ key: 'round', label: 'R1', testId: 'round-header', width: '48px' }];
const ROW = 'contest-leaderboard-pick-entry-1-pick-1';

function showPick(pick: Partial<LeaderboardPickRow>) {
  render(<LineupPickRow columns={COLUMNS} entryId="entry-1" pick={{ pickId: 'pick-1', position: 'T3', participantName: 'Scottie Scheffler', isDropped: false, total: '-4', detailCells: [], ...pick }} />);
  return screen.getByTestId(ROW);
}

describe('LineupColumnHeads', () => {
  it('heads the place, the participant as the sport calls one, the total, then the event\'s own columns', () => {
    render(<LineupColumnHeads columns={COLUMNS} participant="golfer" />);

    expect(screen.getByTestId('contest-leaderboard-column-headers')).toHaveTextContent('PosGolferTotR1');
  });
});

describe('LineupPickRow', () => {
  it('shows a counting pick\'s place, name and total plain, with no line under the name when it has none', () => {
    const row = showPick({});

    expect(row).toHaveTextContent('T3Scottie Scheffler-4');
    expect(screen.getByTestId(`${ROW}-name`)).not.toHaveAttribute('data-dropped');
    expect(screen.queryByTestId(`${ROW}-stats`)).not.toBeInTheDocument();
  });

  it('shows a dash for each figure of a pick with nothing posted, never a zero', () => {
    const row = showPick({ position: null, total: null, detailCells: [{ key: 'round', testId: 'round', text: null }, { key: 'wins', testId: 'wins', text: null, peek: { title: 'Duke', facts: [{ label: 'Next', value: 'Vermont' }] } }] });

    expect(screen.getByTestId(`${ROW}-position`)).toHaveTextContent('—');
    expect(screen.getByTestId('round')).toHaveTextContent('—');
    expect(screen.getByTestId('wins')).toHaveTextContent('—');
    expect(row).not.toHaveTextContent('0');
  });

  it('marks a dropped pick and strikes it through, with its stat line under the name', () => {
    showPick({ isDropped: true, statLine: '2 goals (10)' });

    const name = screen.getByTestId(`${ROW}-name`);
    expect(name).toHaveAttribute('data-dropped', 'true');
    expect(name).toHaveClass('line-through');
    expect(screen.getByTestId(`${ROW}-stats`)).toHaveTextContent('2 goals (10)');
  });

  it('names an unplayed round\'s cell for a screen reader, shows a team\'s standing with the round it went out in, and opens what a count was made of', async () => {
    showPick({
      detailCells: [
        { key: 'round', testId: 'round', text: '+8', unplayed: { ariaLabel: 'Round 3 not played, counts +8' } },
        { key: 'status', testId: 'status', text: null, standing: { value: 'OUT', sport: 'BASKETBALL', detail: 'Sweet 16' } },
        { key: 'wins', testId: 'wins', text: '2', peek: { title: 'Duke', facts: [{ label: 'Round 1', value: 'beat Texas' }] } },
      ],
    });

    expect(screen.getByLabelText('Round 3 not played, counts +8')).toHaveAttribute('data-unplayed', 'true');
    expect(screen.getByTestId('status')).toHaveTextContent(/^Out · Sweet 16$/);
    fireEvent.click(screen.getByTestId('wins-peek'));
    expect(await screen.findByText('beat Texas')).toBeInTheDocument();
  });
});
