import { LeagueStatus } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { LeaveLeagueSection } from './leave-league-section';
import { apiSuccess, buildLeague, listLeaguesData } from './test/fixtures';
import { listLeaguesQueryKey } from '@/lib/api';

const leaveLeagueMock = vi.fn();
const listLeaguesMock = vi.fn();

bindApiMocks({
  leaveLeague: leaveLeagueMock,
  listLeagues: listLeaguesMock,
});

function LeagueDestination() {
  const { leagueCode } = useParams();
  return <div data-testid="league-destination">{leagueCode}</div>;
}

function renderLeaveLeague({
  isActive = true,
  leagueListCached = true,
  remainingLeagues = [] as ReturnType<typeof buildLeague>[],
} = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const league = buildLeague({ status: isActive ? LeagueStatus.ACTIVE : LeagueStatus.INACTIVE });
  if (leagueListCached) {
    queryClient.setQueryData(listLeaguesQueryKey(), listLeaguesData([league, ...remainingLeagues]));
  }
  // Read again after the leave, the list no longer holds the league left.
  listLeaguesMock.mockResolvedValue(apiSuccess(listLeaguesData(remainingLeagues)));

  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/league/BIGDAWGS/team']}>
        <Routes>
          <Route element={<LeaveLeagueSection league={league} />} path="/league/:leagueCode/team" />
          <Route element={<LeagueDestination />} path="/league/:leagueCode" />
          <Route element={<div data-testid="welcome-page" />} path="/welcome" />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { queryClient };
}

async function confirmLeave() {
  fireEvent.click(screen.getByRole('button', { name: 'Leave league' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Leave Big Dawgs?' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Leave league' }));
  return dialog;
}

describe('Leave league', () => {
  afterEach(() => {
    leaveLeagueMock.mockReset();
    listLeaguesMock.mockReset();
  });

  it('asks the member to confirm before leaving', async () => {
    renderLeaveLeague();

    fireEvent.click(screen.getByRole('button', { name: 'Leave league' }));

    expect(await screen.findByRole('dialog', { name: 'Leave Big Dawgs?' })).toBeInTheDocument();
    expect(leaveLeagueMock).not.toHaveBeenCalled();
  });

  it('after leaving, takes the member to their next active league rather than an inactive one, and confirms with a toast', async () => {
    leaveLeagueMock.mockResolvedValue(apiSuccess({ success: true }));
    const { queryClient } = renderLeaveLeague({
      remainingLeagues: [
        buildLeague({ id: 'league-2', leagueCode: 'ASLEEP', status: LeagueStatus.INACTIVE }),
        buildLeague({ id: 'league-3', leagueCode: 'AWAKE' }),
      ],
    });

    await confirmLeave();

    expect(await screen.findByTestId('league-destination')).toHaveTextContent('AWAKE');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByText('You left Big Dawgs')).toBeInTheDocument();
    expect(queryClient.getQueryData(listLeaguesQueryKey())).toMatchObject({
      leagues: [expect.objectContaining({ leagueCode: 'ASLEEP' }), expect.objectContaining({ leagueCode: 'AWAKE' })],
    });
  });

  it('after leaving their last active league, keeps the member signed in on the welcome page', async () => {
    leaveLeagueMock.mockResolvedValue(apiSuccess({ success: true }));
    renderLeaveLeague({
      remainingLeagues: [buildLeague({ id: 'league-2', leagueCode: 'ASLEEP', status: LeagueStatus.INACTIVE })],
    });

    await confirmLeave();

    expect(await screen.findByTestId('welcome-page')).toBeInTheDocument();
  });

  it('tells the last commissioner to appoint another before leaving', async () => {
    leaveLeagueMock.mockResolvedValue({
      error: {
        error: {
          code: 'LEAGUE_LAST_COMMISSIONER_REQUIRED',
          kind: 'CONFLICT', message: 'Appoint another active commissioner before removing or demoting the last commissioner.',
        },
      },
    });
    renderLeaveLeague();

    const dialog = await confirmLeave();

    expect(await dialog.findByRole('alert')).toHaveTextContent(
      'Make someone else a commissioner first: a league always needs at least one.',
    );
  });

  it('cannot be used while the league is inactive, and says why', () => {
    renderLeaveLeague({ isActive: false });

    expect(screen.getByRole('button', { name: 'Leave league' })).toBeDisabled();
    expect(screen.getByText('You cannot leave while the league is inactive.')).toBeInTheDocument();
  });

  it('sends the member to the welcome page when the leagues list cannot be read after leaving', async () => {
    leaveLeagueMock.mockResolvedValue(apiSuccess({ success: true }));
    renderLeaveLeague({ leagueListCached: false });
    listLeaguesMock.mockResolvedValue({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } }, status: 500 });

    await confirmLeave();

    expect(await screen.findByTestId('welcome-page')).toBeInTheDocument();
  });

  it('closes the confirm on Escape without leaving', async () => {
    renderLeaveLeague();

    fireEvent.click(screen.getByRole('button', { name: 'Leave league' }));
    await screen.findByRole('dialog', { name: 'Leave Big Dawgs?' });
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(leaveLeagueMock).not.toHaveBeenCalled();
  });
});
