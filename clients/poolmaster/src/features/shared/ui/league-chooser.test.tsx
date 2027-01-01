import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { actionOf } from './action-of';
import type { ActionData } from './action-data';
import { LeagueChooser, type LeagueChooserProps, type LeagueChooserRow } from './league-chooser';

const LONG_NAME = 'The Thursday Night Golf and Football Society of Greater Springfield';

const ROWS: LeagueChooserRow[] = [
  { id: 'ONE', name: 'League One', to: '/league/ONE', isCurrent: true, isCommissioner: true, quietNote: null },
  { id: 'TWO', name: LONG_NAME, to: '/league/TWO', isCurrent: false, isCommissioner: false, quietNote: null },
  { id: 'OLD', name: 'The Old Guard', to: '/league/OLD', isCurrent: false, isCommissioner: true, quietNote: 'Not currently active' },
];

function Address() {
  const { pathname, search } = useLocation();
  return <p data-testid="address">{pathname + search}</p>;
}

type Shown = { create?: ActionData; current?: LeagueChooserProps['current'] };

function showChooser(rows: LeagueChooserRow[] = ROWS, { create = actionOf.goes({ label: 'Create league', to: '?createLeague=1' }), current }: Shown = {}) {
  // The league the rows mark, unless the test says which league the screen is about.
  const marked = rows.find((row) => row.isCurrent);
  const shown = current === undefined ? (marked ? { name: marked.name } : null) : current;
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/league/ONE']}>
      <Routes>
        <Route
          element={(
            <>
              <LeagueChooser create={create} current={shown} join={actionOf.goes({ label: 'Join another league', to: '?joinLeague=1' })} rows={rows} testId="chooser" />
              <Address />
            </>
          )}
          path="*"
        />
      </Routes>
    </MemoryRouter>,
  );
  return { user };
}

