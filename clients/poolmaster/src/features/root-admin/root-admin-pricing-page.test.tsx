import { zBillingConfig } from '@poolmaster/contract/sdk/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { dismissAllToasts, Toaster } from '@/features/shared/ui';
import type { BillingConfig, PlanConfig, SettingsGroup } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { RootAdminPricingPage } from './root-admin-pricing-page';

// /manage/pricing: the Plan prices list (a row per plan, opening its prices form), each plan's
// expansion bands, and Payments.

const mocks = vi.hoisted(() => ({
  getSettingsGroup: vi.fn(),
  updateSettingsGroup: vi.fn(),
}));

bindApiMocks(mocks);

const BILLING: BillingConfig = {
  paymentsEnabled: false,
  planPrices: {
    FREE: { yearlyCents: 0, monthlyCents: 0 },
    PRO: { yearlyCents: 4900, monthlyCents: 499 },
    PREMIUM: { yearlyCents: 9900, monthlyCents: 999 },
    PLATINUM: { yearlyCents: 19900, monthlyCents: 1999 },
  },
  expansionPrices: {
    FREE: [{ entriesPerContest: 50, priceCents: 1000 }, { entriesPerContest: 100, priceCents: 2000 }],
    PRO: [{ entriesPerContest: 100, priceCents: 1500 }, { entriesPerContest: 200, priceCents: 2000 }],
    PREMIUM: [{ entriesPerContest: 250, priceCents: 2000 }],
    PLATINUM: [],
  },
};

const PLANS: PlanConfig = {
  caps: {
    ENTRIES_PER_CONTEST: { FREE: 20, PRO: 50, PREMIUM: 100, PLATINUM: null },
    SPORTS_LEAGUES_PER_YEAR: { FREE: 5, PRO: 15, PREMIUM: 30, PLATINUM: 50 },
  },
  features: {
    EMAIL_CONTEST_OPENED: 'FREE',
    EMAIL_CONTEST_ENTRY_COMPLETED: 'PRO',
    EMAIL_CONTEST_RESULTS: 'FREE',
    EMAIL_CONTEST_STARTED_SUMMARY: 'PREMIUM',
    EMAIL_CONTEST_ENTRY_REMINDER: 'PREMIUM',
    EMAIL_CONTEST_ENTRY_REMINDER_SEND: 'PRO',
    EMAIL_CONTEST_STANDINGS: 'PREMIUM',
    EMAIL_EVENT_NOTICES: 'PRO',
    EMAIL_CONTEST_NOT_OPEN: 'PRO',
    EMAIL_YEAR_IN_REVIEW: 'PRO',
    EMAIL_LEAGUE_MEMBER_JOINED: 'PRO',
    CUP_STANDINGS: 'PRO',
    CHAMPIONSHIP: 'PRO',
    TROPHY_SHELF: 'PRO',
    CUP_SETTINGS: 'PRO',
    PAST_YEARS: 'PRO',
    ALL_TIME_SUMMARY: 'PREMIUM',
    RECORD_BOOK: 'PREMIUM',
  },
};

const SAVED_AT = '2026-11-12T15:00:00.000Z';
/** A version later than the one the page first read. */
const NEWER = '2027-01-02T10:00:00.000Z';
const BAND_CHANGED = 'That band has changed. The list shows the bands as they are now.';

function billingGroup(value: BillingConfig = BILLING, saved = true): SettingsGroup {
  return {
    key: 'BILLING_CONFIG',
    title: 'Payments',
    description: 'Whether payments are on, what each plan costs, and what expanding a contest costs on each plan.',
    source: saved ? 'stored' : 'defaults',
    updatedAt: saved ? SAVED_AT : null,
    updatedBy: saved ? { id: '00000000-0000-4000-8000-000000000001', name: 'Derek' } : null,
    value,
    defaults: BILLING,
  };
}

const PLAN_GROUP: SettingsGroup = {
  key: 'PLAN_CONFIG',
  title: 'Plans',
  description: 'What each league plan allows.',
  source: 'defaults',
  updatedAt: null,
  updatedBy: null,
  value: PLANS,
  defaults: PLANS,
};

