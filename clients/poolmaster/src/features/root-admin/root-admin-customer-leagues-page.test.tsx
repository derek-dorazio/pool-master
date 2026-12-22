import { LeagueStatus } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CustomerLeagueDto } from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { applyTextFilter } from '@/test/data-grid-filters';
import { RootAdminCustomerLeaguesPage } from './root-admin-customer-leagues-page';

// /manage/customers/leagues: every league in one grid, each opening its view-then-Edit dialog,
// and the header's Extend every running Premium preview.

const mocks = vi.hoisted(() => ({
  listCustomerLeagues: vi.fn(),
  updateCustomerLeaguePlan: vi.fn(),
  extendRunningPlanRenewals: vi.fn(),
}));

bindApiMocks(mocks);

function league(overrides: Partial<CustomerLeagueDto> = {}): CustomerLeagueDto {
  return {
    id: 'league-1',
    leagueCode: 'OFFICE1',
    name: 'Office Pool',
    status: LeagueStatus.ACTIVE,
    plan: 'PRO',
    commissioners: [{ id: 'user-1', name: 'Ana Diaz' }, { id: 'user-2', name: 'Ben Ruiz' }],
    memberCount: 12,
    activeContestCount: 3,
    giftEndsAt: '2027-04-24T12:00:00.000Z',
    createdAt: '2026-01-02T00:00:00.000Z',
    ...overrides,
  };
}

const LEAGUES = [
  league(),
  league({ id: 'league-2', leagueCode: 'FAMILY2', name: 'Family Picks', plan: 'FREE', commissioners: [], memberCount: 0, activeContestCount: 0, giftEndsAt: null }),
];

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderPage(entry = '/manage/customers/leagues') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <RootAdminCustomerLeaguesPage />
        <LocationProbe />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openLeague(id: string) {
  fireEvent.click(within(await screen.findByTestId(`root-admin-customer-league-${id}`)).getByRole('button', { name: 'Open details' }));
  return screen.findByTestId('root-admin-customer-league-dialog');
}

