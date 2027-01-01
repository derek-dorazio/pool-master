import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChampionshipYearAdminDto } from '@/lib/api';
import { displayPreferencesOf, formatDateTimeDisplay } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';

import { RootAdminChampionshipYearsPage } from './root-admin-championship-years-page';

// /manage/sports/championship-years (#2666): the global championship years, read-only, each row
// opening its view with the contests not final yet that hold it open.

const mocks = vi.hoisted(() => ({
  listPlatformChampionshipYears: vi.fn(),
}));

bindApiMocks(mocks);

const NO_PREFERENCES = displayPreferencesOf(null);
const LIVE_ID = '00000000-0000-4000-8000-0000000000b1';
const LEAGUE_ID = '00000000-0000-4000-8000-0000000000b2';

const OPEN_YEAR: ChampionshipYearAdminDto = {
  year: 2026,
  status: 'OPEN',
  settlesAt: '2027-02-16T03:00:00.000Z',
  settledAt: null,
  waitingOn: [{ contestId: LIVE_ID, name: 'Super Bowl pool', status: 'ACTIVE', leagueId: LEAGUE_ID, leagueName: 'Office League' }],
};

const SETTLED_YEAR: ChampionshipYearAdminDto = {
  year: 2025,
  status: 'SETTLED',
  settlesAt: '2026-02-11T03:00:00.000Z',
  settledAt: '2026-02-11T04:00:00.000Z',
  waitingOn: [],
};

function renderPage(address = '/manage/sports/championship-years') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[address]}>
        <RootAdminChampionshipYearsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('RootAdminChampionshipYearsPage', () => {
  afterEach(() => vi.clearAllMocks());

  it('lists each year with its status and how many contests are not final, titled Championship years', async () => {
    mocks.listPlatformChampionshipYears.mockResolvedValue({ data: { championshipYears: [OPEN_YEAR, SETTLED_YEAR] } });
    renderPage();

    const open = await screen.findByTestId('root-admin-championship-years-row-2026');
    expect(within(open).getByText('In progress')).toBeInTheDocument();
    expect(within(open).getByText('1')).toBeInTheDocument();
    const settled = screen.getByTestId('root-admin-championship-years-row-2025');
    expect(within(settled).getByText('Final')).toBeInTheDocument();
    expect(within(settled).getByText('0')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Championship years' })).toBeInTheDocument();
  });

  it('opens an in-progress year to read only, listing each contest not final with its league and status, and Escape closes it', async () => {
    mocks.listPlatformChampionshipYears.mockResolvedValue({ data: { championshipYears: [OPEN_YEAR] } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-championship-years-row-2026'));
    const dialog = await screen.findByTestId('root-admin-championship-year-dialog');
    expect(dialog).toHaveTextContent('Championship year 2026');
    expect(within(dialog).getByText('In progress')).toBeInTheDocument();
    expect(within(dialog).getByText('Not yet')).toBeInTheDocument();
    const waiting = within(dialog).getByTestId(`root-admin-championship-year-dialog-waiting-${LIVE_ID}`);
    expect(waiting).toHaveTextContent('Super Bowl pool');
    expect(waiting).toHaveTextContent('Office League');
    expect(waiting).toHaveTextContent('Live');
    expect(within(dialog).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('root-admin-championship-year-dialog')).not.toBeInTheDocument());
  });

  it('shows a year whose settle date is not known yet as such, with no contest list once nothing holds it open', async () => {
    mocks.listPlatformChampionshipYears.mockResolvedValue({ data: { championshipYears: [{ ...OPEN_YEAR, settlesAt: null, waitingOn: [] }] } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-championship-years-row-2026'));
    const dialog = await screen.findByTestId('root-admin-championship-year-dialog');
    expect(within(dialog).getByText('Not known yet')).toBeInTheDocument();
    expect(within(dialog).queryByTestId('root-admin-championship-year-dialog-waiting')).not.toBeInTheDocument();
  });

  it('shows when a settled year settles and was settled, in the list and in its dialog', async () => {
    mocks.listPlatformChampionshipYears.mockResolvedValue({ data: { championshipYears: [SETTLED_YEAR] } });
    renderPage();

    const row = await screen.findByTestId('root-admin-championship-years-row-2025');
    expect(row).toHaveTextContent(/Feb 1[01], 2026.*Feb 1[01], 2026/);
    await userEvent.click(row);
    const dialog = await screen.findByTestId('root-admin-championship-year-dialog');
    expect(within(dialog).getByText(formatDateTimeDisplay(SETTLED_YEAR.settlesAt, NO_PREFERENCES))).toBeInTheDocument();
    expect(within(dialog).getByText(formatDateTimeDisplay(SETTLED_YEAR.settledAt, NO_PREFERENCES))).toBeInTheDocument();
  });

  it('opens the year a link names', async () => {
    mocks.listPlatformChampionshipYears.mockResolvedValue({ data: { championshipYears: [OPEN_YEAR, SETTLED_YEAR] } });
    renderPage('/manage/sports/championship-years?platformChampionshipYears-row=2025');

    expect(await screen.findByTestId('root-admin-championship-year-dialog')).toHaveTextContent('Championship year 2025');
  });

  it('opens nothing for a link to a year that is not there', async () => {
    mocks.listPlatformChampionshipYears.mockResolvedValue({ data: { championshipYears: [OPEN_YEAR] } });
    renderPage('/manage/sports/championship-years?platformChampionshipYears-row=1999');
    await screen.findByTestId('root-admin-championship-years-row-2026');
    expect(screen.queryByTestId('root-admin-championship-year-dialog')).not.toBeInTheDocument();
  });

  it('says the years could not be loaded when the request fails', async () => {
    mocks.listPlatformChampionshipYears.mockResolvedValue({ error: { message: 'boom' } });
    renderPage();

    expect(await screen.findByText(/could not load the championship years/)).toBeInTheDocument();
  });
});