describe('LeagueChooser', () => {
  it('names the league the screen is about even when it is not among the leagues offered, and checks no row', async () => {
    const { user } = showChooser(ROWS.map((row) => ({ ...row, isCurrent: false })), { current: { name: 'Look League' } });

    expect(screen.getByTestId('chooser-toggle')).toHaveAccessibleName('League: Look League');
    await user.click(screen.getByTestId('chooser-toggle'));
    expect(screen.getAllByRole('menuitemradio').map((row) => row.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
  });

  it('names the current league on its control, and says the whole name aloud with the word League', () => {
    showChooser([{ ...ROWS[1], isCurrent: true }]);

    const control = screen.getByTestId('chooser-toggle');
    expect(control).toHaveAccessibleName(`League: ${LONG_NAME}`);
    expect(control).toHaveAttribute('aria-expanded', 'false');
    // Cut short on the control only, with the whole name on hover.
    expect(within(control).getByText(LONG_NAME)).toHaveClass('truncate');
    expect(within(control).getByText(LONG_NAME)).toHaveAttribute('title', LONG_NAME);
  });

  it('asks for a league when none is current', () => {
    showChooser(ROWS.map((row) => ({ ...row, isCurrent: false })));

    expect(screen.getByTestId('chooser-toggle')).toHaveAccessibleName('League: Select league');
  });

  it('lists the leagues as one group in which only the current one is checked', async () => {
    const { user } = showChooser();
    await user.click(screen.getByTestId('chooser-toggle'));

    expect(screen.getByTestId('chooser-toggle')).toHaveAttribute('aria-expanded', 'true');
    const leagues = within(screen.getByTestId('chooser-leagues')).getAllByRole('menuitemradio');
    expect(leagues.map((league) => league.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    expect(within(screen.getByTestId('chooser-option-ONE')).getByTestId('league-chooser-check')).toBeInTheDocument();
    expect(within(screen.getByTestId('chooser-option-TWO')).queryByTestId('league-chooser-check')).not.toBeInTheDocument();
  });

  it('lets a long name wrap in the list, where it is never cut short', async () => {
    const { user } = showChooser();
    await user.click(screen.getByTestId('chooser-toggle'));

    const name = within(screen.getByTestId('chooser-option-TWO')).getByText(LONG_NAME);
    expect(name).not.toHaveClass('truncate');
    expect(name).toHaveClass('break-words');
  });

  it('says Commissioner under a league the viewer runs, nothing under one they do not, and never a league\'s code', async () => {
    const { user } = showChooser();
    await user.click(screen.getByTestId('chooser-toggle'));

    expect(screen.getByTestId('chooser-option-ONE')).toHaveTextContent('League OneCommissioner');
    expect(screen.getByTestId('chooser-option-TWO')).toHaveTextContent(LONG_NAME);
    expect(screen.getByTestId('chooser-option-TWO')).not.toHaveTextContent('Commissioner');
    expect(screen.getByTestId('chooser-menu')).not.toHaveTextContent('TWO');
  });

  it('keeps a league that is not active a real choice: quieter, marked, and still a link that can be followed', async () => {
    const { user } = showChooser();
    await user.click(screen.getByTestId('chooser-toggle'));

    const old = screen.getByTestId('chooser-option-OLD');
    expect(old).toHaveTextContent('The Old GuardNot currently active');
    expect(old).not.toHaveAttribute('aria-disabled');
    expect(old).toHaveAttribute('href', '/league/OLD');
    await user.click(old);
    expect(screen.getByTestId('address')).toHaveTextContent('/league/OLD');
  });

  it('goes to the league a person chooses, as a link, and closes', async () => {
    const { user } = showChooser();
    await user.click(screen.getByTestId('chooser-toggle'));

    expect(screen.getByTestId('chooser-option-TWO')).toHaveAttribute('href', '/league/TWO');
    await user.click(screen.getByTestId('chooser-option-TWO'));

    expect(screen.getByTestId('address')).toHaveTextContent('/league/TWO');
    expect(screen.queryByTestId('chooser-menu')).not.toBeInTheDocument();
  });

  it('puts Join another league and Create league under the leagues, outside the part that scrolls', async () => {
    const { user } = showChooser();
    await user.click(screen.getByTestId('chooser-toggle'));

    const leagues = screen.getByTestId('chooser-leagues');
    expect(leagues).toHaveClass('overflow-y-auto');
    expect(leagues).not.toContainElement(screen.getByTestId('chooser-join'));
    expect(leagues).not.toContainElement(screen.getByTestId('chooser-create'));
    expect(screen.getByRole('separator')).toBeInTheDocument();
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Join another league', 'Create league']);
  });

  it('opens each action where it is given: a place by its link', async () => {
    const { user } = showChooser();
    await user.click(screen.getByTestId('chooser-toggle'));
    await user.click(screen.getByTestId('chooser-join'));

    expect(screen.getByTestId('address')).toHaveTextContent('/league/ONE?joinLeague=1');
  });

  it('runs an action that opens something of the shell\'s when it is pressed', async () => {
    const opens = vi.fn();
    const { user } = showChooser(ROWS, { create: actionOf.opens({ label: 'Create league', opens }) });
    await user.click(screen.getByTestId('chooser-toggle'));
    await user.click(screen.getByTestId('chooser-create'));

    expect(opens).toHaveBeenCalledTimes(1);
  });

  it('shows only the two actions, with no heading and no rule, to someone with no league yet', async () => {
    const { user } = showChooser([]);
    await user.click(screen.getByTestId('chooser-toggle'));

    expect(screen.queryByText('Your leagues')).not.toBeInTheDocument();
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
    expect(screen.getAllByRole('menuitem')).toHaveLength(2);
  });

  it('moves through the leagues and then the actions with the arrow keys, and closes on Escape with the keyboard back on the control', async () => {
    const { user } = showChooser();
    screen.getByTestId('chooser-toggle').focus();
    await user.keyboard('{Enter}');
    await screen.findByTestId('chooser-menu');

    await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
    expect(screen.getByTestId('chooser-join')).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByTestId('chooser-create')).toHaveFocus();
    await user.keyboard('{Escape}');

    expect(screen.queryByTestId('chooser-menu')).not.toBeInTheDocument();
    expect(screen.getByTestId('chooser-toggle')).toHaveFocus();
  });

  it('makes the control and every row at least 44px tall, for a thumb', async () => {
    const { user } = showChooser();
    expect(screen.getByTestId('chooser-toggle')).toHaveClass('h-12');
    await user.click(screen.getByTestId('chooser-toggle'));

    for (const row of [...screen.getAllByRole('menuitemradio'), ...screen.getAllByRole('menuitem')]) expect(row).toHaveClass('min-h-11');
  });
});
