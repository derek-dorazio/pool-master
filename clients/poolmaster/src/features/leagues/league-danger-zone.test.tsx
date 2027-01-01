import { LeagueDeleteRefusal, LeagueStatus } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CUSTOMER_LEAGUES_PATH } from '@/features/root-admin/manage-navigation';
import { bindApiMocks } from '@/test/msw-api';
import { Toaster } from '@/features/shared/ui';
import { apiSuccess, buildLeague, listLeaguesData } from './test/fixtures';
import { LeagueDangerZone } from './league-danger-zone';

const { authState, inactivateLeagueMock, activateLeagueMock, deleteLeagueMock, getLeagueSettingsMock, listLeaguesMock } = vi.hoisted(() => ({
  authState: { isRootAdmin: false },
  inactivateLeagueMock: vi.fn(),
  activateLeagueMock: vi.fn(),
  deleteLeagueMock: vi.fn(),
  getLeagueSettingsMock: vi.fn(),
  listLeaguesMock: vi.fn(),
}));

vi.mock('@/features/auth/auth-context', () => ({ useAuth: () => authState }));
bindApiMocks({ inactivateLeague: inactivateLeagueMock, activateLeague: activateLeagueMock, deleteLeague: deleteLeagueMock, getLeagueSettings: getLeagueSettingsMock, listLeagues: listLeaguesMock });

const ACTIVE = buildLeague({ id: 'league-1', leagueCode: 'BIGDAWGS', status: LeagueStatus.ACTIVE });
const INACTIVE = buildLeague({ id: 'league-1', leagueCode: 'BIGDAWGS', status: LeagueStatus.INACTIVE });

