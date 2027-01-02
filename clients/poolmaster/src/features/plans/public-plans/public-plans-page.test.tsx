import { displayString } from '@poolmaster/contract/display-strings';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LeaguePlan, PlanFeature } from '@poolmaster/contract';
import { apiSuccess, buildLeague, buildLeagueMembership, listLeaguesData } from '@/features/leagues/test/fixtures';
import { bindApiMocks } from '@/test/msw-api';
import { PublicPlansPage } from './public-plans-page';
import { buildPlanEntitlements, buildPlanListResponse } from '../test/fixtures';

const { authState, listLeaguePlansMock, listLeaguesMock } = vi.hoisted(() => ({
  authState: { isAuthenticated: false, isLoading: false, isRootAdmin: false, user: null },
  listLeaguePlansMock: vi.fn(),
  listLeaguesMock: vi.fn(),
}));

bindApiMocks({ listLeaguePlans: listLeaguePlansMock, listLeagues: listLeaguesMock });

vi.mock('@/features/auth/auth-context', () => ({ useAuth: () => authState }));

const FREE_FEATURES = [
  PlanFeature.EMAIL_CONTEST_OPENED,
  PlanFeature.EMAIL_CONTEST_RESULTS,
];
const PREMIUM_FEATURES: PlanFeature[] = [
  PlanFeature.EMAIL_CONTEST_ENTRY_REMINDER,
  PlanFeature.EMAIL_CONTEST_STARTED_SUMMARY,
  PlanFeature.EMAIL_CONTEST_STANDINGS,
  PlanFeature.ALL_TIME_SUMMARY,
  PlanFeature.RECORD_BOOK,
];
const PRO_FEATURES = Object.values(PlanFeature).filter((feature) => !PREMIUM_FEATURES.includes(feature));

const PLANS = [
  buildPlanEntitlements({ plan: LeaguePlan.FREE, caps: { ENTRIES_PER_CONTEST: 20, SPORTS_LEAGUES_PER_YEAR: 5 }, features: FREE_FEATURES, commissionerSelectable: true }),
  buildPlanEntitlements({ plan: LeaguePlan.PRO, caps: { ENTRIES_PER_CONTEST: 50, SPORTS_LEAGUES_PER_YEAR: 15 }, features: PRO_FEATURES, commissionerSelectable: true }),
  buildPlanEntitlements({ plan: LeaguePlan.PREMIUM, caps: { ENTRIES_PER_CONTEST: 100, SPORTS_LEAGUES_PER_YEAR: 30 }, features: [...PRO_FEATURES, ...PREMIUM_FEATURES], commissionerSelectable: true }),
  buildPlanEntitlements({ caps: { ENTRIES_PER_CONTEST: 500, SPORTS_LEAGUES_PER_YEAR: 50 } }),
];

