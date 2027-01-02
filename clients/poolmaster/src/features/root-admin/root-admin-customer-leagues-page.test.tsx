import { LeagueStatus } from '@poolmaster/contract';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listLeaguesOptions, type CustomerLeagueDto } from '@/lib/api';
import { Toaster } from '@/features/shared/ui';
import { bindApiMocks } from '@/test/msw-api';
import { applyTextFilter } from '@/test/data-grid-filters';
import { CUSTOMER_LEAGUE_PARAM, CUSTOMER_LEAGUES_PATH } from './manage-navigation';
import { RootAdminCustomerLeaguesPage } from './root-admin-customer-leagues-page';

// /manage/customers/leagues: every league in one list, each row opening the form that changes its
// plan or preview, and the header's Extend every running Premium preview.

const mocks = vi.hoisted(() => ({
  listCustomerLeagues: vi.fn(),
  listLeagues: vi.fn(),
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

const FAMILY = league({ id: 'league-2', leagueCode: 'FAMILY2', name: 'Family Picks', plan: 'FREE', commissioners: [], memberCount: 0, activeContestCount: 0, giftEndsAt: null });

function answersLeagues(...leagues: CustomerLeagueDto[]) {
  return { data: { leagues } };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

/** The leagues list another screen shows, such as the league switcher, which a changed plan makes stale. */
function LeaguesListProbe() {
  useQuery(listLeaguesOptions());
  return null;
}

function renderPage(entry: string = CUSTOMER_LEAGUES_PATH) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <RootAdminCustomerLeaguesPage />
        <LeaguesListProbe />
        <LocationProbe />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const rowOf = (id: string) => screen.findByTestId(`root-admin-customer-leagues-row-${id}`);

async function openLeague(id: string) {
  fireEvent.click(within(await rowOf(id)).getByRole('button', { name: 'Open details' }));
  return within(await screen.findByRole('dialog'));
}

const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
const planField = () => screen.getByRole('combobox', { name: 'Plan' });
const extendField = () => screen.getByRole('textbox', { name: /^Extend preview to, in months from today/ });

describe('RootAdminCustomerLeaguesPage', () => {
  beforeEach(() => {
    mocks.listLeagues.mockResolvedValue({ data: { leagues: [], memberships: [], commissionerLeagueIds: [] } });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('the list', () => {
    it('shows every league with its code, its plan in words, its commissioners, and its counts', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league(), FAMILY));
      renderPage();

      const office = within(await rowOf('league-1'));
      for (const shown of ['Office Pool', 'OFFICE1', 'Pro', 'Ana Diaz, Ben Ruiz', '12', '3']) {
        expect(office.getByText(shown)).toBeInTheDocument();
      }
      expect(within(await rowOf('league-2')).getByText('No active commissioner')).toBeInTheDocument();
    });

    it('finds leagues by name or by any commissioner, the second one listed included, without asking the API again', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league(), FAMILY));
      renderPage();
      await rowOf('league-1');

      applyTextFilter('root-admin-customer-leagues-filter-commissioners', 'ruiz');
      expect(screen.queryByText('Family Picks')).not.toBeInTheDocument();
      expect(screen.getByText('Office Pool')).toBeInTheDocument();

      applyTextFilter('root-admin-customer-leagues-filter-commissioners', '');
      applyTextFilter('root-admin-customer-leagues-filter-name', 'family');
      expect(screen.queryByText('Office Pool')).not.toBeInTheDocument();
      expect(screen.getByText('Family Picks')).toBeInTheDocument();
      expect(mocks.listCustomerLeagues).toHaveBeenCalledTimes(1);
    });

    it('says why when the leagues cannot load', async () => {
      mocks.listCustomerLeagues.mockResolvedValue({ error: { error: { code: 'RATE_LIMITED', kind: 'RATE_LIMIT', message: 'Too many reads; try again in a minute.' } } });
      renderPage();

      expect(await screen.findByText(/Wait a minute/)).toBeInTheDocument();
    });

    it('says the leagues could not load when no reason comes back', async () => {
      mocks.listCustomerLeagues.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPage();

      expect(await screen.findByText(/We could not load the leagues right now\./)).toBeInTheDocument();
    });

    it("opens the league itself from the row's menu", async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      renderPage();
      await rowOf('league-1');

      await userEvent.click(screen.getByRole('button', { name: 'Actions for Office Pool' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Open league' }));

      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/league/OFFICE1'));
    });
  });

  describe("a league's plan and preview", () => {
    it('opens from a link that names the league, and Cancel takes it out of the address', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league(), FAMILY));
      renderPage(`${CUSTOMER_LEAGUES_PATH}?${CUSTOMER_LEAGUE_PARAM}=league-2`);

      const dialog = within(await screen.findByRole('dialog', { name: 'Family Picks' }));
      expect(planField()).toHaveValue('FREE');
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.getByTestId('location')).toHaveTextContent(new RegExp(`^${CUSTOMER_LEAGUES_PATH}$`));
    });

    it('shows the new end of the free preview in the list once it is extended', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.updateCustomerLeaguePlan.mockImplementation(() => {
        mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league({ giftEndsAt: '2027-07-24T12:00:00.000Z' })));
        return Promise.resolve({ data: { league: {} } });
      });
      renderPage();

      expect(within(await rowOf('league-1')).getByText('Apr 24, 2027')).toBeInTheDocument();
      await openLeague('league-1');
      fireEvent.change(extendField(), { target: { value: '6' } });
      save();

      expect(await within(await rowOf('league-1')).findByText('Jul 24, 2027')).toBeInTheDocument();
    });

    it('opens nothing for a link to a league that is gone, and still lists the others', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      renderPage(`${CUSTOMER_LEAGUES_PATH}?${CUSTOMER_LEAGUE_PARAM}=deleted`);

      expect(await rowOf('league-1')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('saves a changed plan and an extension in one request, closes, and the list shows the new plan', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.updateCustomerLeaguePlan.mockImplementation(() => {
        mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league({ plan: 'PREMIUM' })));
        return Promise.resolve({ data: { league: {} } });
      });
      renderPage();

      await openLeague('league-1');
      fireEvent.change(planField(), { target: { value: 'PREMIUM' } });
      // The form takes its league from the list, and opening it reads nothing more.
      expect(mocks.listCustomerLeagues).toHaveBeenCalledTimes(1);
      fireEvent.change(extendField(), { target: { value: '6' } });
      save();

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledTimes(1);
      expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledWith(expect.objectContaining({
        path: { id: 'league-1' },
        body: { plan: 'PREMIUM', extendRenewalMonths: 6 },
      }));
      expect(await within(await rowOf('league-1')).findByText('Premium')).toBeInTheDocument();
      expect(screen.getByText('Saved')).toBeInTheDocument();
      expect(mocks.listLeagues).toHaveBeenCalledTimes(2);
    });

    it('sends only the plan when the months are left blank', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.updateCustomerLeaguePlan.mockResolvedValue({ data: { league: {} } });
      renderPage();

      await openLeague('league-1');
      fireEvent.change(planField(), { target: { value: 'FREE' } });
      save();

      await waitFor(() => expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledTimes(1));
      expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledWith(expect.objectContaining({ body: { plan: 'FREE' } }));
    });

    it('sends only the extension when the plan is unchanged, which an inactive league accepts', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league({ status: LeagueStatus.INACTIVE })));
      mocks.updateCustomerLeaguePlan.mockResolvedValue({ data: { league: {} } });
      renderPage();

      await openLeague('league-1');
      fireEvent.change(extendField(), { target: { value: '3' } });
      save();

      await waitFor(() => expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledTimes(1));
      expect(mocks.updateCustomerLeaguePlan).toHaveBeenCalledWith(expect.objectContaining({ body: { extendRenewalMonths: 3 } }));
    });

    it('sends nothing and says so under the field for more months than the API takes', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      renderPage();

      await openLeague('league-1');
      fireEvent.change(extendField(), { target: { value: '25' } });
      save();

      await waitFor(() => expect(extendField()).toBeInvalid());
      expect(mocks.updateCustomerLeaguePlan).not.toHaveBeenCalled();
    });

    it('says the league could not be saved when no reason comes back', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.updateCustomerLeaguePlan.mockRejectedValue(new TypeError('Failed to fetch'));
      renderPage();

      const dialog = await openLeague('league-1');
      fireEvent.change(planField(), { target: { value: 'FREE' } });
      save();

      expect(await dialog.findByText('We could not save this league.')).toBeInTheDocument();
    });

    it('stays open with what was chosen and the reason when the save is refused', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.updateCustomerLeaguePlan.mockResolvedValue({ error: { error: { code: 'LEAGUE_PLAN_NOT_AVAILABLE', kind: 'VALIDATION', message: 'That plan cannot be set.' } } });
      renderPage();

      const dialog = await openLeague('league-1');
      fireEvent.change(planField(), { target: { value: 'FREE' } });
      save();

      expect(await dialog.findByText(/That plan is not available yet\./)).toBeInTheDocument();
      expect(planField()).toHaveValue('FREE');
    });
  });

  describe('Extend every running Premium preview', () => {
    async function openExtend() {
      renderPage();
      await rowOf('league-1');
      fireEvent.click(screen.getByRole('button', { name: 'Extend every running Premium preview' }));
      return within(await screen.findByRole('dialog', { name: 'Extend every running Premium preview' }));
    }
    const months = () => screen.getByRole('textbox', { name: 'Months from today' });

    it.each([
      [2, 'Extended the Premium preview of 2 leagues'],
      [1, 'Extended the Premium preview of 1 league'],
      [0, 'No Premium preview needed extending'],
    ])('sends the months typed, closes, says what %i moved leagues means, and reads both league lists again', async (extendedCount, said) => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.extendRunningPlanRenewals.mockResolvedValue({ data: { extendedCount, renewsAt: '2027-10-24T12:00:00.000Z' } });
      await openExtend();

      fireEvent.change(months(), { target: { value: '6' } });
      save();

      expect(await screen.findByText(said)).toBeInTheDocument();
      expect(mocks.extendRunningPlanRenewals).toHaveBeenCalledWith(expect.objectContaining({ body: { months: 6 } }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(mocks.listCustomerLeagues).toHaveBeenCalledTimes(2));
      expect(mocks.listLeagues).toHaveBeenCalledTimes(2);
    });

    it('sends nothing until months are typed: Save stays off, and Cancel closes it', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      const dialog = await openExtend();

      save();
      fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(mocks.extendRunningPlanRenewals).not.toHaveBeenCalled();
    });

    it('says the previews could not be extended when no reason comes back', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.extendRunningPlanRenewals.mockRejectedValue(new TypeError('Failed to fetch'));
      const dialog = await openExtend();

      fireEvent.change(months(), { target: { value: '6' } });
      save();

      expect(await dialog.findByText('We could not extend the previews.')).toBeInTheDocument();
    });

    it('stays open with the reason when extending is refused', async () => {
      mocks.listCustomerLeagues.mockResolvedValue(answersLeagues(league()));
      mocks.extendRunningPlanRenewals.mockResolvedValue({ error: { error: { code: 'ROOT_ADMIN_ACCESS_REQUIRED', kind: 'NO_ACCESS', message: 'Root admin access required' } } });
      const dialog = await openExtend();

      fireEvent.change(months(), { target: { value: '6' } });
      save();

      expect(await dialog.findByRole('alert')).toBeInTheDocument();
      expect(months()).toHaveValue('6');
    });
  });
});