/** The settings read answers the refusal apart from the league's own status, so a test can tell which of the two Delete goes by. */
async function renderZone(league = ACTIVE, deleteRefusal = league === ACTIVE ? LeagueDeleteRefusal.LEAGUE_ACTIVE : null) {
  getLeagueSettingsMock.mockResolvedValue(apiSuccess({ commissioners: [], favoriteSportLeagueIds: [], deleteRefusal }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/league/BIGDAWGS/settings']}>
        <Routes>
          <Route element={<LeagueDangerZone league={league} />} path="/league/BIGDAWGS/settings" />
          <Route element={<p>Welcome page</p>} path="/welcome" />
          <Route element={<p>Customer leagues</p>} path={CUSTOMER_LEAGUES_PATH} />
        </Routes>
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByTestId('league-delete');
}

async function pressEscape() {
  await userEvent.keyboard('{Escape}');
}

const REFUSED = { error: { error: { code: 'LEAGUE_NOT_FOUND', kind: 'NOT_FOUND', message: 'No such league.' } }, status: 404 };

afterEach(() => {
  vi.clearAllMocks();
  authState.isRootAdmin = false;
});

describe('LeagueDangerZone inactivate and activate', () => {
  it('inactivates an active league once confirmed, closing the dialog', async () => {
    inactivateLeagueMock.mockResolvedValue({ data: { league: INACTIVE } });
    await renderZone();

    fireEvent.click(screen.getByTestId('league-inactivate'));
    fireEvent.click(screen.getByTestId('league-inactivate-confirm'));

    await waitFor(() => expect(screen.queryByTestId('league-inactivate-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('app-toast')).toHaveTextContent('Big Dawgs is now inactive');
    expect(inactivateLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ path: { id: 'league-1' } }));
  });

  it('lets Delete be pressed once the league is inactivated, with no reload', async () => {
    inactivateLeagueMock.mockResolvedValue({ data: { league: INACTIVE } });
    await renderZone();
    expect(screen.getByTestId('league-delete')).toHaveAttribute('aria-disabled', 'true');
    getLeagueSettingsMock.mockResolvedValue(apiSuccess({ commissioners: [], favoriteSportLeagueIds: [], deleteRefusal: null }));

    fireEvent.click(screen.getByTestId('league-inactivate'));
    fireEvent.click(screen.getByTestId('league-inactivate-confirm'));

    await waitFor(() => expect(screen.getByTestId('league-delete')).not.toHaveAttribute('aria-disabled'));
  });

  it('holds Delete again once the league is activated, with no reload', async () => {
    activateLeagueMock.mockResolvedValue({ data: { league: ACTIVE } });
    await renderZone(INACTIVE);
    expect(screen.getByTestId('league-delete')).not.toHaveAttribute('aria-disabled');
    getLeagueSettingsMock.mockResolvedValue(apiSuccess({ commissioners: [], favoriteSportLeagueIds: [], deleteRefusal: LeagueDeleteRefusal.LEAGUE_ACTIVE }));

    fireEvent.click(screen.getByTestId('league-activate'));

    await waitFor(() => expect(screen.getByTestId('league-delete')).toHaveAttribute('aria-disabled', 'true'));
    expect(screen.getByTestId('league-delete')).toHaveAccessibleDescription('Inactivate the league first.');
  });

  it('shows a refused inactivation in the dialog, which Escape then closes', async () => {
    inactivateLeagueMock.mockResolvedValue(REFUSED);
    await renderZone();

    fireEvent.click(screen.getByTestId('league-inactivate'));
    fireEvent.click(screen.getByTestId('league-inactivate-confirm'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await pressEscape();

    await waitFor(() => expect(screen.queryByTestId('league-inactivate-dialog')).not.toBeInTheDocument());
  });

  it('keeps the inactivate dialog open on Escape while it is still inactivating', async () => {
    inactivateLeagueMock.mockReturnValue(new Promise(() => undefined));
    await renderZone();

    fireEvent.click(screen.getByTestId('league-inactivate'));
    fireEvent.click(screen.getByTestId('league-inactivate-confirm'));
    await waitFor(() => expect(screen.getByTestId('league-inactivate-confirm')).toHaveAttribute('aria-busy', 'true'));
    await pressEscape();

    expect(screen.getByTestId('league-inactivate-dialog')).toBeInTheDocument();
  });

  it('activates an inactive league again, and says a refusal in the app-level message until dismissed', async () => {
    activateLeagueMock.mockResolvedValueOnce(REFUSED).mockResolvedValueOnce({ data: { league: ACTIVE } });
    await renderZone(INACTIVE);

    fireEvent.click(screen.getByTestId('league-activate'));
    fireEvent.click(await screen.findByRole('button', { name: 'Dismiss' }));
    fireEvent.click(screen.getByTestId('league-activate'));

    await waitFor(() => expect(activateLeagueMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Big Dawgs is active again');
  });
});

describe('LeagueDangerZone delete', () => {
  it('keeps Delete off for an active league and says to inactivate it first', async () => {
    await renderZone();

    expect(screen.getByTestId('league-delete')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('league-delete')).toHaveAccessibleDescription('Inactivate the league first.');
    fireEvent.click(screen.getByTestId('league-delete'));
    expect(screen.queryByTestId('league-delete-dialog')).not.toBeInTheDocument();
  });

  it('goes by the API\'s refusal and not by the league\'s status: with none, Delete asks', async () => {
    await renderZone(ACTIVE, null);

    expect(screen.getByTestId('league-delete')).not.toHaveAttribute('aria-disabled');
    fireEvent.click(screen.getByTestId('league-delete'));
    expect(await screen.findByTestId('league-delete-dialog')).toBeInTheDocument();
  });

  it('deletes an inactive league once its code is typed back, then sends a member to the welcome page', async () => {
    deleteLeagueMock.mockResolvedValue({ data: { success: true } });
    // The welcome page lands a member on a league their list offers, so it opens only once the list is read again.
    let answerList: (answer: unknown) => void = () => undefined;
    listLeaguesMock.mockReturnValue(new Promise((resolve) => { answerList = resolve; }));
    await renderZone(INACTIVE);

    fireEvent.click(screen.getByTestId('league-delete'));
    expect(screen.getByTestId('league-delete-confirm')).toBeDisabled();
    fireEvent.change(screen.getByTestId('league-delete-typed'), { target: { value: ' bigdawgs ' } });
    fireEvent.click(screen.getByTestId('league-delete-confirm'));

    expect(await screen.findByTestId('app-toast')).toHaveTextContent('Big Dawgs deleted');
    await waitFor(() => expect(listLeaguesMock).toHaveBeenCalled());
    expect(screen.queryByText('Welcome page')).not.toBeInTheDocument();
    answerList(apiSuccess(listLeaguesData([])));
    expect(await screen.findByText('Welcome page')).toBeInTheDocument();
    expect(deleteLeagueMock).toHaveBeenCalledWith(expect.objectContaining({ body: { leagueCode: 'BIGDAWGS' } }));
  });

  it('sends a root admin back to the customer leagues list after a delete', async () => {
    authState.isRootAdmin = true;
    deleteLeagueMock.mockResolvedValue({ data: { success: true } });
    await renderZone(INACTIVE);

    fireEvent.click(screen.getByTestId('league-delete'));
    fireEvent.change(screen.getByTestId('league-delete-typed'), { target: { value: 'BIGDAWGS' } });
    fireEvent.click(screen.getByTestId('league-delete-confirm'));

    expect(await screen.findByText('Customer leagues')).toBeInTheDocument();
  });

  it('shows a refused delete in the dialog, and forgets the typed code and the refusal when closed', async () => {
    deleteLeagueMock.mockResolvedValue(REFUSED);
    await renderZone(INACTIVE);

    fireEvent.click(screen.getByTestId('league-delete'));
    fireEvent.change(screen.getByTestId('league-delete-typed'), { target: { value: 'BIGDAWGS' } });
    fireEvent.click(screen.getByTestId('league-delete-confirm'));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await pressEscape();
    await waitFor(() => expect(screen.queryByTestId('league-delete-dialog')).not.toBeInTheDocument());

    fireEvent.click(screen.getByTestId('league-delete'));
    expect(screen.getByTestId('league-delete-typed')).toHaveValue('');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the delete dialog open on Escape while it is still deleting', async () => {
    deleteLeagueMock.mockReturnValue(new Promise(() => undefined));
    await renderZone(INACTIVE);

    fireEvent.click(screen.getByTestId('league-delete'));
    fireEvent.change(screen.getByTestId('league-delete-typed'), { target: { value: 'BIGDAWGS' } });
    fireEvent.click(screen.getByTestId('league-delete-confirm'));
    await waitFor(() => expect(screen.getByTestId('league-delete-confirm')).toHaveAttribute('aria-busy', 'true'));
    await pressEscape();

    expect(screen.getByTestId('league-delete-dialog')).toBeInTheDocument();
  });
});