describe('RootAdminCustomerLeaguesPage', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('lists every league with its code, plan, members, active contests and preview end, under the Customers tabs with Leagues lit', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    renderPage();

    const office = within(await screen.findByTestId('root-admin-customer-league-league-1'));
    expect(office.getByText('Office Pool')).toBeInTheDocument();
    expect(office.getByText('OFFICE1')).toBeInTheDocument();
    expect(office.getByText('Pro')).toBeInTheDocument();
    expect(office.getByText('12')).toBeInTheDocument();
    expect(office.getByText('3')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: /Preview ends/ })).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-customers-tab-leagues')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByTestId('root-admin-customers-tab-users')).toHaveAttribute('href', '/manage/customers/users');
  });

  it('filters the loaded leagues in the grid, without asking the server again', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    renderPage();
    await screen.findByTestId('root-admin-customer-league-league-1');

    applyTextFilter('root-admin-customer-leagues-filter-name', 'family');

    expect(screen.queryByTestId('root-admin-customer-league-league-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-customer-league-league-2')).toBeInTheDocument();
    expect(mocks.listCustomerLeagues).toHaveBeenCalledTimes(1);
  });

  it('filters the leagues by any commissioner\'s name, the second one listed included', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    renderPage();
    await screen.findByTestId('root-admin-customer-league-league-1');

    applyTextFilter('root-admin-customer-leagues-filter-commissioners', 'ruiz');

    expect(screen.getByTestId('root-admin-customer-league-league-1')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-customer-league-league-2')).not.toBeInTheDocument();
  });

  it('says why when the leagues cannot load', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ error: { error: { code: 'RATE_LIMITED', message: 'Too many reads; try again in a minute.' } } });
    renderPage();

    expect(await screen.findByText('Too many requests. Wait a minute and try again.')).toBeInTheDocument();
  });

  it('opens a league in view mode with its Details (both commissioners listed), an Actions row opening the league, and Close and Edit', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    renderPage();

    const dialog = within(await openLeague('league-1'));
    const details = within(screen.getByTestId('root-admin-customer-league-dialog-details'));
    expect(details.getByTestId('root-admin-customer-league-dialog-code')).toHaveTextContent('OFFICE1');
    expect(details.getByTestId('root-admin-customer-league-dialog-plan')).toHaveTextContent('Pro');
    expect(details.getByTestId('root-admin-customer-league-dialog-commissioners')).toHaveTextContent('Ana Diaz, Ben Ruiz');
    expect(details.getByTestId('root-admin-customer-league-dialog-members')).toHaveTextContent('12');
    expect(details.getByTestId('root-admin-customer-league-dialog-active-contests')).toHaveTextContent('3');
    expect(details.getByTestId('root-admin-customer-league-dialog-preview')).toHaveTextContent('Ends');
    const actions = within(screen.getByTestId('root-admin-customer-league-dialog-actions'));
    expect(actions.getByTestId('root-admin-customer-league-dialog-open-league')).toHaveAttribute('href', '/league/OFFICE1');
    expect(dialog.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(dialog.getByTestId('root-admin-customer-league-dialog-edit')).toBeInTheDocument();
  });

  it('says no active commissioner in the grid row and the dialog, and no preview, for a league without an active commissioner or a running preview', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    renderPage();

    expect(within(await screen.findByTestId('root-admin-customer-league-league-2')).getByText('No active commissioner')).toBeInTheDocument();
    await openLeague('league-2');
    expect(screen.getByTestId('root-admin-customer-league-dialog-commissioners')).toHaveTextContent('No active commissioner');
    expect(screen.getByTestId('root-admin-customer-league-dialog-preview')).toHaveTextContent('None');
  });

  it('saves a changed plan and a picked preview extension in one request, then returns to view mode and reloads the leagues', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    mocks.updateCustomerLeaguePlan.mockResolvedValue({ data: { league: {} } });
    renderPage();

    await openLeague('league-1');
    fireEvent.click(screen.getByTestId('root-admin-customer-league-dialog-edit'));
    fireEvent.change(screen.getByTestId('root-admin-customer-league-dialog-plan-input'), { target: { value: 'PREMIUM' } });
    fireEvent.change(screen.getByTestId('root-admin-customer-league-dialog-extend-input'), { target: { value: '6' } });
    await waitFor(() => expect(screen.getByTestId('root-admin-customer-league-dialog-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('root-admin-customer-league-dialog-save'));

    await waitFor(() => expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledWith(expect.objectContaining({
      path: { id: 'league-1' },
      body: { plan: 'PREMIUM', extendRenewalMonths: 6 },
    })));
    expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('root-admin-customer-league-dialog-edit')).toBeInTheDocument();
    await waitFor(() => expect(mocks.listCustomerLeagues).toHaveBeenCalledTimes(2));
  });

  it('sends only the plan when no extension is picked, and keeps a refused save in the form with its reason', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    mocks.updateCustomerLeaguePlan.mockResolvedValue({ error: { error: { code: 'LEAGUE_PLAN_NOT_AVAILABLE', message: 'That plan cannot be set.' } } });
    renderPage();

    await openLeague('league-1');
    fireEvent.click(screen.getByTestId('root-admin-customer-league-dialog-edit'));
    fireEvent.change(screen.getByTestId('root-admin-customer-league-dialog-plan-input'), { target: { value: 'FREE' } });
    await waitFor(() => expect(screen.getByTestId('root-admin-customer-league-dialog-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('root-admin-customer-league-dialog-save'));

    expect(await screen.findByText(/That plan is not available yet\./)).toBeInTheDocument();
    expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledWith(expect.objectContaining({ body: { plan: 'FREE' } }));
    expect(screen.getByTestId('root-admin-customer-league-dialog-save')).toBeInTheDocument();
  });

  it('sends only the preview extension when the plan is unchanged, and reports a refused save with no half-saved message', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    mocks.updateCustomerLeaguePlan.mockResolvedValue({ error: { error: { code: 'LEAGUE_NOT_FOUND', message: 'League was not found.' } } });
    renderPage();

    await openLeague('league-1');
    fireEvent.click(screen.getByTestId('root-admin-customer-league-dialog-edit'));
    fireEvent.change(screen.getByTestId('root-admin-customer-league-dialog-extend-input'), { target: { value: '3' } });
    await waitFor(() => expect(screen.getByTestId('root-admin-customer-league-dialog-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('root-admin-customer-league-dialog-save'));

    expect(await screen.findByTestId('root-admin-customer-league-dialog-save')).toBeInTheDocument();
    await waitFor(() => expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledWith(expect.objectContaining({ body: { extendRenewalMonths: 3 } })));
    expect(screen.queryByText(/Saved the plan/)).not.toBeInTheDocument();
  });

  it('opens the league named in the address, and Close drops it from the address', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    renderPage('/manage/customers/leagues?league=league-2');

    const dialog = within(await screen.findByTestId('root-admin-customer-league-dialog'));
    expect(screen.getByTestId('root-admin-customer-league-dialog-code')).toHaveTextContent('FAMILY2');
    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-customer-league-dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/manage\/customers\/leagues$/);
  });

  it('cancels an edit back to the view, unsaved, and Close closes the dialog', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    renderPage();

    const dialog = within(await openLeague('league-1'));
    fireEvent.click(screen.getByTestId('root-admin-customer-league-dialog-edit'));
    fireEvent.change(screen.getByTestId('root-admin-customer-league-dialog-plan-input'), { target: { value: 'FREE' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByTestId('root-admin-customer-league-dialog-plan')).toHaveTextContent('Pro');
    expect(mocks.updateCustomerLeaguePlan).not.toHaveBeenCalled();

    fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-customer-league-dialog')).not.toBeInTheDocument());
  });

  it('extends every running preview by the months confirmed in the header dialog, says how many leagues moved, and reloads the leagues', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    mocks.extendRunningPlanRenewals.mockResolvedValue({ data: { extendedCount: 2, renewsAt: '2027-10-24T12:00:00.000Z' } });
    renderPage();
    await screen.findByTestId('root-admin-customer-league-league-1');

    fireEvent.click(screen.getByTestId('root-admin-customers-extend-previews-open'));
    expect(await screen.findByTestId('root-admin-customers-extend-previews-dialog')).toBeInTheDocument();
    expect(mocks.extendRunningPlanRenewals).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId('root-admin-customers-extend-previews-months'), { target: { value: '6' } });
    fireEvent.click(screen.getByTestId('root-admin-customers-extend-previews-submit'));

    expect(await screen.findByText(/2 leagues now have a Premium preview ending on/)).toBeInTheDocument();
    expect(mocks.extendRunningPlanRenewals).toHaveBeenCalledWith(expect.objectContaining({ body: { months: 6 } }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-customers-extend-previews-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(mocks.listCustomerLeagues).toHaveBeenCalledTimes(2));
  });

  it('says one league, not one leagues, when a single running preview moved', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    mocks.extendRunningPlanRenewals.mockResolvedValue({ data: { extendedCount: 1, renewsAt: '2027-10-24T12:00:00.000Z' } });
    renderPage();
    await screen.findByTestId('root-admin-customer-league-league-1');

    fireEvent.click(screen.getByTestId('root-admin-customers-extend-previews-open'));
    fireEvent.click(await screen.findByTestId('root-admin-customers-extend-previews-submit'));

    expect(await screen.findByText(/^1 league now have a Premium preview ending on/)).toBeInTheDocument();
  });

  it('keeps the extend dialog open with the reason when extending is refused, and Cancel closes it unsent', async () => {
    mocks.listCustomerLeagues.mockResolvedValue({ data: { leagues: LEAGUES } });
    mocks.extendRunningPlanRenewals.mockResolvedValue({ error: { error: { code: 'ROOT_ADMIN_ACCESS_REQUIRED', message: 'Root admin access required' } } });
    renderPage();
    await screen.findByTestId('root-admin-customer-league-league-1');

    fireEvent.click(screen.getByTestId('root-admin-customers-extend-previews-open'));
    fireEvent.click(await screen.findByTestId('root-admin-customers-extend-previews-submit'));
    expect(await screen.findByText('Root-admin access is required.')).toBeInTheDocument();
    expect(mocks.extendRunningPlanRenewals).toHaveBeenCalledWith(expect.objectContaining({ body: { months: 1 } }));

    fireEvent.click(within(screen.getByTestId('root-admin-customers-extend-previews-dialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('root-admin-customers-extend-previews-dialog')).not.toBeInTheDocument());
  });
});
