import { zPlanConfig } from '@poolmaster/contract/sdk/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { PlanFeature, PlanFeatureGroup } from '@poolmaster/contract';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanConfig, SettingsGroup } from '@/lib/api';
import { bindApiMocks } from '@/test/msw-api';
import { buildPlanEntitlements, buildPlanFeatureGroup, buildPlanListResponse } from '@/features/plans/test/fixtures';
import { planGroupFixture } from './sport-test-fixtures';
import { RootAdminPlansPage } from './root-admin-plans-page';
import { z } from 'zod';

const { getSettingsGroupMock, listLeaguePlansMock, listSettingsGroupsMock, updateSettingsGroupMock } = vi.hoisted(() => ({
  getSettingsGroupMock: vi.fn(),
  listLeaguePlansMock: vi.fn(),
  listSettingsGroupsMock: vi.fn(),
  updateSettingsGroupMock: vi.fn(),
}));

bindApiMocks({
  getSettingsGroup: getSettingsGroupMock,
  listLeaguePlans: listLeaguePlansMock,
  listSettingsGroups: listSettingsGroupsMock,
  updateSettingsGroup: updateSettingsGroupMock,
});

const ADMIN = { id: '6f7c1c55-58a4-4bd4-8a2a-0b8e3f1f4a01', name: 'Ada Admin' };
const CAP = 'root-admin-plan-cap';
const FEATURE = 'root-admin-plan-feature';
const FALLING = 'No limit can be lower than the plan before it: a limit never falls as the plan rises.';

function renderPage(at = '/') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[at]}>
        <RootAdminPlansPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function savedGroup(value: PlanConfig): SettingsGroup {
  return { ...planGroupFixture(), source: 'stored', updatedAt: '2026-10-24T08:00:00.000Z', updatedBy: ADMIN, value };
}

function savedRequest(call = 0) {
  return z.object({ path: z.object({ key: z.string() }), body: z.object({ value: zPlanConfig, expectedUpdatedAt: z.string().nullable() }) }).parse(updateSettingsGroupMock.mock.calls[call]?.[0]);
}

/** The server's 400 for a cap that falls as the plan rises: a Zod issue on that cell. */
function refuseFallingCap(cap: string, plan: string) {
  updateSettingsGroupMock.mockResolvedValueOnce({
    error: { error: { code: 'SETTINGS_INVALID', kind: 'VALIDATION', message: 'The payload for settings group PLAN_CONFIG is invalid.', details: [{ code: 'custom', path: ['caps', cap, plan], message: 'falls' }] } },
  });
}

async function openCap(cap: string) {
  await userEvent.click(await screen.findByTestId(`root-admin-plans-caps-row-${cap}`));
  await screen.findByTestId(`${CAP}-dialog`);
}

async function typeLimit(plan: string, limit: string) {
  const input = screen.getByTestId(`${CAP}-${plan}`);
  await userEvent.clear(input);
  if (limit !== '') await userEvent.type(input, limit);
}