/** What the address the viewer went to was told: sign-up opens on its register form by `authMode`. */
function StateProbe() {
  return <p data-testid="location-state">{JSON.stringify(useLocation().state)}</p>;
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/plans']}>
        <PublicPlansPage />
        <StateProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('PublicPlansPage', () => {
  beforeEach(() => {
    authState.isAuthenticated = false;
    listLeaguePlansMock.mockResolvedValue(apiSuccess(buildPlanListResponse(PLANS)));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('shows a visitor all four plans with the caps from the plan settings, every one free for now, and the Premium preview every new league gets in the fact line', async () => {
    renderPage();

    const free = within(await screen.findByTestId('plan-card-FREE'));
    expect(free.getByTestId('plan-card-FREE-price')).toHaveTextContent(/^\$0$/);
    expect(free.getByTestId('plan-card-FREE-highlights')).toHaveTextContent('Up to 20 entries per contest');
    for (const plan of [LeaguePlan.PRO, LeaguePlan.PREMIUM, LeaguePlan.PLATINUM]) {
      expect(screen.getByTestId(`plan-card-${plan}-price`)).toHaveTextContent('Freefor now');
    }
    const pro = within(screen.getByTestId('plan-card-PRO'));
    expect(pro.getByText('Everything in Free, plus')).toBeInTheDocument();
    expect(pro.getByTestId('plan-card-PRO-highlights')).toHaveTextContent('6 more emails');
    expect(screen.getByTestId('plan-card-PREMIUM-highlights')).toHaveTextContent('All years');
    expect(screen.getByTestId('public-plans-page-header')).toHaveTextContent(`Premium free for 6 months${displayString('page.plans.publicPlansEveryPlan')}`);
    expect(listLeaguesMock).not.toHaveBeenCalled();
  });

  it('tints the comparison column of the plan new leagues are gifted, and no other', async () => {
    renderPage();

    expect(await screen.findByTestId('plan-comparison-column-PREMIUM')).toHaveAttribute('data-highlighted', 'true');
    for (const plan of [LeaguePlan.FREE, LeaguePlan.PRO, LeaguePlan.PLATINUM]) {
      expect(screen.getByTestId(`plan-comparison-column-${plan}`)).not.toHaveAttribute('data-highlighted');
    }
  });

  it('moves the tint to whichever plan the preview gives', async () => {
    listLeaguePlansMock.mockResolvedValue(apiSuccess(buildPlanListResponse(PLANS, { previewPlan: LeaguePlan.PRO, previewPeriodMonths: 3 })));

    renderPage();

    expect(await screen.findByTestId('plan-comparison-column-PRO')).toHaveAttribute('data-highlighted', 'true');
    // The one tinted column runs down every row: Pro is the second plan.
    expect(within(screen.getByTestId('plan-comparison-row-ENTRIES_PER_CONTEST')).getAllByRole('cell').map((cell) => cell.hasAttribute('data-highlighted'))).toEqual([false, true, false, false]);
    expect(within(screen.getByTestId('plan-comparison-row-contest-types')).getAllByRole('cell').map((cell) => cell.hasAttribute('data-highlighted'))).toEqual([false, true, false, false]);
    expect(screen.getByTestId('plan-comparison-column-PREMIUM')).not.toHaveAttribute('data-highlighted');
    expect(screen.getByTestId('public-plans-page-header')).toHaveTextContent('Pro free for 3 monthsEvery plan');
  });

  it('shows no offer and tints no column while no preview is offered, keeping Start free and the fact line', async () => {
    listLeaguePlansMock.mockResolvedValue(apiSuccess(buildPlanListResponse(PLANS, { previewPlan: null })));

    renderPage();

    await screen.findByTestId('plan-comparison-table');
    expect(screen.getByTestId('public-plans-page-header')).not.toHaveTextContent(/free for/);
    expect(screen.getByTestId('public-plans-page-header')).toHaveTextContent(displayString('page.plans.publicPlansEveryPlan'));
    expect(screen.getByTestId('public-plans-start')).toHaveTextContent('Start free');
    for (const plan of Object.values(LeaguePlan)) {
      expect(screen.getByTestId(`plan-comparison-column-${plan}`)).not.toHaveAttribute('data-highlighted');
    }
  });

  it('lists each plan\'s contest expansion prices, free while payments are off', async () => {
    renderPage();

    expect(await screen.findByTestId('plan-card-FREE-expansion'))
      .toHaveTextContent('Bigger contests: 50 entries $10 · 100 entries $20 · 200 entries $30 · 500 entries $40Expanding is free for now.');
    expect(screen.getByTestId('plan-card-PLATINUM-expansion')).toHaveTextContent('Bigger contests: 1,000 entries $30 · 2,000 entries $40');
  });

  it('lists the expansion prices without the free note once payments are on', async () => {
    listLeaguePlansMock.mockResolvedValue(apiSuccess(buildPlanListResponse(PLANS, { paymentsEnabled: true })));

    renderPage();

    expect(await screen.findByTestId('plan-card-PRO-expansion')).toHaveTextContent('Bigger contests: 100 entries $15 · 200 entries $20 · 500 entries $30');
    expect(screen.getByTestId('plan-card-PRO-expansion')).not.toHaveTextContent('free for now');
  });

  it('shows a plan not offered yet as Coming soon, with no Start free button', async () => {
    renderPage();

    expect(await screen.findByTestId('public-plans-card-PLATINUM-coming-soon')).toHaveTextContent('Coming soon');
    expect(screen.queryByTestId('public-plans-card-PLATINUM-start')).not.toBeInTheDocument();
    expect(screen.getByTestId('public-plans-card-PREMIUM-start')).toBeInTheDocument();
  });

  it('sends every Start free button to sign-up, since every new league starts free', async () => {
    renderPage();

    const start = await screen.findByTestId('public-plans-card-PREMIUM-start');
    expect(start).toHaveTextContent('Start free');
    expect(start).toHaveAttribute('href', '/');
    expect(screen.getByTestId('public-plans-start-footer')).toHaveTextContent('Start free');
    expect(within(screen.getByTestId('public-plans-cta')).getByRole('heading', { name: 'Start your league today' })).toBeInTheDocument();
  });

  it.each(['public-plans-start', 'public-plans-card-PREMIUM-start', 'public-plans-start-footer'])('opens the register form, not sign in, from %s', async (testId) => {
    renderPage();

    fireEvent.click(await screen.findByTestId(testId));
    expect(screen.getByTestId('location-state')).toHaveTextContent('{"authMode":"register"}');
  });

  it('leads a visitor with a yellow Start free, and a signed-in member with an outlined button and no second invitation to start', async () => {
    const { unmount } = renderPage();
    expect(await screen.findByTestId('public-plans-start')).toHaveAttribute('data-variant', 'primary');
    unmount();

    authState.isAuthenticated = true;
    listLeaguesMock.mockResolvedValue(apiSuccess(listLeaguesData([buildLeague()], [buildLeagueMembership()])));
    renderPage();

    await screen.findByTestId('plan-cards');
    expect(screen.getByTestId('public-plans-start')).toHaveAttribute('data-variant', 'secondary');
    expect(screen.queryByTestId('public-plans-cta')).not.toBeInTheDocument();
    expect(screen.queryByText('Start your league today')).not.toBeInTheDocument();
  });

  it('starts the comparison with the eleven emails folded to a count per plan, and opens them on a tap, the reminder sent by hand on a lower plan than the automatic ones', async () => {
    renderPage();
    const emails = within(await screen.findByTestId('plan-comparison-section-EMAILS'));

    expect(emails.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['2 of 11', '8 of 11', '11 of 11', '11 of 11']);
    expect(emails.queryByTestId('plan-comparison-row-EMAIL_CONTEST_ENTRY_REMINDER')).not.toBeInTheDocument();

    fireEvent.click(emails.getByTestId('plan-comparison-toggle-EMAILS'));

    const reminder = within(emails.getByTestId('plan-comparison-row-EMAIL_CONTEST_ENTRY_REMINDER'));
    expect(reminder.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Not included', 'Not included', 'Included', 'Included']);
    const sentByHand = within(emails.getByTestId('plan-comparison-row-EMAIL_CONTEST_ENTRY_REMINDER_SEND'));
    expect(sentByHand.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Not included', 'Included', 'Included', 'Included']);
  });

  it('keeps each row\'s description behind a (?) on its name, not under it', async () => {
    renderPage();
    const entries = within(await screen.findByTestId('plan-comparison-row-ENTRIES_PER_CONTEST'));

    expect(entries.getByRole('button', { name: 'About Entries per contest' })).toBeInTheDocument();
    expect(entries.getByRole('rowheader')).toHaveTextContent(/^Entries per contest$/);
  });

  it('opens a question to its answer inside the Questions section', async () => {
    renderPage();
    const questions = within(await screen.findByRole('region', { name: 'Questions' }));

    expect(questions.queryByText(/choose its plan in league settings/)).not.toBeInTheDocument();
    fireEvent.click(questions.getByRole('button', { name: displayString('page.plans.publicPlansWhoChoosesQuestion') }));
    expect(questions.getByText(/choose its plan in league settings/)).toBeVisible();
  });

  it('sends a signed-in commissioner of one league straight to that league\'s plan page', async () => {
    authState.isAuthenticated = true;
    listLeaguesMock.mockResolvedValue(apiSuccess(listLeaguesData([buildLeague()], [buildLeagueMembership()])));

    renderPage();

    const choose = await screen.findByTestId('public-plans-card-PRO-start');
    expect(choose).toHaveTextContent('Choose for a league');
    await vi.waitFor(() => expect(choose).toHaveAttribute('href', '/league/BIGDAWGS/admin/plan'));
  });

  it('sends a signed-in member who runs no league, or several, to their leagues', async () => {
    authState.isAuthenticated = true;
    listLeaguesMock.mockResolvedValue(apiSuccess(listLeaguesData([
      buildLeague(),
      buildLeague({ id: 'league-2', leagueCode: 'SECOND' }),
    ], [buildLeagueMembership(), buildLeagueMembership({ id: 'membership-2', leagueId: 'league-2' })])));

    renderPage();

    const choose = await screen.findByTestId('public-plans-start');
    await vi.waitFor(() => expect(listLeaguesMock).toHaveBeenCalled());
    expect(choose).toHaveAttribute('href', '/welcome');
  });

  it('says the plans could not load under the page\'s own title, and shows every plan after Try again', async () => {
    listLeaguePlansMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'boom' } } });

    renderPage();

    expect(await screen.findByText("We couldn't load the plans.")).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Plans' })).toBeInTheDocument();
    expect(screen.getByTestId('public-plans-start')).toBeInTheDocument();
    expect(screen.queryByTestId('plan-cards')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await screen.findByTestId('plan-card-PLATINUM')).toBeInTheDocument();
    expect(screen.getByTestId('public-plans-compare')).toBeInTheDocument();
  });
});