function seed({ billing = billingGroup(), plansFail = false }: { billing?: SettingsGroup; plansFail?: boolean } = {}) {
  mocks.getSettingsGroup.mockImplementation(({ path }: { path: { key: string } }) => {
    if (path.key === 'BILLING_CONFIG') return Promise.resolve({ data: billing });
    return Promise.resolve(plansFail
      ? { error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Plans are down.' } }, status: 500 }
      : { data: PLAN_GROUP });
  });
}

function renderPage(path = '/manage/pricing') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        <RootAdminPricingPage />
        <Toaster />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The value the one save sent. */
function savedValue(call = 0): BillingConfig {
  return z.object({ body: z.object({ value: zBillingConfig }) }).parse(mocks.updateSettingsGroup.mock.calls[call]?.[0]).body.value;
}

function expectedVersion(call = 0) {
  return z.object({ body: z.object({ expectedUpdatedAt: z.string().nullable() }) }).parse(mocks.updateSettingsGroup.mock.calls[call]?.[0]).body.expectedUpdatedAt;
}

function savesAnswer() {
  mocks.updateSettingsGroup.mockImplementation(({ body }: { body: { value: BillingConfig } }) => Promise.resolve({ data: billingGroup(body.value) }));
}

async function openPrice(plan: string) {
  await userEvent.click(await screen.findByTestId(`root-admin-plan-prices-row-${plan}`));
  await screen.findByTestId('root-admin-plan-price-dialog');
}

async function type(testId: string, value: string) {
  const input = screen.getByTestId(testId);
  await userEvent.clear(input);
  if (value !== '') await userEvent.type(input, value);
}

const BAND = 'root-admin-expansion-band';
const NEWER_AT = '2026-11-20T09:00:00.000Z';
const CONFLICT = 'Someone else saved these settings first, so yours were not saved. Close this and open it again to see theirs.';

/** Refuses every save as overtaken, and has the re-read that follows answer the newer version. */
function someoneElseSaved() {
  mocks.updateSettingsGroup.mockResolvedValue({ error: { error: { code: 'SETTINGS_CONFLICT', kind: 'CONFLICT', message: 'Saved since.' } }, status: 409 });
  seed({ billing: { ...billingGroup(), updatedAt: NEWER_AT } });
}

/** Saves, is refused, waits for the newer version to be read, and saves again from the same form. */
async function saveTwiceAgainstANewerVersion(form: string) {
  const reads = mocks.getSettingsGroup.mock.calls.length;
  await userEvent.click(screen.getByTestId(`${form}-save`));
  expect(await within(screen.getByTestId(`${form}-dialog`)).findByText(CONFLICT)).toBeInTheDocument();
  await waitFor(() => expect(mocks.getSettingsGroup.mock.calls.length).toBeGreaterThan(reads));
  await userEvent.click(screen.getByTestId(`${form}-save`));
  await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(2));
}