describe('RootAdminPlansPage', () => {
  beforeEach(() => {
    getSettingsGroupMock.mockReset();
    listSettingsGroupsMock.mockReset();
    updateSettingsGroupMock.mockReset();
    listLeaguePlansMock.mockReset();
    getSettingsGroupMock.mockResolvedValue({ data: planGroupFixture() });
    // Which group each feature is in comes from the plan list (#2107).
    listLeaguePlansMock.mockResolvedValue({ data: buildPlanListResponse([buildPlanEntitlements()]) });
  });

  it('reads only the plans settings group, never the list of every settings group', async () => {
    renderPage();

    await screen.findByTestId('root-admin-plans-caps-table');
    await screen.findByTestId('root-admin-plans-features-table');
    const keys = getSettingsGroupMock.mock.calls.map((call) => z.object({ path: z.object({ key: z.string() }) }).parse(call[0]).path.key);
    expect(new Set(keys)).toEqual(new Set(['PLAN_CONFIG']));
    expect(listSettingsGroupsMock).not.toHaveBeenCalled();
  });

  it('says under the title who last changed the plans, and when', async () => {
    getSettingsGroupMock.mockResolvedValue({ data: savedGroup(planGroupFixture().value) });
    renderPage();

    await screen.findByTestId('root-admin-plans-caps-table');
    expect(screen.getByTestId('root-admin-plans-page-header')).toHaveTextContent('Last changed by Ada Admin on');
  });

  it('says the plans were never changed while they are on the starting values', async () => {
    renderPage();

    await screen.findByTestId('root-admin-plans-caps-table');
    expect(screen.getByTestId('root-admin-plans-page-header')).toHaveTextContent('Never changed: on the starting values');
  });

  it('shows a Caps list and a Features list in standard sections', async () => {
    renderPage();

    expect(await screen.findByRole('region', { name: 'Caps' })).toHaveAttribute('data-testid', 'root-admin-plans-caps');
    expect(await screen.findByRole('region', { name: 'Features' })).toHaveAttribute('data-testid', 'root-admin-plans-features');
  });

  it('lists each cap with its limit on every plan, Unlimited as text', async () => {
    getSettingsGroupMock.mockResolvedValue({ data: savedGroup({
      ...planGroupFixture().value,
      caps: { ...planGroupFixture().value.caps, SPORTS_LEAGUES_PER_YEAR: { FREE: 5, PRO: 15, PREMIUM: 30, PLATINUM: null } },
    }) });
    renderPage();

    const entries = within(await screen.findByTestId('root-admin-plans-caps-row-ENTRIES_PER_CONTEST'));
    expect(entries.getByText('Entries per contest')).toBeInTheDocument();
    for (const limit of ['20', '50', '100', '500']) expect(entries.getByText(limit)).toBeInTheDocument();
    const leagues = within(screen.getByTestId('root-admin-plans-caps-row-SPORTS_LEAGUES_PER_YEAR'));
    expect(leagues.getByText('Unlimited')).toBeInTheDocument();
  });

  it('sorts Unlimited as the largest limit, last going up and first going down', async () => {
    getSettingsGroupMock.mockResolvedValue({ data: savedGroup({
      ...planGroupFixture().value,
      caps: {
        ENTRIES_PER_CONTEST: { FREE: 20, PRO: 50, PREMIUM: 100, PLATINUM: null },
        SPORTS_LEAGUES_PER_YEAR: { FREE: 5, PRO: 15, PREMIUM: 30, PLATINUM: 50 },
      },
    }) });
    renderPage();
    const shownCaps = () => screen.getAllByTestId(/^root-admin-plans-caps-row-[A-Z_]+$/).map((row) => row.getAttribute('data-testid'));

    await screen.findByTestId('root-admin-plans-caps-row-ENTRIES_PER_CONTEST');
    await userEvent.click(screen.getByTestId('data-grid-sort-PLATINUM'));
    expect(shownCaps()).toEqual(['root-admin-plans-caps-row-SPORTS_LEAGUES_PER_YEAR', 'root-admin-plans-caps-row-ENTRIES_PER_CONTEST']);
    await userEvent.click(screen.getByTestId('data-grid-sort-PLATINUM'));
    expect(shownCaps()).toEqual(['root-admin-plans-caps-row-ENTRIES_PER_CONTEST', 'root-admin-plans-caps-row-SPORTS_LEAGUES_PER_YEAR']);
  });

  it('lists each feature with its group and the plan it starts at', async () => {
    renderPage();

    const results = within(await screen.findByTestId('root-admin-plans-features-row-EMAIL_CONTEST_RESULTS'));
    expect(results.getByText('Contest results email')).toBeInTheDocument();
    expect(results.getByText('Emails')).toBeInTheDocument();
    expect(results.getByText('Free')).toBeInTheDocument();
    const recordBook = within(screen.getByTestId('root-admin-plans-features-row-RECORD_BOOK'));
    expect(recordBook.getByText('History')).toBeInTheDocument();
    expect(recordBook.getByText('Premium')).toBeInTheDocument();
  });

  it('groups each feature as the API groups it, keeping no list of its own', async () => {
    listLeaguePlansMock.mockResolvedValue({ data: buildPlanListResponse([buildPlanEntitlements()], {
      featureGroups: [buildPlanFeatureGroup(PlanFeatureGroup.HISTORY, [PlanFeature.EMAIL_CONTEST_RESULTS])],
    }) });
    renderPage();

    const results = within(await screen.findByTestId('root-admin-plans-features-row-EMAIL_CONTEST_RESULTS'));
    expect(results.getByText('History')).toBeInTheDocument();
    expect(screen.queryByTestId('root-admin-plans-features-row-RECORD_BOOK')).not.toBeInTheDocument();
  });

  it('says the features could not be loaded when the plan list cannot be read, still showing the caps', async () => {
    listLeaguePlansMock.mockResolvedValue({ status: 500, error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down' } } });
    renderPage();

    expect(await screen.findByTestId('root-admin-plans-features-state-error')).toBeInTheDocument();
    expect(screen.getByTestId('root-admin-plans-caps-table')).toBeInTheDocument();
  });

  it('shows an error, not an endless loading state, when the plans group cannot be read', async () => {
    getSettingsGroupMock.mockResolvedValue({ status: 404, error: { error: { code: 'SETTINGS_GROUP_NOT_FOUND', kind: 'NOT_FOUND', message: 'Settings group PLAN_CONFIG was not found.' } } });
    renderPage();

    expect(await screen.findByTestId('root-admin-plans-caps-error')).toHaveTextContent('We could not load the plans right now.');
    expect(screen.queryByTestId('root-admin-plans-caps-loading')).not.toBeInTheDocument();
  });

  it('opens a cap\'s form with each plan\'s limit, and Save sends the whole record with only that cap changed, a blank box as Unlimited', async () => {
    updateSettingsGroupMock.mockImplementation(({ body }: { body: { value: PlanConfig } }) => Promise.resolve({ data: savedGroup(body.value) }));
    renderPage();

    await openCap('SPORTS_LEAGUES_PER_YEAR');
    expect(screen.getByTestId(`${CAP}-FREE`)).toHaveValue('5');
    expect(screen.getByTestId(`${CAP}-PLATINUM`)).toHaveValue('50');

    await typeLimit('FREE', '6');
    await typeLimit('PLATINUM', '');
    await userEvent.click(screen.getByTestId(`${CAP}-save`));

    await waitFor(() => expect(updateSettingsGroupMock).toHaveBeenCalledTimes(1));
    const request = savedRequest();
    expect(request.path.key).toBe('PLAN_CONFIG');
    expect(request.body.expectedUpdatedAt).toBeNull();
    expect(request.body.value).toEqual({
      caps: { ...planGroupFixture().value.caps, SPORTS_LEAGUES_PER_YEAR: { FREE: 6, PRO: 15, PREMIUM: 30, PLATINUM: null } },
      features: planGroupFixture().value.features,
    });
    await waitFor(() => expect(screen.queryByTestId(`${CAP}-dialog`)).not.toBeInTheDocument());
  });

  it('says the limits never fall as the plan rises when the API refuses a cap below the plan beneath it', async () => {
    refuseFallingCap('ENTRIES_PER_CONTEST', 'PRO');
    renderPage();

    await openCap('ENTRIES_PER_CONTEST');
    await typeLimit('PRO', '10');
    await userEvent.click(screen.getByTestId(`${CAP}-save`));

    expect(await within(screen.getByTestId(`${CAP}-message`)).findByText(FALLING)).toBeInTheDocument();
    expect(savedRequest().body.value.caps.ENTRIES_PER_CONTEST.PRO).toBe(10);
  });

  it('refuses a limit that is not a whole number or is zero, sending nothing', async () => {
    renderPage();

    await openCap('ENTRIES_PER_CONTEST');
    await typeLimit('PRO', '2.5');
    await typeLimit('PREMIUM', '0');
    await userEvent.click(screen.getByTestId(`${CAP}-save`));

    const dialog = within(screen.getByTestId(`${CAP}-dialog`));
    expect(await dialog.findByText('Pro must be a whole number.')).toBeInTheDocument();
    expect(dialog.getByText('Premium must be at least 1.')).toBeInTheDocument();
    expect(updateSettingsGroupMock).not.toHaveBeenCalled();
  });

  it('saves only the starting plan of the feature whose row was opened', async () => {
    updateSettingsGroupMock.mockImplementation(({ body }: { body: { value: PlanConfig } }) => Promise.resolve({ data: savedGroup(body.value) }));
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-plans-features-row-RECORD_BOOK'));
    const startsAt = await screen.findByTestId(`${FEATURE}-startsAt`);
    expect(startsAt).toHaveValue('PREMIUM');
    await userEvent.selectOptions(startsAt, 'PLATINUM');
    await userEvent.click(screen.getByTestId(`${FEATURE}-save`));

    await waitFor(() => expect(updateSettingsGroupMock).toHaveBeenCalledTimes(1));
    expect(savedRequest().body.value).toEqual({
      caps: planGroupFixture().value.caps,
      features: { ...planGroupFixture().value.features, RECORD_BOOK: 'PLATINUM' },
    });
  });

  it('opens a feature on the plan just saved for it, when its row is opened again before the settings are read again', async () => {
    const held: (() => void)[] = [];
    updateSettingsGroupMock.mockImplementation(({ body }: { body: { value: PlanConfig } }) => {
      // The read the save starts is held, so the cache still holds the settings from before it.
      getSettingsGroupMock.mockImplementation(() => new Promise((resolve) => { held.push(() => resolve({ data: savedGroup(body.value) })); }));
      return Promise.resolve({ data: savedGroup(body.value) });
    });
    renderPage();
    await userEvent.click(await screen.findByTestId('root-admin-plans-features-row-RECORD_BOOK'));
    await userEvent.selectOptions(await screen.findByTestId(`${FEATURE}-startsAt`), 'PLATINUM');
    await userEvent.click(screen.getByTestId(`${FEATURE}-save`));
    await waitFor(() => expect(screen.queryByTestId(`${FEATURE}-dialog`)).not.toBeInTheDocument());

    await userEvent.click(screen.getByTestId('root-admin-plans-features-row-RECORD_BOOK'));

    expect(await screen.findByTestId(`${FEATURE}-loading`)).toBeInTheDocument();
    expect(screen.queryByTestId(`${FEATURE}-startsAt`)).not.toBeInTheDocument();
    for (const answer of held) answer();
    expect(await screen.findByTestId(`${FEATURE}-startsAt`)).toHaveValue('PLATINUM');
  });

  it('says a save that failed for another reason failed, and does not say someone else saved first', async () => {
    updateSettingsGroupMock.mockResolvedValueOnce({ error: { error: { code: 'INTERNAL_ERROR', kind: 'INTERNAL', message: 'Down.' } } });
    renderPage();

    await openCap('ENTRIES_PER_CONTEST');
    await typeLimit('PRO', '60');
    await userEvent.click(screen.getByTestId(`${CAP}-save`));

    const message = screen.getByTestId(`${CAP}-message`);
    await waitFor(() => expect(message).not.toBeEmptyDOMElement());
    expect(message).not.toHaveTextContent('Someone else saved');
  });

  it('says a newer version was saved when someone else saved first, and reopening shows theirs', async () => {
    const theirs = savedGroup({
      ...planGroupFixture().value,
      caps: { ...planGroupFixture().value.caps, ENTRIES_PER_CONTEST: { FREE: 30, PRO: 50, PREMIUM: 100, PLATINUM: 500 } },
    });
    updateSettingsGroupMock.mockResolvedValue({
      error: { error: { code: 'SETTINGS_CONFLICT', kind: 'CONFLICT', message: 'Settings group PLAN_CONFIG was changed by someone else; reload and try again.' } },
    });
    renderPage();

    await openCap('ENTRIES_PER_CONTEST');
    await typeLimit('PRO', '60');
    getSettingsGroupMock.mockResolvedValue({ data: theirs });
    await userEvent.click(screen.getByTestId(`${CAP}-save`));

    expect(await within(screen.getByTestId(`${CAP}-message`)).findByText(/Someone else saved these settings first, so yours were not saved/)).toBeInTheDocument();
    // The list behind shows theirs; a second Save still goes against the version the form opened with.
    await waitFor(() => expect(within(screen.getByTestId('root-admin-plans-caps-row-ENTRIES_PER_CONTEST')).getByText('30')).toBeInTheDocument());
    await typeLimit('PRO', '61');
    await userEvent.click(screen.getByTestId(`${CAP}-save`));
    await waitFor(() => expect(updateSettingsGroupMock).toHaveBeenCalledTimes(2));
    expect(savedRequest(1).body.expectedUpdatedAt).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await openCap('ENTRIES_PER_CONTEST');
    expect(screen.getByTestId(`${CAP}-FREE`)).toHaveValue('30');
  });

  it('refuses the feature form when someone else saved first, and saving again still names the version it opened with', async () => {
    updateSettingsGroupMock.mockResolvedValue({
      error: { error: { code: 'SETTINGS_CONFLICT', kind: 'CONFLICT', message: 'Saved since.' } },
      status: 409,
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-plans-features-row-RECORD_BOOK'));
    await userEvent.selectOptions(await screen.findByTestId(`${FEATURE}-startsAt`), 'PLATINUM');
    getSettingsGroupMock.mockResolvedValue({ data: savedGroup(planGroupFixture().value) });
    const reads = getSettingsGroupMock.mock.calls.length;
    await userEvent.click(screen.getByTestId(`${FEATURE}-save`));
    expect(await within(screen.getByTestId(`${FEATURE}-dialog`)).findByText(/Someone else saved these settings first/)).toBeInTheDocument();
    await waitFor(() => expect(getSettingsGroupMock.mock.calls.length).toBeGreaterThan(reads));
    await userEvent.click(screen.getByTestId(`${FEATURE}-save`));

    await waitFor(() => expect(updateSettingsGroupMock).toHaveBeenCalledTimes(2));
    expect(savedRequest(1).body.expectedUpdatedAt).toBeNull();
  });

  it('lists the feature at its new plan once the settings are read again', async () => {
    updateSettingsGroupMock.mockImplementation(({ body }: { body: { value: PlanConfig } }) => {
      getSettingsGroupMock.mockResolvedValue({ data: savedGroup(body.value) });
      return Promise.resolve({ data: savedGroup(body.value) });
    });
    renderPage();

    await userEvent.click(await screen.findByTestId('root-admin-plans-features-row-RECORD_BOOK'));
    await userEvent.selectOptions(await screen.findByTestId(`${FEATURE}-startsAt`), 'PLATINUM');
    await userEvent.click(screen.getByTestId(`${FEATURE}-save`));

    await waitFor(() => expect(screen.getByTestId('root-admin-plans-features-row-RECORD_BOOK')).toHaveTextContent('Platinum'));
  });

  it('opens a cap with no limit on any plan as four blank boxes', async () => {
    getSettingsGroupMock.mockResolvedValue({
      data: savedGroup({
        ...planGroupFixture().value,
        caps: { ...planGroupFixture().value.caps, ENTRIES_PER_CONTEST: { FREE: null, PRO: null, PREMIUM: null, PLATINUM: null } },
      }),
    });
    renderPage();

    await openCap('ENTRIES_PER_CONTEST');

    for (const plan of ['FREE', 'PRO', 'PREMIUM', 'PLATINUM']) expect(screen.getByTestId(`${CAP}-${plan}`)).toHaveValue('');
  });

  it('opens nothing for a link naming a feature that does not exist', async () => {
    renderPage('/?features-row=NOT_A_FEATURE');

    await screen.findByTestId('root-admin-plans-features-table');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens nothing for a link naming a cap that does not exist', async () => {
    renderPage('/?caps-row=NOT_A_CAP');

    await screen.findByTestId('root-admin-plans-caps-table');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
