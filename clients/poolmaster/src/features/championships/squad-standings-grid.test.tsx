import { SquadStatus } from '@poolmaster/contract';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { squadStandingColumns, type SquadStandingRow } from './squad-standing-columns';
import { SquadStandingsGrid } from './squad-standings-grid';

const rows: SquadStandingRow[] = [
  { displayPosition: '1', points: 425, position: 1, squadId: 'squad-1', squadStatus: SquadStatus.ACTIVE, squadName: 'Casey Crushers' },
  { displayPosition: 'T2', points: 100, position: 2, squadId: 'squad-2', squadStatus: SquadStatus.ACTIVE, squadName: 'Birdie Bandits' },
];

function renderGrid({ focusSquadId = null, inactiveSquadId, searchable, squadPath }: { focusSquadId?: string | null; inactiveSquadId?: string; searchable?: boolean; squadPath?: (squadId: string) => string } = {}) {
  render(
    <MemoryRouter>
      <SquadStandingsGrid
        columns={squadStandingColumns<SquadStandingRow>({ focusSquadId, locale: 'en-US', squadPath })}
        focusSquadId={focusSquadId}
        rows={rows.map((row) => (row.squadId === inactiveSquadId ? { ...row, squadStatus: SquadStatus.INACTIVE } : row))}
        searchable={searchable}
        testIdPrefix="board"
      />
    </MemoryRouter>,
  );
}

describe('SquadStandingsGrid', () => {
  it('shows each squad\'s place as the server writes it, its name and its points in tenths, under the prefix\'s test ids', () => {
    renderGrid();

    expect(screen.getByTestId('board-standings')).toBeInTheDocument();
    expect(screen.getByTestId('board-standing-squad-2')).toHaveTextContent('T2');
    expect(screen.getByTestId('board-standings-squad-squad-1')).toHaveTextContent('Casey Crushers');
    expect(screen.getByTestId('board-standing-squad-1')).toHaveTextContent('42.5');
  });

  it('shows Points beside Place on a phone, before the team and the finishes that scroll, and in its own place from sm up', () => {
    renderGrid();

    const headers = screen.getAllByRole('columnheader').map((header) => [header.textContent, header.className.includes('max-sm:hidden') ? 'wide' : header.className.includes('sm:hidden') ? 'phone' : 'all']);
    expect(headers).toEqual([
      [expect.stringContaining('Place'), 'all'],
      [expect.stringContaining('Points'), 'phone'],
      [expect.stringContaining('Team'), 'all'],
      [expect.stringContaining('Points'), 'wide'],
    ]);
  });

  it('links each squad to the path the page gives', () => {
    renderGrid({ squadPath: (squadId) => `/squads/${squadId}` });
    expect(screen.getByRole('link', { name: /Casey Crushers/ })).toHaveAttribute('href', '/squads/squad-1');
  });

  it('names a squad without a link when the page gives no path', () => {
    renderGrid();
    expect(screen.queryByRole('link', { name: /Casey Crushers/ })).not.toBeInTheDocument();
  });

  it('offers search and a jump to the focused squad\'s row', () => {
    renderGrid({ focusSquadId: 'squad-2' });

    expect(screen.getByTestId('board-standings-search')).toBeInTheDocument();
    expect(screen.getByTestId('board-standings-jump')).toHaveTextContent('Jump to Birdie Bandits');
  });

  it('drops search and the jump when the page shows the one squad', () => {
    renderGrid({ focusSquadId: 'squad-2', searchable: false });

    expect(screen.queryByTestId('board-standings-search')).not.toBeInTheDocument();
    expect(screen.queryByTestId('board-standings-jump')).not.toBeInTheDocument();
  });

  it('marks the focused squad as the viewer\'s, and says under an inactive squad\'s name that it is', () => {
    renderGrid({ focusSquadId: 'squad-1', inactiveSquadId: 'squad-2' });

    expect(screen.getByTestId('board-standing-squad-1')).toHaveTextContent('Yours');
    expect(screen.getByTestId('board-standing-squad-1')).not.toHaveTextContent('Inactive');
    expect(screen.getByTestId('board-standing-squad-2')).toHaveTextContent('Inactive');
    expect(screen.getByTestId('board-standing-squad-2')).not.toHaveTextContent('Yours');
  });

  it('sorts by place and by points as numbers', () => {
    renderGrid();
    const order = () => screen.getAllByTestId(/^board-standing-squad-\d$/).map((row) => row.getAttribute('data-testid'));

    fireEvent.click(screen.getByTestId('data-grid-sort-points'));
    expect(order()).toEqual(['board-standing-squad-2', 'board-standing-squad-1']);
    fireEvent.click(screen.getByTestId('data-grid-sort-place'));
    expect(order()).toEqual(['board-standing-squad-1', 'board-standing-squad-2']);
  });
});