describe('RootAdminPricingPage', () => {
  afterEach(() => {
    mocks.getSettingsGroup.mockReset();
    dismissAllToasts();
    mocks.updateSettingsGroup.mockReset();
  });

  it('lists a row per plan, lowest first, with its yearly and monthly price and the entries it includes, Unlimited as a word', async () => {
    seed();
    renderPage();

    const pro = within(await screen.findByTestId('root-admin-plan-prices-row-PRO'));
    expect(pro.getByText('$49')).toBeInTheDocument();
    expect(pro.getByText('$4.99')).toBeInTheDocument();
    expect(pro.getByText('50')).toBeInTheDocument();
    expect(within(screen.getByTestId('root-admin-plan-prices-row-PLATINUM')).getByText('Unlimited')).toBeInTheDocument();
    const order = screen.getAllByTestId(/^root-admin-plan-prices-row-[A-Z]+$/).map((row) => row.getAttribute('data-testid'));
    expect(order).toEqual(['FREE', 'PRO', 'PREMIUM', 'PLATINUM'].map((plan) => `root-admin-plan-prices-row-${plan}`));
  });

  it('says why when the plans cannot be read, instead of a list without entries', async () => {
    seed({ plansFail: true });
    renderPage();

    expect(await screen.findByTestId('root-admin-plan-prices-plans-state-error')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-plan-prices-table')).not.toBeInTheDocument();
  });

  it('shows each plan\'s bands as rows, and says a plan with none has no expansions while still offering Add band', async () => {
    seed();
    renderPage();

    expect(await screen.findByTestId('root-admin-bands-PRO-100')).toHaveTextContent('Up to 100 entries');
    expect(screen.getByTestId('root-admin-bands-PRO-100')).toHaveTextContent('$15');
    expect(screen.getByTestId('root-admin-bands-PLATINUM-empty')).toHaveTextContent('No expansions on this plan.');
    expect(screen.getByTestId('root-admin-bands-PLATINUM-add')).toBeInTheDocument();
  });

  it('opens nothing for a link naming a plan that does not exist', async () => {
    seed();
    renderPage('/manage/pricing?planPrices-row=NOT_A_PLAN');

    await screen.findByTestId('root-admin-plan-prices-row-PRO');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('saves a plan\'s changed prices in cents, with only that plan changed and the version the form opened on', async () => {
    seed();
    savesAnswer();
    renderPage();

    await openPrice('PRO');
    expect(screen.getByTestId('root-admin-plan-price-yearlyCents')).toHaveValue('49.00');
    await type('root-admin-plan-price-yearlyCents', '59.50');
    await type('root-admin-plan-price-monthlyCents', '6');
    await userEvent.click(screen.getByTestId('root-admin-plan-price-save'));

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1));
    expect(savedValue()).toEqual({ ...BILLING, planPrices: { ...BILLING.planPrices, PRO: { yearlyCents: 5950, monthlyCents: 600 } } });
    expect(expectedVersion()).toBe(SAVED_AT);
  });

  it('refuses a price below zero or finer than a cent, sending nothing', async () => {
    seed();
    renderPage();

    await openPrice('PRO');
    await type('root-admin-plan-price-yearlyCents', '-1');
    await type('root-admin-plan-price-monthlyCents', '4.999');
    await userEvent.click(screen.getByTestId('root-admin-plan-price-save'));

    const dialog = within(screen.getByTestId('root-admin-plan-price-dialog'));
    expect(await dialog.findByText('Yearly must be an amount in dollars and cents, like 25.00.')).toBeInTheDocument();
    expect(dialog.getByText("Monthly can't have more than two decimal places.")).toBeInTheDocument();
    expect(mocks.updateSettingsGroup).not.toHaveBeenCalled();
  });

  it('adds a band in its place by size, in cents, with only that plan changed', async () => {
    seed();
    savesAnswer();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-add'));
    await userEvent.type(screen.getByTestId(`${BAND}-entriesPerContest`), '150');
    await userEvent.type(screen.getByTestId(`${BAND}-priceCents`), '17.5');
    await userEvent.click(screen.getByTestId(`${BAND}-save`));

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1));
    expect(savedValue().expansionPrices).toEqual({
      ...BILLING.expansionPrices,
      PRO: [{ entriesPerContest: 100, priceCents: 1500 }, { entriesPerContest: 150, priceCents: 1750 }, { entriesPerContest: 200, priceCents: 2000 }],
    });
  });

  it('changes the band whose Edit was pressed, leaving the others', async () => {
    seed();
    savesAnswer();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-100-edit'));
    await type(`${BAND}-entriesPerContest`, '120');
    await userEvent.click(screen.getByTestId(`${BAND}-save`));

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1));
    expect(savedValue().expansionPrices.PRO).toEqual([{ entriesPerContest: 120, priceCents: 1500 }, { entriesPerContest: 200, priceCents: 2000 }]);
  });

  /** Saves a change to PRO's 100 entry band, holds the read that follows, and presses Edit on the same row again. */
  async function saveABandThenEditItAgainBeforeTheReread(change: () => Promise<void>) {
    const held: (() => void)[] = [];
    seed();
    mocks.updateSettingsGroup.mockImplementationOnce(({ body }: { body: { value: BillingConfig } }) => {
      const saved = { ...billingGroup(body.value), updatedAt: NEWER };
      mocks.getSettingsGroup.mockImplementation(({ path }: { path: { key: string } }) => new Promise((resolve) => {
        held.push(() => resolve({ data: path.key === 'BILLING_CONFIG' ? saved : PLAN_GROUP }));
      }));
      return Promise.resolve({ data: saved });
    });
    renderPage();
    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-100-edit'));
    await change();
    await userEvent.click(screen.getByTestId(`${BAND}-save`));
    await waitFor(() => expect(screen.queryByTestId(`${BAND}-dialog`)).not.toBeInTheDocument());
    await userEvent.click(screen.getByTestId('root-admin-bands-PRO-100-edit'));
    expect(await screen.findByTestId(`${BAND}-loading`)).toBeInTheDocument();
    return () => { for (const answer of held) answer(); };
  }

  it('opens a band on the price just saved for it when its Edit is pressed before the list is read again, so a change of size keeps that price', async () => {
    const answerTheReread = await saveABandThenEditItAgainBeforeTheReread(() => type(`${BAND}-priceCents`, '18'));
    savesAnswer();

    answerTheReread();

    await waitFor(() => expect(screen.getByTestId(`${BAND}-priceCents`)).toHaveValue('18.00'));
    await type(`${BAND}-entriesPerContest`, '110');
    await userEvent.click(screen.getByTestId(`${BAND}-save`));
    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(2));
    expect(savedValue(1).expansionPrices.PRO).toEqual([{ entriesPerContest: 110, priceCents: 1800 }, { entriesPerContest: 200, priceCents: 2000 }]);
    expect(expectedVersion(1)).toBe(NEWER);
  });

  it('closes a band\'s form, saving nothing, when the list read again holds no band of that size', async () => {
    const answerTheReread = await saveABandThenEditItAgainBeforeTheReread(() => type(`${BAND}-entriesPerContest`, '120'));

    answerTheReread();

    await waitFor(() => expect(screen.queryByTestId(`${BAND}-dialog`)).not.toBeInTheDocument());
    expect(await screen.findByTestId('root-admin-bands-PRO-120')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-bands-PRO-100')).not.toBeInTheDocument();
    expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(BAND_CHANGED)).toBeInTheDocument();
  });

  it('closes a band\'s form and says the change was not saved when its save is refused because another admin removed that band', async () => {
    seed();
    renderPage();
    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-100-edit'));
    await type(`${BAND}-priceCents`, '16');
    const without = { ...billingGroup({ ...BILLING, expansionPrices: { ...BILLING.expansionPrices, PRO: [{ entriesPerContest: 200, priceCents: 2000 }] } }), updatedAt: NEWER };
    mocks.updateSettingsGroup.mockImplementation(() => {
      seed({ billing: without });
      return Promise.resolve({ error: { error: { code: 'SETTINGS_CONFLICT', kind: 'CONFLICT', message: 'Changed.' } }, status: 409 });
    });

    await userEvent.click(screen.getByTestId(`${BAND}-save`));

    await waitFor(() => expect(screen.queryByTestId(`${BAND}-dialog`)).not.toBeInTheDocument());
    expect(await screen.findByText('That band has changed, so your change was not saved. The list shows the bands as they are now.')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-bands-PRO-100')).not.toBeInTheDocument();
  });

  it('says nothing about a changed band when a band\'s form is closed by Cancel', async () => {
    seed();
    renderPage();
    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-100-edit'));
    await screen.findByTestId(`${BAND}-priceCents`);

    await userEvent.click(within(screen.getByTestId(`${BAND}-dialog`)).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByTestId(`${BAND}-dialog`)).not.toBeInTheDocument());
    expect(screen.queryByText(BAND_CHANGED)).not.toBeInTheDocument();
  });

  it('asks before removing a band, then saves the settings without it', async () => {
    seed();
    savesAnswer();
    renderPage();

    // A row's second action folds into its "⋯" where there is no room for both.
    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-100-actions-more'));
    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-100-remove'));
    const question = await screen.findByRole('dialog', { name: 'Remove the band of 100 entries?' });
    expect(mocks.updateSettingsGroup).not.toHaveBeenCalled();
    await userEvent.click(within(question).getByRole('button', { name: 'Remove' }));

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1));
    expect(savedValue().expansionPrices.PRO).toEqual([{ entriesPerContest: 200, priceCents: 2000 }]);
    expect(expectedVersion()).toBe(SAVED_AT);
  });

  it('says bands must rise when the API refuses one that does not', async () => {
    seed();
    mocks.updateSettingsGroup.mockResolvedValue({ error: { error: { code: 'SETTINGS_INVALID', kind: 'VALIDATION', message: 'Invalid.' } } });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-200-edit'));
    await type(`${BAND}-priceCents`, '1');
    await userEvent.click(screen.getByTestId(`${BAND}-save`));

    expect(await within(screen.getByTestId(`${BAND}-message`)).findByText('Each band needs more entries and a higher price than the one below it.')).toBeInTheDocument();
  });

  it('offers Add band only while the plan has fewer than 10 bands', async () => {
    const ten = Array.from({ length: 10 }, (_, index) => ({ entriesPerContest: (index + 1) * 100, priceCents: (index + 1) * 1000 }));
    seed({ billing: billingGroup({ ...BILLING, expansionPrices: { ...BILLING.expansionPrices, PREMIUM: ten } }) });
    renderPage();

    await screen.findByTestId('root-admin-bands-PREMIUM-1000');
    expect(screen.queryByTestId('root-admin-bands-PREMIUM-add')).not.toBeInTheDocument();
    expect(screen.getByTestId('root-admin-bands-PRO-add')).toBeInTheDocument();
  });

  it('says under the title that payments are off and who last changed the settings, and Payments turns them on, saving only that', async () => {
    seed();
    savesAnswer();
    renderPage();

    const header = await screen.findByTestId('root-admin-pricing-page-header');
    await waitFor(() => expect(header).toHaveTextContent('Payments are off'));
    expect(header).toHaveTextContent('Last changed by Derek on');
    await userEvent.click(screen.getByTestId('root-admin-pricing-payments'));
    await userEvent.click(await screen.findByTestId('root-admin-payments-paymentsEnabled'));
    await userEvent.click(screen.getByTestId('root-admin-payments-save'));

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1));
    expect(savedValue()).toEqual({ ...BILLING, paymentsEnabled: true });
  });

  it('says payments are on and the settings were never changed while they are on the starting values', async () => {
    seed({ billing: billingGroup({ ...BILLING, paymentsEnabled: true }, false) });
    renderPage();

    const header = await screen.findByTestId('root-admin-pricing-page-header');
    await waitFor(() => expect(header).toHaveTextContent('Payments are on'));
    expect(header).toHaveTextContent('Never changed: on the starting values');
  });

  it.each([
    ['the price form', 'root-admin-plan-price', async () => {
      await openPrice('PRO');
      await type('root-admin-plan-price-yearlyCents', '59');
    }],
    ['the band form', BAND, async () => {
      await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-100-edit'));
      await type(`${BAND}-priceCents`, '16');
    }],
    ['the payments form', 'root-admin-payments', async () => {
      await userEvent.click(await screen.findByTestId('root-admin-pricing-payments'));
      await userEvent.click(await screen.findByTestId('root-admin-payments-paymentsEnabled'));
    }],
  ])('refuses %s when someone else saved first, and saving again still names the version it opened with', async (_name, form, change) => {
    seed();
    renderPage();

    await change();
    someoneElseSaved();
    await saveTwiceAgainstANewerVersion(form);

    expect(expectedVersion(0)).toBe(SAVED_AT);
    expect(expectedVersion(1)).toBe(SAVED_AT);
  });

  it('opens Payments on what was just saved, and checks its next save against that version, when it is opened again before the settings are read again', async () => {
    const saved = { ...billingGroup({ ...BILLING, paymentsEnabled: true }), updatedAt: NEWER };
    const held: (() => void)[] = [];
    seed();
    mocks.updateSettingsGroup.mockImplementation(() => {
      // The read the save starts is held, so the cache still holds the settings from before it.
      mocks.getSettingsGroup.mockImplementation(({ path }: { path: { key: string } }) => new Promise((resolve) => {
        held.push(() => resolve({ data: path.key === 'BILLING_CONFIG' ? saved : PLAN_GROUP }));
      }));
      return Promise.resolve({ data: saved });
    });
    renderPage();
    await userEvent.click(await screen.findByTestId('root-admin-pricing-payments'));
    await userEvent.click(await screen.findByTestId('root-admin-payments-paymentsEnabled'));
    await userEvent.click(screen.getByTestId('root-admin-payments-save'));
    await waitFor(() => expect(screen.queryByTestId('root-admin-payments-dialog')).not.toBeInTheDocument());

    await userEvent.click(screen.getByTestId('root-admin-pricing-payments'));

    expect(await screen.findByTestId('root-admin-payments-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-payments-paymentsEnabled')).not.toBeInTheDocument();
    seed({ billing: saved });
    for (const answer of held) answer();
    expect(await screen.findByTestId('root-admin-payments-paymentsEnabled')).toBeChecked();
    await userEvent.click(screen.getByTestId('root-admin-payments-paymentsEnabled'));
    await userEvent.click(screen.getByTestId('root-admin-payments-save'));
    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(2));
    expect(expectedVersion(1)).toBe(NEWER);
  });

  it('lists the saved price once the settings are read again', async () => {
    seed();
    mocks.updateSettingsGroup.mockImplementation(({ body }: { body: { value: BillingConfig } }) => {
      seed({ billing: billingGroup(body.value) });
      return Promise.resolve({ data: billingGroup(body.value) });
    });
    renderPage();

    await openPrice('PRO');
    await type('root-admin-plan-price-yearlyCents', '59');
    await userEvent.click(screen.getByTestId('root-admin-plan-price-save'));

    await waitFor(() => expect(screen.getByTestId('root-admin-plan-prices-row-PRO')).toHaveTextContent('$59'));
  });

  it('sends a price a float cannot hold exactly as the cents typed', async () => {
    seed();
    savesAnswer();
    renderPage();

    await openPrice('PRO');
    await type('root-admin-plan-price-monthlyCents', '4.35');
    await userEvent.click(screen.getByTestId('root-admin-plan-price-save'));

    await waitFor(() => expect(mocks.updateSettingsGroup).toHaveBeenCalledTimes(1));
    expect(savedValue().planPrices.PRO.monthlyCents).toBe(435);
  });

  it('refuses a price over the most the API takes, sending nothing', async () => {
    seed();
    renderPage();

    await openPrice('PRO');
    await type('root-admin-plan-price-yearlyCents', '999999999');
    await userEvent.click(screen.getByTestId('root-admin-plan-price-save'));

    expect(await within(screen.getByTestId('root-admin-plan-price-dialog')).findByText(/^Yearly must be .* or less\.$/)).toBeInTheDocument();
    expect(mocks.updateSettingsGroup).not.toHaveBeenCalled();
  });

  it('refuses a band that is not a whole number of entries, sending nothing', async () => {
    seed();
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-bands-PRO-add'));
    await userEvent.type(screen.getByTestId(`${BAND}-entriesPerContest`), '150.5');
    await userEvent.type(screen.getByTestId(`${BAND}-priceCents`), '17');
    await userEvent.click(screen.getByTestId(`${BAND}-save`));

    expect(await within(screen.getByTestId(`${BAND}-dialog`)).findByText(/whole/)).toBeInTheDocument();
    expect(mocks.updateSettingsGroup).not.toHaveBeenCalled();
  });

  it('opens Payments already on when payments are on', async () => {
    seed({ billing: billingGroup({ ...BILLING, paymentsEnabled: true }) });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-pricing-payments'));

    expect(await screen.findByTestId('root-admin-payments-paymentsEnabled')).toBeChecked();
  });
});
